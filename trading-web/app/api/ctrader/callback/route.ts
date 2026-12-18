// SPDX-License-Identifier: GPL-3.0-or-later
// Back from id.ctrader.com: the code becomes the account's tokens (kept
// sealed, lib/ctrader/store.ts), and the cTrader accounts they may trade are
// listed. Then back to the Broker page.
import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { cookieOf } from "@/lib/admin";
import { log } from "@/lib/db";
import { appKeys, exchangeCode } from "@/lib/ctrader/oauth";
import { listAccounts } from "@/lib/ctrader/session";
import { loadState, note, saveState, seal } from "@/lib/ctrader/store";
import { OAUTH_COOKIE, cookiePath, finishSignIn, siteOf } from "@/lib/ctrader/web";
import { withUser } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleGET(req: Request) {
  const site = siteOf(req);
  const url = new URL(req.url);
  const back = (q: string) => {
    const res = NextResponse.redirect(`${site}/broker?${q}`);
    res.cookies.set(OAUTH_COOKIE, "", { path: cookiePath, maxAge: 0 });
    return res;
  };
  const fail = (why: string) => back(`error=${encodeURIComponent(why)}`);
  const keys = appKeys(site);
  if (!keys) return fail("The site has no cTrader application set up yet.");
  // The state cTrader sends back must be this browser's own nonce (the cookie),
  // so that a sign-in code made by somebody else cannot be slipped in.
  const nonce = cookieOf(req, OAUTH_COOKIE);
  const state = url.searchParams.get("state") ?? "";
  const sameState = !!nonce && state.length === nonce.length && timingSafeEqual(Buffer.from(state), Buffer.from(nonce));
  if (!sameState || !(await finishSignIn(nonce))) return fail("This cTrader sign-in was not started here, or took more than ten minutes. Try again.");
  const code = url.searchParams.get("code") ?? "";
  if (!code) return fail(url.searchParams.get("error_description") || url.searchParams.get("error") || "cTrader sent no sign-in code (was access allowed?).");
  try {
    const tokens = await exchangeCode(keys, code);
    const accounts = await listAccounts(keys, tokens.accessToken);
    const s = await loadState();
    const now = Date.now();
    s.tokens = seal(tokens, keys.clientSecret);
    s.connectedAt = now;
    s.accounts = accounts;
    if (!accounts.some((a) => a.id === s.accountId)) {
      s.accountId = accounts.length === 1 ? accounts[0].id : 0;
      s.copy = false;
      s.info = null;
    }
    note(s, "info", `Connected to cTrader: ${accounts.length} account${accounts.length === 1 ? "" : "s"} (${accounts.map((a) => `${a.broker || "broker"} ${a.login || a.id} ${a.isLive ? "live" : "demo"}`).join(", ") || "none"}).`, now);
    await saveState(s);
    await log("info", `cTrader connected: ${accounts.length} trading account${accounts.length === 1 ? "" : "s"} allowed.`);
    return back("connected=1");
  } catch (e) {
    return fail((e as Error).message);
  }
}

export const GET = withUser(handleGET);
