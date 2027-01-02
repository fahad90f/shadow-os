// SPDX-License-Identifier: GPL-3.0-or-later
// What the admin dashboard's API routes share: who may call them, and which
// account a call is about.
import { NextResponse } from "next/server";
import { accountExists, botAccounts } from "./accounts";
import { ADMIN_COOKIE, ADMIN_UNSET, adminPassword, cookieOf, isAdmin, isAdminPassword } from "./admin";
import { checkMfa, lockedFor, mfaEnabled, mfaRequired, minutes, noteFailure, requestInfo } from "./authstore";
import { isManagerPassword, managerOf } from "./managers";
import { may, POWERS, type Power, type Staff } from "./powers";

const refused = (error: string, status: number) => NextResponse.json({ error }, { status });
const NOT_YOURS = "Your sign-in does not include this. Ask the admin.";

// Who is signed in; otherwise the answer that refuses the call. 'needs': one of these a manager must be
// allowed to do; without it the call is the admin's alone. A co-admin (lib/managers.ts, its own sign-in
// made a full admin) passes every check here exactly as the one true admin password does.
export async function staffOf(req: Request, ...needs: Power[]): Promise<Staff | NextResponse> {
  if (!adminPassword()) return refused(ADMIN_UNSET, 503);
  const sid = cookieOf(req, ADMIN_COOKIE);
  if (await isAdmin(sid)) return { admin: true, name: "admin", can: [...POWERS] };
  const manager = await managerOf(sid);
  if (!manager) return refused("Sign in to the admin dashboard first.", 401);
  if (manager.admin) return manager;
  return needs.some((p) => may(manager, p)) ? manager : refused(NOT_YOURS, 403);
}

// Null for a signed-in admin (or a manager allowed one of 'needs'); otherwise the answer that refuses the call.
export async function denied(req: Request, ...needs: Power[]): Promise<NextResponse | null> {
  const who = await staffOf(req, ...needs);
  return who instanceof NextResponse ? who : null;
}

// Null when this may be done; otherwise the refusal.
export const forbidden = (who: Staff, power: Power) => (may(who, power) ? null : refused(NOT_YOURS, 403));

// Whose wrong tries count: the address's; a manager's name's.
export function adminTries(req: Request, manager?: string): { kind: "admin" | "ip" | "name"; id: string }[] {
  const { ip } = requestInfo(req.headers);
  return [manager === undefined ? { kind: "admin", id: ip } : { kind: "name", id: `manager ${manager}` }, { kind: "ip", id: ip }];
}

// The admin password (with 'manager': that manager's own), and the authenticator's code when that is set
// up. Null when both are right (then noteSuccess); otherwise the answer: {error}, or {mfa: "code"} when the
// code is still to be typed. Wrong tries from one address (for one manager) lock it out for 15 minutes,
// then longer (lib/authstore.ts).
export async function unproven(req: Request, given: { password?: unknown; code?: unknown }, manager?: string): Promise<NextResponse | null> {
  const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
  const keys = adminTries(req, manager);
  const wait = await lockedFor(keys);
  if (wait > 0) return answer({ error: `Too many wrong tries. Try again in ${minutes(wait)} minutes.` }, 429);
  const wrong = async (body: unknown) => {
    await noteFailure(keys);
    await new Promise((r) => setTimeout(r, 400 + Math.random() * 400));
    return answer(body, 401);
  };
  const typed = typeof given.password === "string" ? given.password : "";
  if (manager === undefined ? !(await isAdminPassword(typed.trim())) : !(await isManagerPassword(manager, typed)))
    return wrong({ error: manager === undefined ? "That is not the admin password." : "Wrong username or password." });
  const [scope, name] = manager === undefined ? ["admin", "admin"] as const : ["manager", manager] as const;
  if (!mfaRequired() || !(await mfaEnabled(scope, name))) return null;
  if (given.code === undefined || given.code === "") return answer({ mfa: "code" });
  return (await checkMfa(scope, name, given.code)) ? null : wrong({ mfa: "code", error: "That code is not right (or was used already)." });
}

// The account named in ?user= (the first account without one).
export async function whose(req: Request): Promise<string> {
  const asked = (new URL(req.url).searchParams.get("user") ?? "").trim().toLowerCase();
  if (asked && (await accountExists(asked))) return asked;
  return (await botAccounts())[0];
}
