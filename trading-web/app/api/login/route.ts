// SPDX-License-Identifier: GPL-3.0-or-later
import { NextResponse } from "next/server";
import { appPassword, AUTH_COOKIE, passwordToken } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const password = appPassword();
  if (!password) return NextResponse.json({ ok: true });
  const body = (await req.json().catch(() => ({}))) as { password?: string };
  // The same time whatever is typed: compare hashes.
  const given = await passwordToken(String(body.password ?? ""));
  const want = await passwordToken(password);
  if (given !== want) return NextResponse.json({ error: "That is not the password." }, { status: 401 });
  const res = NextResponse.json({ ok: true });
  res.cookies.set(AUTH_COOKIE, want, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 60 * 60 * 24 * 30 });
  return res;
}
