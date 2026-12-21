// SPDX-License-Identifier: GPL-3.0-or-later
// Signing in: each account (lib/accounts.ts) signs in with its username, its
// password and, when the server can keep the secrets, a code from an
// authenticator app (lib/authstore.ts). The browser keeps a session cookie
// "<username>.<session id>.<sig>": the id is 256 random bits, the signature an
// HMAC of the rest with the server's session secret, so a cookie cannot be
// made or changed without the server. The session itself lives in the
// database (lib/authstore.ts): it ends after 7 days, after 24 hours unused,
// at sign-out, and when the password or the second step changes. The proxy
// checks the signature (proxy.ts); every API route also checks the session in
// the database (lib/session.ts).
//
// The secret: SESSION_SECRET (made once by the VPS script, 32+ random bytes).
// Without it the key is derived from the server's other secrets (only so that
// an older setup keeps working until SESSION_SECRET is added), and in
// production never from nothing: a server without any secret still requires a
// sign-in, with a random key that lives as long as the process. Only a
// development or test server with no secret at all runs without sign-in
// (everything is the account "fahad").
// Runs in the proxy too: Web Crypto only.
const PRODUCTION = process.env.NODE_ENV === "production";

// "__Host-": the browser takes it only from this host, over HTTPS, for the whole site.
export const SESSION_COOKIE = PRODUCTION ? "__Host-st_session" : "st_session";
export const SESSION_DAYS = 7;
export const SESSION_REMEMBER_DAYS = 30; // "remember me": the cookie and session last this long

let processKey = "";

function secretMaterial(): string {
  const env = process.env;
  const own = (env.SESSION_SECRET ?? "").trim();
  if (own) return own;
  const derived = [env.SUPABASE_SECRET_KEY, env.SUPABASE_SERVICE_ROLE_KEY, env.ADMIN_PASSWORD, env.APP_PASSWORD]
    .map((v) => (v ?? "").trim()).filter(Boolean).join("|");
  if (derived) return derived;
  if (!PRODUCTION) return "";
  if (!processKey) {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    processKey = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return processKey;
}

// Whether the site needs a sign-in: always in production; elsewhere whenever
// the server has a secret.
export function signInRequired(): boolean {
  return PRODUCTION || secretMaterial() !== "";
}

const encoder = new TextEncoder();

function base64url(bytes: ArrayBuffer): string {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sign(text: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(`shadow-trading-session:v2:${secretMaterial()}`),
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

const USERNAME = /^[a-z0-9_-]{2,32}$/;
const SID = /^[A-Za-z0-9_-]{43}$/;

export async function sessionCookieValue(username: string, sid: string): Promise<string> {
  const body = `${username}.${sid}`;
  return `${body}.${await sign(body)}`;
}

// The account and session id of a cookie whose signature is right (whether
// the session is still alive is the database's answer, lib/session.ts).
export async function sessionClaim(cookie: string | undefined): Promise<{ username: string; sid: string } | null> {
  if (!cookie || !signInRequired()) return null;
  const parts = cookie.split(".");
  if (parts.length !== 3) return null;
  const [username, sid, sig] = parts;
  if (!USERNAME.test(username) || !SID.test(sid)) return null;
  return same(sig, await sign(`${username}.${sid}`)) ? { username, sid } : null;
}

// The username of a well-signed cookie (the proxy's check); null otherwise.
export async function sessionUser(cookie: string | undefined): Promise<string | null> {
  return (await sessionClaim(cookie))?.username ?? null;
}

export const sessionCookieOptions = (maxAge: number) => ({
  httpOnly: true, sameSite: "lax" as const, secure: PRODUCTION, path: "/", maxAge,
});
