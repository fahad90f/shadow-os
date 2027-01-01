// SPDX-License-Identifier: GPL-3.0-or-later
// Time-based one-time codes (RFC 6238, the "authenticator app" codes): a
// 160-bit secret, HMAC-SHA1, 30-second steps, 6 digits, the step before and
// after accepted for clocks that drift. A code is good once: the step it was
// made in is remembered and never accepted again (lib/authstore.ts).
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { SITE_NAME } from "./brand";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const STEP_SECONDS = 30;
export const DIGITS = 6;

export function base32Encode(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw new Error("not base32");
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function newSecret(): string {
  return base32Encode(randomBytes(20));
}

export function stepOf(now = Date.now()): number {
  return Math.floor(now / 1000 / STEP_SECONDS);
}

export function codeAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", base32Decode(secret)).update(counter).digest();
  const offset = mac[mac.length - 1] & 15;
  const n = (mac.readUInt32BE(offset) & 0x7fffffff) % 10 ** DIGITS;
  return n.toString().padStart(DIGITS, "0");
}

// The step of a matching code (now, one before or one after), newer than
// 'afterStep'; null when it does not match or was used already.
export function verifyCode(secret: string, given: unknown, afterStep = -1, now = Date.now()): number | null {
  const code = typeof given === "string" ? given.replace(/\s/g, "") : "";
  if (!/^\d{6}$/.test(code)) return null;
  const at = stepOf(now);
  for (const step of [at - 1, at, at + 1]) {
    if (step <= afterStep) continue;
    const want = Buffer.from(codeAt(secret, step));
    if (timingSafeEqual(want, Buffer.from(code))) return step;
  }
  return null;
}

// What an authenticator app scans: otpauth://totp/Issuer:account?secret=...
export function otpauthUri(secret: string, account: string, issuer = SITE_NAME): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const q = new URLSearchParams({ secret, issuer, algorithm: "SHA1", digits: String(DIGITS), period: String(STEP_SECONDS) });
  return `otpauth://totp/${label}?${q.toString()}`;
}

// Ten one-time recovery codes, "xxxxx-xxxxx" (50 random bits each).
export function newRecoveryCodes(n = 10): string[] {
  return Array.from({ length: n }, () => {
    const s = base32Encode(randomBytes(7)).slice(0, 10).toLowerCase();
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
}

export const normalizeRecoveryCode = (given: unknown): string =>
  typeof given === "string" ? given.toLowerCase().replace(/[^a-z2-7]/g, "") : "";
