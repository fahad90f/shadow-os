// SPDX-License-Identifier: GPL-3.0-or-later
// The admin dashboard (/admin/dashboard), where the accounts and the trade
// history are managed, has its own password, ADMIN_PASSWORD in the server's
// environment (never in the code), and its own second step (an authenticator
// app, set up at the first admin sign-in). A sign-in gets a random session id
// in an httpOnly cookie; the session lives in the database for 12 hours
// (lib/authstore.ts) and ends at sign-out. Without ADMIN_PASSWORD the
// dashboard stays shut.
import { adminSessionValid } from "./authstore";

// "__Host-": the browser takes it only from this host, over HTTPS, for the whole site.
export const ADMIN_COOKIE = process.env.NODE_ENV === "production" ? "__Host-st_admin" : "st_admin";
export const ADMIN_HOURS = 12; // how long a sign-in lasts

export function adminPassword(): string {
  return (process.env.ADMIN_PASSWORD ?? "").trim();
}

// A hash of a password, only to compare two of them in constant time.
async function digest(password: string): Promise<string> {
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
  return same(await digest(given), await digest(password));
}

/** Whether a request's cookie is a live admin session (false while no password is set). */
export async function isAdmin(cookie: string | undefined): Promise<boolean> {
  const password = adminPassword();
  if (!password || !cookie) return false;
  return adminSessionValid(cookie, password);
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
