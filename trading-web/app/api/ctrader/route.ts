// SPDX-License-Identifier: GPL-3.0-or-later
// The Broker page: the account's cTrader connection as it stands (never its
// tokens), and what the page changes: the account chosen, whether the bot's
// trades are copied there, how they are sized, a market's name at the
// broker, a check of the account, and disconnecting (lib/ctrader).
import { NextResponse } from "next/server";
import { alertBox } from "@/lib/alerts";
import { log } from "@/lib/db";
import { appKeys } from "@/lib/ctrader/oauth";
import { listAccounts } from "@/lib/ctrader/session";
import { emptyState, loadState, note, saveState, unseal, type CtraderState } from "@/lib/ctrader/store";
import { ctraderCheck } from "@/lib/ctrader/sync";
import { siteOf } from "@/lib/ctrader/web";
import { loadSettings } from "@/lib/settings";
import { withUser } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function view(s: CtraderState, req: Request) {
  const keys = appKeys(siteOf(req));
  return {
    configured: !!keys,
    redirectUri: keys?.redirectUri ?? `${siteOf(req)}/api/ctrader/callback`,
    connected: !!s.tokens,
    connectedAt: s.connectedAt,
    accounts: s.accounts,
    accountId: s.accountId,
    copy: s.copy,
    sizing: s.sizing,
    symbols: s.symbols,
    info: s.info,
    open: s.open,
    activity: s.activity.slice(-40).reverse(),
    lastSync: s.lastSync,
    now: Date.now(),
  };
}

async function markets(): Promise<string[]> {
  const settings = await loadSettings();
  return [...new Set(settings.watchlist[settings.source] ?? [settings.symbol])];
}

async function handleGET(req: Request) {
  return NextResponse.json(view(await loadState(), req), { headers: { "Cache-Control": "no-store" } });
}

async function handlePOST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { action?: string; accountId?: unknown; on?: unknown; sizing?: unknown; symbol?: unknown; name?: unknown };
  const s = await loadState();
  const now = Date.now();
  const bad = (error: string) => NextResponse.json({ error, ...view(s, req) }, { status: 400 });
  const ok = async (extra: Record<string, unknown> = {}) => {
    await saveState(s);
    return NextResponse.json({ error: "", ...extra, ...view(s, req) });
  };
  switch (body.action) {
    case "select": {
      const id = Number(body.accountId);
      const account = s.accounts.find((a) => a.id === id);
      if (!account) return bad("That account is not one this cTrader sign-in allows.");
      if (s.open.length && id !== s.accountId) return bad("Copies are still open on the current account: close them (or wait for them to close) first.");
      if (id !== s.accountId) {
        s.accountId = id;
        s.copy = false;
        s.info = null;
        note(s, "info", `Account chosen: ${account.broker || "broker"} ${account.login || account.id} (${account.isLive ? "live" : "demo"}). Copying is off until you turn it on.`, now);
      }
      return ok();
    }
    case "copy": {
      const on = body.on === true;
      if (on && (!s.tokens || !s.accountId)) return bad("Connect cTrader and choose an account first.");
      if (on && !s.copy) {
        // From now on: the trades the bot made before are not copied late.
        s.cursor = (await alertBox()).next - 1;
        const account = s.accounts.find((a) => a.id === s.accountId);
        note(s, "info", `Copying on: the bot's next trades go to ${account?.broker || "cTrader"} ${account?.login || s.accountId} (${account?.isLive ? "LIVE, real money" : "demo"}).`, now);
        await log("info", `cTrader: the bot's trades are copied to ${account?.broker || "cTrader"} ${account?.login || s.accountId} (${account?.isLive ? "live" : "demo"}) from now on.`);
      } else if (!on && s.copy) {
        note(s, "info", "Copying off: new trades are not copied. Open copies stay open on the broker; close them in cTrader if you want.", now);
        await log("info", "cTrader: copying turned off.");
      }
      s.copy = on;
      return ok();
    }
    case "sizing": {
      if (body.sizing !== "risk" && body.sizing !== "same") return bad("Unknown sizing.");
      s.sizing = body.sizing;
      return ok();
    }
    case "symbol": {
      const site = String(body.symbol ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      const name = String(body.name ?? "").trim().slice(0, 40);
      if (!site) return bad("Which market?");
      if (name) s.symbols[site] = name;
      else delete s.symbols[site];
      await saveState(s);
      const check = await ctraderCheck(await markets());
      return NextResponse.json({ error: check.error, matches: check.matches, ...view(await loadState(), req) });
    }
    case "check": {
      const check = await ctraderCheck(await markets());
      return NextResponse.json({ error: check.error, matches: check.matches, ...view(await loadState(), req) });
    }
    case "accounts": {
      const keys = appKeys(siteOf(req));
      const tokens = keys ? unseal(s.tokens, keys.clientSecret) : null;
      if (!keys || !tokens) return bad("Connect cTrader again.");
      try {
        s.accounts = await listAccounts(keys, tokens.accessToken);
      } catch (e) {
        return bad((e as Error).message);
      }
      if (!s.accounts.some((a) => a.id === s.accountId)) {
        s.accountId = 0;
        s.copy = false;
      }
      return ok();
    }
    case "disconnect": {
      const keep = { activity: s.activity };
      Object.assign(s, emptyState(), keep);
      note(s, "info", "Disconnected from cTrader: the site no longer keeps the sign-in. Open copies stay open on the broker.", now);
      await log("info", "cTrader disconnected.");
      return ok();
    }
    default:
      return bad("Unknown action.");
  }
}

export const GET = withUser(handleGET);
export const POST = withUser(handlePOST);
