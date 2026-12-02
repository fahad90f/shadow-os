// SPDX-License-Identifier: GPL-3.0-or-later
// With APP_PASSWORD set, every page and API needs the sign-in cookie, except
// the sign-in itself and the scheduler's /api/tick (which has CRON_SECRET).
import { NextResponse, type NextRequest } from "next/server";
import { AUTH_COOKIE, signedIn } from "./lib/auth";

export async function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;
  if (path === "/login" || path === "/api/login" || path === "/api/tick") return NextResponse.next();
  if (await signedIn(req.cookies.get(AUTH_COOKIE)?.value)) return NextResponse.next();
  if (path.startsWith("/api/")) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  return NextResponse.redirect(url);
}

export const config = {
  // "/" on its own: under a basePath the pattern below does not cover the app's front page.
  matcher: ["/", "/((?!_next/|favicon.ico|icon.svg).*)"],
};
