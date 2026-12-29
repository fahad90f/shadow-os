// SPDX-License-Identifier: GPL-3.0-or-later
// Runs before every page and API call:
//  1. A call that changes something (POST, PUT, PATCH, DELETE) sent by a page
//     of another site is refused (cross-site request forgery): browsers say
//     where a call comes from (Sec-Fetch-Site, Origin). The scheduler and the
//     MT5 bridge send neither and have keys of their own.
//  2. Every page and API needs a signed-in account (a well-signed session
//     cookie, lib/auth.ts), except the sign-in itself, the scheduler's
//     /api/tick (lib/timer.ts), the MT5 bridge's /api/mt5 (lib/alerts.ts), the
//     Windows VPS's /api/mt5host (lib/mt5host.ts) and the admin dashboard (its own sign-in, lib/admin.ts). Whether the session
//     is still alive, its second step done and whose data a call reads, the
//     API routes check against the database (lib/session.ts).
//  3. Pages get a Content Security Policy with a fresh nonce: only the site's
//     own scripts run (and what they load: the TradingView chart, Cloudflare
//     Turnstile), nothing injected; the site cannot be framed.
import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, sessionUser, signInRequired } from "./lib/auth";

const OPEN = ["/login", "/api/login", "/api/tick", "/api/mt5", "/api/mt5host", "/admin/dashboard"];
const KEYED = ["/api/tick", "/api/mt5", "/api/mt5host"]; // their own keys; not called from a browser
const CHANGES = new Set(["POST", "PUT", "PATCH", "DELETE"]);

// Only the owner account sees and uses the advanced features. Every other
// account sees Live, History, Portfolio, Risk and About, and connects and runs
// its own MetaTrader 5 (/mt5, /api/mt5account).
const OWNER = "fahad";
const OWNER_PAGES = ["/analysis", "/desk", "/alerts", "/broker", "/models", "/settings"];
const OWNER_APIS = ["/api/settings", "/api/desk", "/api/review", "/api/alerts", "/api/ctrader"];
function ownerOnly(path: string): boolean {
  return OWNER_PAGES.includes(path) || OWNER_APIS.some((p) => path === p || path.startsWith(`${p}/`));
}

function crossSite(req: NextRequest): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site) return site !== "same-origin" && site !== "none";
  const origin = req.headers.get("origin");
  if (!origin) return false; // not a browser page (a script, the bridge): its key or session decides
  try {
    return new URL(origin).host !== (req.headers.get("x-forwarded-host") || req.headers.get("host"));
  } catch {
    return true;
  }
}

function contentSecurityPolicy(nonce: string): string {
  const dev = process.env.NODE_ENV === "development";
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "frame-src https://challenges.cloudflare.com https://*.tradingview.com https://*.tradingview-widget.com",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(dev ? [] : ["upgrade-insecure-requests"]),
  ].join("; ");
}

function withPolicy(req: NextRequest): NextResponse {
  const nonce = btoa(crypto.randomUUID());
  const policy = contentSecurityPolicy(nonce);
  const headers = new Headers(req.headers);
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", policy);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set("Content-Security-Policy", policy);
  return res;
}

export async function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;
  const api = path.startsWith("/api/");
  if (api && CHANGES.has(req.method) && !KEYED.includes(path) && crossSite(req))
    return NextResponse.json({ error: "Refused: this call came from another site." }, { status: 403 });

  const page = (): NextResponse => (api ? NextResponse.next() : withPolicy(req));
  if (!signInRequired() || OPEN.includes(path) || path.startsWith("/api/admin/")) return page();
  const user = await sessionUser(req.cookies.get(SESSION_COOKIE)?.value);
  if (user) {
    // An advanced page or API on a non-owner account: not available.
    if (user !== OWNER && ownerOnly(path)) {
      if (api) return NextResponse.json({ error: "This feature is not available on your account." }, { status: 403 });
      const home = req.nextUrl.clone();
      home.pathname = "/";
      return NextResponse.redirect(home);
    }
    return page();
  }
  if (api) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  return NextResponse.redirect(url);
}

export const config = {
  // "/" on its own: under a basePath the pattern below does not cover the app's front page.
  matcher: ["/", "/((?!_next/|favicon.ico|icon.svg).*)"],
};
