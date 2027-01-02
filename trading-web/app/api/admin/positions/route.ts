// SPDX-License-Identifier: GPL-3.0-or-later
// The admin dashboard's accounts at a glance with their open trades (GET, and
// who is signed in; with ?entries=1 the entries the bot left, to open by hand);
// changing the stop of open trades (POST { mode, r, trades: [{ user, id }] }):
// back to the first stop, to the entry, to a trailing stop, or to the
// account's own rules (lib/bot.ts changeStop); closing open trades at the price
// now (POST { action: "close", trades }); and opening an entry the bot left
// (POST { action: "open", user, symbol, interval, setup }). Only with the admin
// cookie; a manager (lib/managers.ts) may read, and with "trades" open such an
// entry and close what was opened today.
import { NextResponse } from "next/server";
import { accountExists } from "@/lib/accounts";
import { denied, staffOf } from "@/lib/adminapi";
import { adminAccounts, forManager, openEntries } from "@/lib/adminview";
import { BUSY, changeStop, closeByHand, loadAccount, placeByHand } from "@/lib/bot";
import { ctraderSync } from "@/lib/ctrader/sync";
import { asUser, log, saveNow } from "@/lib/db";
import { sendDiscord } from "@/lib/discord";
import { noteManager } from "@/lib/managers";
import { displayName } from "@/lib/market";
import { dayStart, POWERS, type Staff } from "@/lib/powers";
import { withPricesOnce } from "@/lib/sameprices";
import { loadSettings } from "@/lib/settings";
import { STOP_MODES, type StopMode } from "@/lib/trail";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MOST = 50; // trades in one call
const TRIES = 12, WAIT_MS = 1000; // while the bot is looking at the account

const listing = async (who: Staff) => {
  const accounts = await adminAccounts();
  return { me: who, now: Date.now(), accounts: who.admin ? accounts : accounts.map(forManager) };
};

export async function GET(req: Request) {
  const who = await staffOf(req, ...POWERS);
  if (who instanceof NextResponse) return who;
  if (new URL(req.url).searchParams.get("entries")) {
    const no = await denied(req, "trades");
    return no ?? NextResponse.json({ entries: await openEntries() }, { headers: { "Cache-Control": "no-store" } });
  }
  return NextResponse.json(await listing(who), { headers: { "Cache-Control": "no-store" } });
}

// As that account, again while the bot is looking at it.
async function asAccount(user: string, work: () => Promise<string>): Promise<string> {
  if (!user || !(await accountExists(user))) return "There is no such account.";
  return asUser(user, async () => {
    let error = "";
    for (let i = 0; i < TRIES; i++) {
      error = await work();
      if (error !== BUSY) break;
      await new Promise((done) => setTimeout(done, WAIT_MS));
    }
    // The copies on cTrader follow at once, not at the bot's next run.
    if (!error) await ctraderSync().catch((e) => log("error", `cTrader: ${(e as Error).message}`));
    return error;
  });
}

// Closed at the price now; a manager only what was opened today.
const closed = (who: Staff, user: string, id: number) => asAccount(user, async () => {
  const p = (await loadAccount(await loadSettings())).account.positions().find((x) => x.id === id);
  if (!p) return "This trade is no longer open.";
  if (!who.admin && p.openedAt < dayStart(Date.now())) return "This trade was not opened today: only the admin can close it.";
  const error = await closeByHand(id);
  if (!error && who.name !== "admin") await noteManager(who.name, `closed ${p.isLong ? "BUY" : "SELL"} ${displayName(p.symbol)} on ${user} (trade ${id})`);
  return error;
});

interface Body { action?: unknown; mode?: unknown; r?: unknown; trades?: unknown; user?: unknown; symbol?: unknown; interval?: unknown; setup?: unknown }

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as Body;
  const byHand = body.action === "close" || body.action === "open";
  const who = await staffOf(req, ...(byHand ? ["trades" as const] : []));
  if (who instanceof NextResponse) return who;
  if (body.action === "open") {
    const user = String(body.user ?? "").trim().toLowerCase(), symbol = String(body.symbol ?? ""), interval = String(body.interval ?? ""), setup = String(body.setup ?? "");
    if (!setup) return NextResponse.json({ error: "Choose an entry first." }, { status: 400 });
    const error = await asAccount(user, () => placeByHand(symbol, interval, setup));
    if (!error) {
      if (who.name !== "admin") await noteManager(who.name, `opened ${displayName(symbol)} ${interval} on ${user}`);
      await saveNow(); // kept at once
      void sendDiscord(); // and said in the channel (not waited for)
    }
    return NextResponse.json({ error, ...(await listing(who)) }, { status: error ? 409 : 200 });
  }
  // (A close is only a close: a stop sent with it is not looked at, since a manager may not move one.)
  const mode = byHand ? undefined : STOP_MODES.find((m) => m === body.mode);
  if (!mode && !byHand) return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  const r = body.r === undefined ? 1 : Number(body.r);
  const asked = (Array.isArray(body.trades) ? body.trades : []) as { user?: unknown; id?: unknown }[];
  const trades = asked.map((t) => ({ user: String(t?.user ?? "").trim().toLowerCase(), id: Number(t?.id) })).filter((t) => t.user && Number.isInteger(t.id));
  if (!trades.length) return NextResponse.json({ error: "Choose a trade first." }, { status: 400 });
  if (trades.length > MOST) return NextResponse.json({ error: `At most ${MOST} trades at a time.` }, { status: 400 });
  // One reading of each market's price for all of them: the same trade gets the same stop on every account.
  const results = await withPricesOnce(async () => {
    const byUser = new Map<string, number[]>();
    for (const t of trades) byUser.set(t.user, [...(byUser.get(t.user) ?? []), t.id]);
    const done = await Promise.all([...byUser].map(async ([user, ids]) => {
      const out: { user: string; id: number; error: string }[] = [];
      for (const id of ids) out.push({ user, id, error: await (mode ? asAccount(user, () => changeStop(id, mode, r)) : closed(who, user, id)) });
      return out;
    }));
    return done.flat();
  });
  if (results.some((x) => !x.error)) {
    await saveNow(); // kept at once
    void sendDiscord(); // and said in the channel (not waited for)
  }
  const failed = results.filter((x) => x.error);
  const error = failed.length === results.length ? failed[0].error : "";
  return NextResponse.json({ error, results, ...(await listing(who)) }, { status: error ? 409 : 200 });
}
