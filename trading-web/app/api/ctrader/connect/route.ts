// SPDX-License-Identifier: GPL-3.0-or-later
// Broker page, "Connect cTrader": to id.ctrader.com, where the signed-in user
// lets this site trade the cTrader accounts they choose (lib/ctrader/oauth.ts).
import { NextResponse } from "next/server";
import { appKeys, authorizeUrl } from "@/lib/ctrader/oauth";
import { OAUTH_COOKIE, cookiePath, siteOf, startSignIn } from "@/lib/ctrader/web";
import { withUser } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleGET(req: Request) {
  const site = siteOf(req);
  const keys = appKeys(site);
  if (!keys) return NextResponse.redirect(`${site}/broker?error=${encodeURIComponent("The site has no cTrader application set up yet.")}`);
  const nonce = await startSignIn();
  const res = NextResponse.redirect(authorizeUrl(keys, nonce));
  res.cookies.set(OAUTH_COOKIE, nonce, { httpOnly: true, secure: site.startsWith("https:"), sameSite: "lax", path: cookiePath, maxAge: 600 });
  return res;
}

export const GET = withUser(handleGET);
