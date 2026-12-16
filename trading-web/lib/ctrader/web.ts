// SPDX-License-Identifier: GPL-3.0-or-later
// What the Broker page's routes share: this app's address as the browser
// sees it, and the one-time check that a cTrader sign-in coming back to
// /api/ctrader/callback was started here by the same browser (a random value
// in a short-lived cookie, its SHA-256 kept with the account).
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { BASE_PATH } from "../base";
import { getJson, setJson } from "../db";

export const OAUTH_COOKIE = "afb_ctrader_oauth";
const OAUTH_KEY = "ctrader:oauth";
const OAUTH_MS = 10 * 60_000;

// "https://trading.apexacademypk.com/trading"
export function siteOf(req: Request): string {
  const url = new URL(req.url);
  const host = req.headers.get("x-forwarded-host") || url.host;
  const proto = req.headers.get("x-forwarded-proto") || url.protocol.replace(":", "");
  return `${proto}://${host}${BASE_PATH}`;
}

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

export async function startSignIn(now = Date.now()): Promise<string> {
  const nonce = randomBytes(24).toString("base64url");
  await setJson(OAUTH_KEY, { hash: sha256(nonce), at: now });
  return nonce;
}

// True once for the nonce the browser brought back within ten minutes.
export async function finishSignIn(nonce: string | undefined, now = Date.now()): Promise<boolean> {
  const kept = await getJson<{ hash?: string; at?: number } | null>(OAUTH_KEY, null);
  await setJson(OAUTH_KEY, null);
  if (!nonce || !kept?.hash || now - Number(kept.at) > OAUTH_MS) return false;
  const a = Buffer.from(sha256(nonce), "hex"), b = Buffer.from(kept.hash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export const cookiePath = `${BASE_PATH}/api/ctrader`;
