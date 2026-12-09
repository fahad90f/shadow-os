// SPDX-License-Identifier: GPL-3.0-or-later
// Whose data an API call reads and changes: the account its session cookie
// signs it in as (lib/auth.ts), which must still exist (the admin may have
// deleted it). A site without sign-in (your computer) is the account "fahad".
import { NextResponse } from "next/server";
import { accountExists } from "./accounts";
import { cookieOf } from "./admin";
import { SESSION_COOKIE, sessionUser, signInRequired } from "./auth";
import { asUser, DEFAULT_USER } from "./db";

export async function userOfRequest(req?: Request): Promise<string | null> {
  if (!signInRequired()) return DEFAULT_USER;
  if (!req) return null;
  const name = await sessionUser(cookieOf(req, SESSION_COOKIE));
  if (!name) return null;
  return (await accountExists(name)) ? name : null;
}

// A route handler that runs as the signed-in account (401 without one).
export function withUser<C>(handler: (req: Request, ctx: C) => Promise<Response>): (req?: Request, ctx?: C) => Promise<Response> {
  return async (req?: Request, ctx?: C) => {
    const user = await userOfRequest(req);
    if (!user) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
    return asUser(user, () => handler(req ?? new Request("http://localhost/"), ctx as C));
  };
}
