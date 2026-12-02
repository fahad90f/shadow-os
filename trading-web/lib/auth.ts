// SPDX-License-Identifier: GPL-3.0-or-later
// An optional password for the whole site (APP_PASSWORD). Without it, anyone
// with the address can use the site: fine on your computer, not on a public
// Vercel address. The cookie holds a hash of the password, never the password.
export const AUTH_COOKIE = "st_auth";

export function appPassword(): string {
  return (process.env.APP_PASSWORD ?? "").trim();
}

export async function passwordToken(password: string): Promise<string> {
  const data = new TextEncoder().encode(`shadow-trading:${password}`);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function signedIn(cookie: string | undefined): Promise<boolean> {
  const password = appPassword();
  if (!password) return true;
  return !!cookie && cookie === (await passwordToken(password));
}
