// SPDX-License-Identifier: GPL-3.0-or-later
// Signing in: each account (lib/accounts.ts) signs in with its username and
// password, and the browser keeps a session cookie: "<username>.<expiry>.<sig>",
// the signature an HMAC of the rest with the server's session secret, so it
// cannot be made or changed without the server. It holds no password. Checked
// on every page and API call (proxy.ts) and by every API route for whose data
// it reads (lib/session.ts).
//
// The secret: SESSION_SECRET, else one derived from the server's other secrets
// (the Supabase secret key, ADMIN_PASSWORD, APP_PASSWORD). A site with none of
// them (your computer) needs no sign-in: everything is the account "fahad".
// Runs in the proxy too: Web Crypto only.
export const SESSION_COOKIE = "st_session";
export const SESSION_DAYS = 30;

function secretMaterial(): string {
  const env = process.env;
  const own = (env.SESSION_SECRET ?? "").trim();
  if (own) return own;
  return [env.SUPABASE_SECRET_KEY, env.SUPABASE_SERVICE_ROLE_KEY, env.ADMIN_PASSWORD, env.APP_PASSWORD]
    .map((v) => (v ?? "").trim()).filter(Boolean).join("|");
}

// Whether the site needs a sign-in: whenever the server has a secret.
export function signInRequired(): boolean {
  return secretMaterial() !== "";
}

const encoder = new TextEncoder();

function base64url(bytes: ArrayBuffer): string {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sign(text: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(`shadow-trading-session:${secretMaterial()}`),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return base64url(await crypto.subtle.sign("HMAC", key, encoder.encode(text)));
}

// Equal strings, compared in a time that does not depend on where they differ.
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function sessionToken(username: string, now = Date.now()): Promise<string> {
  const body = `${username}.${now + SESSION_DAYS * 86_400_000}`;
  return `${body}.${await sign(body)}`;
}

// The username of a valid, unexpired session cookie; null otherwise.
export async function sessionUser(cookie: string | undefined, now = Date.now()): Promise<string | null> {
  if (!cookie || !signInRequired()) return null;
  const parts = cookie.split(".");
  if (parts.length !== 3) return null;
  const [username, expiry, sig] = parts;
  if (!/^[a-z0-9_-]{2,32}$/.test(username) || !(Number(expiry) > now)) return null;
  return same(sig, await sign(`${username}.${expiry}`)) ? username : null;
}

export const sessionCookieOptions = (maxAge: number) => ({
  httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/", maxAge,
});
