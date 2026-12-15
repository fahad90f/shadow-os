// SPDX-License-Identifier: GPL-3.0-or-later
// Every page and API needs a signed-in account (a valid session cookie,
// lib/auth.ts), except the sign-in itself, the scheduler's /api/tick (it has
// its own key, lib/timer.ts), the MT5 bridge's /api/mt5 (the account's bridge
// key, lib/alerts.ts) and the admin dashboard (ADMIN_PASSWORD, so the admin
// can create the first accounts). Whether the account still exists, and
// whose data a call reads, the API routes check (lib/session.ts).
import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, sessionUser, signInRequired } from "./lib/auth";

const OPEN = ["/login", "/api/login", "/api/tick", "/api/mt5", "/admin/dashboard"];

export async function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;
  if (!signInRequired() || OPEN.includes(path) || path.startsWith("/api/admin/")) return NextResponse.next();
  if (await sessionUser(req.cookies.get(SESSION_COOKIE)?.value)) return NextResponse.next();
  if (path.startsWith("/api/")) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  return NextResponse.redirect(url);
}

export const config = {
  // "/" on its own: under a basePath the pattern below does not cover the app's front page.
  matcher: ["/", "/((?!_next/|favicon.ico|icon.svg).*)"],
};
