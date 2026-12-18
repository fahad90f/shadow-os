// SPDX-License-Identifier: GPL-3.0-or-later
// Small secrets kept encrypted in the database (the authenticator secrets):
// AES-256-GCM with a key derived (HKDF-SHA256) from SESSION_SECRET, which the
// VPS script makes once and keeps in /etc/apexforex/bot.env. Somebody who
// reads the database alone cannot use them. Without SESSION_SECRET there is
// no key, and two-factor sign-in stays off (secretboxReady()).
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";

function masterSecret(): string {
  return (process.env.SESSION_SECRET ?? "").trim();
}

export function secretboxReady(): boolean {
  return masterSecret().length >= 32;
}

function key(purpose: string): Buffer {
  if (!secretboxReady()) throw new Error("SESSION_SECRET is not set (at least 32 characters).");
  return Buffer.from(hkdfSync("sha256", masterSecret(), "apex-forex-secretbox", purpose, 32));
}

export function seal(plain: string, purpose: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(purpose), iv);
  cipher.setAAD(Buffer.from(purpose));
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return `v1.${iv.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}.${body.toString("base64url")}`;
}

export function open(sealed: string, purpose: string): string | null {
  const parts = typeof sealed === "string" ? sealed.split(".") : [];
  if (parts.length !== 4 || parts[0] !== "v1") return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key(purpose), Buffer.from(parts[1], "base64url"));
    decipher.setAAD(Buffer.from(purpose));
    decipher.setAuthTag(Buffer.from(parts[2], "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(parts[3], "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

// A keyed hash (for recovery codes and session ids kept in the database).
export function keyedHash(text: string, purpose: string): string {
  const k = secretboxReady() ? key(`hash:${purpose}`) : Buffer.from(`apex-forex:${purpose}`);
  return createHmac("sha256", k).update(text).digest("hex");
}
