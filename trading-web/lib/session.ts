// SPDX-License-Identifier: GPL-3.0-or-later
// Whose data an API call reads and changes: the account of a live session
// (lib/auth.ts signs the cookie, lib/authstore.ts keeps the session) whose
// second step is done, and which still exists (the admin may have deleted
// it). A site without sign-in (your computer) is the account "fahad".
import { NextResponse } from "next/server";
import { accountExists } from "./accounts";
import { cookieOf } from "./admin";
import { SESSION_COOKIE, sessionClaim, signInRequired } from "./auth";
import { getSession, mfaRequired, type SessionRecord } from "./authstore";
import { asUser, DEFAULT_USER } from "./db";

export interface RequestSession { username: string; sid: string; session: SessionRecord }

// The live session of a request, whatever its second step (null without one).
export async function sessionOfRequest(req?: Request): Promise<RequestSession | null> {
  if (!req || !signInRequired()) return null;
  const claim = await sessionClaim(cookieOf(req, SESSION_COOKIE));
  if (!claim) return null;
  const session = await getSession(claim.username, claim.sid);
  if (!session) return null;
  if (!(await accountExists(claim.username))) return null;
  return { ...claim, session };
}

export async function userOfRequest(req?: Request): Promise<string | null> {
  if (!signInRequired()) return DEFAULT_USER;
  const s = await sessionOfRequest(req);
  if (!s) return null;
  // The authenticator is not set up yet: only the setup page may be used.
  if (s.session.mfa !== "ok" && mfaRequired()) return null;
  return s.username;
}

// A route handler that runs as the signed-in account (401 without one).
export function withUser<C>(handler: (req: Request, ctx: C) => Promise<Response>): (req?: Request, ctx?: C) => Promise<Response> {
  return async (req?: Request, ctx?: C) => {
    const user = await userOfRequest(req);
    if (!user) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
    return asUser(user, () => handler(req ?? new Request("http://localhost/"), ctx as C));
  };
}
