// SPDX-License-Identifier: GPL-3.0-or-later
// Cloudflare Turnstile on the sign-in (the widget of apexacademypk.com, which
// covers trading.apexacademypk.com): the server checks the widget's token
// with siteverify before it checks the password.
//
// On when the server has TURNSTILE_SECRET (and TURNSTILE_HOSTNAMES, the
// hostnames the sign-in page is served on: "trading.apexacademypk.com").
// Without the secret the sign-in works as before, so the site keeps working
// until the secret is added. Once it is on, anything missing or unexpected
// fails closed.
const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export const turnstileEnabled = (): boolean => !!process.env.TURNSTILE_SECRET?.trim();

type SiteverifyResult = { success?: boolean; action?: string; hostname?: string; "error-codes"?: string[] };

// The visitor's address for siteverify (Cloudflare, then the usual proxies).
export function clientIp(headers: Headers): string | undefined {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return headers.get("cf-connecting-ip") ?? headers.get("x-real-ip") ?? (forwarded || undefined);
}

// True when the token passes: success, the expected action, and a hostname the
// sign-in page is served on.
// A bare hostname from whatever was configured: "trading.apexacademypk.com"
// even if it was pasted as "https://trading.apexacademypk.com/trading/login".
function bareHost(value: string): string {
  const v = value.trim().toLowerCase();
  if (!v) return "";
  try {
    return new URL(v.includes("://") ? v : `https://${v}`).hostname;
  } catch {
    return v.replace(/^[a-z]+:\/\//, "").split("/")[0].split(":")[0];
  }
}

export async function verifyTurnstile(token: unknown, expectedAction: string, remoteip?: string): Promise<boolean> {
  const secret = process.env.TURNSTILE_SECRET?.trim();
  const expectedHostnames = new Set(
    (process.env.TURNSTILE_HOSTNAMES ?? "")
      .split(",")
      .map((hostname) => bareHost(hostname))
      .filter(Boolean),
  );
  if (!secret || typeof token !== "string" || token.length === 0 || token.length > 2048 || expectedHostnames.size === 0) return false;
  let result: SiteverifyResult;
  try {
    const r = await fetch(SITEVERIFY, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      signal: AbortSignal.timeout(10_000),
      body: new URLSearchParams({ secret, response: token, ...(remoteip ? { remoteip } : {}) }),
    });
    if (!r.ok) throw new Error(`siteverify ${r.status}`);
    result = (await r.json()) as SiteverifyResult;
  } catch {
    return false; // siteverify could not be reached: fail closed
  }
  return result.success === true && result.action === expectedAction
    && typeof result.hostname === "string" && expectedHostnames.has(result.hostname.toLowerCase());
}
