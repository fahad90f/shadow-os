// SPDX-License-Identifier: GPL-3.0-or-later
// The admin dashboard (/admin/dashboard), where the trade history is edited,
// has its own password: ADMIN_PASSWORD in the server's environment (on
// Vercel: Settings → Environment Variables). It is never in the code. The
// browser keeps only a hash of it in an httpOnly cookie. Without
// ADMIN_PASSWORD the dashboard stays shut.
export const ADMIN_COOKIE = "st_admin";
export const ADMIN_HOURS = 12; // how long a sign-in lasts

export function adminPassword(): string {
  return (process.env.ADMIN_PASSWORD ?? "").trim();
}

/** What the cookie holds: a hash of the password, never the password. */
export async function adminToken(password: string): Promise<string> {
  const data = new TextEncoder().encode(`shadow-trading-admin:${password}`);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Equal strings, compared in a time that does not depend on where they differ. */
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Whether a password is the admin password (false while none is set). */
export async function isAdminPassword(given: string): Promise<boolean> {
  const password = adminPassword();
  if (!password || !given) return false;
  return same(await adminToken(given), await adminToken(password));
}

/** Whether a request's cookie signs it in as the admin (false while no password is set). */
export async function isAdmin(cookie: string | undefined): Promise<boolean> {
  const password = adminPassword();
  if (!password || !cookie) return false;
  return same(cookie, await adminToken(password));
}

/** The cookie of a request, by name. */
export function cookieOf(req: Request, name: string): string | undefined {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return decodeURIComponent(part.slice(at + 1).trim());
  }
  return undefined;
}

export const ADMIN_UNSET = "The admin password is not set. Add ADMIN_PASSWORD to the server's environment variables (on Vercel: Settings → Environment Variables), then redeploy.";
