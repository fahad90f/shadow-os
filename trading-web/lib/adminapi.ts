// SPDX-License-Identifier: GPL-3.0-or-later
// What the admin dashboard's API routes share: who may call them, and which
// account a call is about.
import { NextResponse } from "next/server";
import { accountExists, botAccounts } from "./accounts";
import { ADMIN_COOKIE, ADMIN_UNSET, adminPassword, cookieOf, isAdmin, isAdminPassword } from "./admin";
import { checkMfa, lockedFor, mfaEnabled, mfaRequired, minutes, noteFailure, requestInfo } from "./authstore";

// Null for a signed-in admin; otherwise the answer that refuses the call.
export async function denied(req: Request): Promise<NextResponse | null> {
  if (!adminPassword()) return NextResponse.json({ error: ADMIN_UNSET }, { status: 503 });
  if (!(await isAdmin(cookieOf(req, ADMIN_COOKIE)))) return NextResponse.json({ error: "Sign in with the admin password first." }, { status: 401 });
  return null;
}

// Whose wrong tries count: the address's.
export function adminTries(req: Request): { kind: "admin" | "ip"; id: string }[] {
  const { ip } = requestInfo(req.headers);
  return [{ kind: "admin", id: ip }, { kind: "ip", id: ip }];
}

// The admin password, and the authenticator's code when that is set up. Null when both are right (then
// noteSuccess); otherwise the answer: {error}, or {mfa: "code"} when the code is still to be typed.
// Wrong tries from one address lock it out for 15 minutes, then longer (lib/authstore.ts).
export async function unproven(req: Request, given: { password?: unknown; code?: unknown }): Promise<NextResponse | null> {
  const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
  const keys = adminTries(req);
  const wait = await lockedFor(keys);
  if (wait > 0) return answer({ error: `Too many wrong tries. Try again in ${minutes(wait)} minutes.` }, 429);
  const wrong = async (body: unknown) => {
    await noteFailure(keys);
    await new Promise((r) => setTimeout(r, 400 + Math.random() * 400));
    return answer(body, 401);
  };
  if (!(await isAdminPassword(typeof given.password === "string" ? given.password.trim() : ""))) return wrong({ error: "That is not the admin password." });
  if (!mfaRequired() || !(await mfaEnabled("admin", "admin"))) return null;
  if (given.code === undefined || given.code === "") return answer({ mfa: "code" });
  return (await checkMfa("admin", "admin", given.code)) ? null : wrong({ mfa: "code", error: "That code is not right (or was used already)." });
}

// The account named in ?user= (the first account without one).
export async function whose(req: Request): Promise<string> {
  const asked = (new URL(req.url).searchParams.get("user") ?? "").trim().toLowerCase();
  if (asked && (await accountExists(asked))) return asked;
  return (await botAccounts())[0];
}
