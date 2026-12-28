// SPDX-License-Identifier: GPL-3.0-or-later
// What the admin dashboard's API routes share: who may call them, and which
// account a call is about.
import { NextResponse } from "next/server";
import { accountExists, botAccounts } from "./accounts";
import { ADMIN_COOKIE, ADMIN_UNSET, adminPassword, cookieOf, isAdmin } from "./admin";

// Null for a signed-in admin; otherwise the answer that refuses the call.
export async function denied(req: Request): Promise<NextResponse | null> {
  if (!adminPassword()) return NextResponse.json({ error: ADMIN_UNSET }, { status: 503 });
  if (!(await isAdmin(cookieOf(req, ADMIN_COOKIE)))) return NextResponse.json({ error: "Sign in with the admin password first." }, { status: 401 });
  return null;
}

// The account named in ?user= (the first account without one).
export async function whose(req: Request): Promise<string> {
  const asked = (new URL(req.url).searchParams.get("user") ?? "").trim().toLowerCase();
  if (asked && (await accountExists(asked))) return asked;
  return (await botAccounts())[0];
}
