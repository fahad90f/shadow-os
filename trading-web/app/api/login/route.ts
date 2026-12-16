// SPDX-License-Identifier: GPL-3.0-or-later
// Sign in with an account's username and password (POST), or sign out
// (DELETE). There is no sign-up: the admin creates the accounts.
import { NextResponse } from "next/server";
import { checkLogin } from "@/lib/accounts";
import { SESSION_COOKIE, sessionCookieOptions, SESSION_DAYS, sessionToken, signInRequired } from "@/lib/auth";
import { clientIp, turnstileEnabled, verifyTurnstile } from "@/lib/turnstile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!signInRequired()) return NextResponse.json({ ok: true, user: "" });
  const body = (await req.json().catch(() => ({}))) as { username?: unknown; password?: unknown; turnstile?: unknown };
  // Cloudflare Turnstile (lib/turnstile.ts), before the password is checked.
  if (turnstileEnabled() && !(await verifyTurnstile(body.turnstile, "login", clientIp(req.headers))))
    return NextResponse.json({ error: "The bot check did not pass; wait for it to finish and try again." }, { status: 403 });
  const user = await checkLogin(body.username, body.password);
  if (!user) {
    await new Promise((r) => setTimeout(r, 600)); // slows down guessing
    return NextResponse.json({ error: "Wrong username or password." }, { status: 401 });
  }
  const res = NextResponse.json({ ok: true, user });
  res.cookies.set(SESSION_COOKIE, await sessionToken(user), sessionCookieOptions(SESSION_DAYS * 86_400));
  return res;
}

export async function DELETE() {
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, "", sessionCookieOptions(0));
  return res;
}
