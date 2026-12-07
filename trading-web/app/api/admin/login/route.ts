// SPDX-License-Identifier: GPL-3.0-or-later
// Sign in to the admin dashboard with ADMIN_PASSWORD (POST), or sign out (DELETE).
import { NextResponse } from "next/server";
import { ADMIN_COOKIE, ADMIN_HOURS, ADMIN_UNSET, adminPassword, adminToken, isAdminPassword } from "@/lib/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const cookieOptions = (maxAge: number) => ({
  httpOnly: true, sameSite: "strict" as const, secure: process.env.NODE_ENV === "production", path: "/", maxAge,
});

export async function POST(req: Request) {
  const password = adminPassword();
  if (!password) return NextResponse.json({ error: ADMIN_UNSET }, { status: 503 });
  const body = (await req.json().catch(() => ({}))) as { password?: unknown };
  const given = typeof body.password === "string" ? body.password.trim() : "";
  if (!(await isAdminPassword(given))) {
    await new Promise((r) => setTimeout(r, 600)); // slows down guessing
    return NextResponse.json({ error: "That is not the admin password." }, { status: 401 });
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.set(ADMIN_COOKIE, await adminToken(password), cookieOptions(ADMIN_HOURS * 3600));
  return res;
}

export async function DELETE() {
  const res = NextResponse.json({ ok: true });
  res.cookies.set(ADMIN_COOKIE, "", cookieOptions(0));
  return res;
}
