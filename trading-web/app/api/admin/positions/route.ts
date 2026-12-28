// SPDX-License-Identifier: GPL-3.0-or-later
// The admin dashboard's accounts at a glance with their open trades (GET), and
// changing the stop of open trades (POST { mode, r, trades: [{ user, id }] }):
// back to the first stop, to the entry, to a trailing stop, or to the
// account's own rules (lib/bot.ts changeStop). Only with the admin cookie.
import { NextResponse } from "next/server";
import { accountExists } from "@/lib/accounts";
import { denied } from "@/lib/adminapi";
import { adminAccounts } from "@/lib/adminview";
import { BUSY, changeStop } from "@/lib/bot";
import { ctraderSync } from "@/lib/ctrader/sync";
import { asUser, log, saveNow } from "@/lib/db";
import { withPricesOnce } from "@/lib/sameprices";
import { STOP_MODES, type StopMode } from "@/lib/trail";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MOST = 50; // trades in one call
const TRIES = 12, WAIT_MS = 1000; // while the bot is looking at the account

export async function GET(req: Request) {
  const no = await denied(req);
  if (no) return no;
  return NextResponse.json({ now: Date.now(), accounts: await adminAccounts() }, { headers: { "Cache-Control": "no-store" } });
}

async function changed(user: string, id: number, mode: StopMode, r: number): Promise<string> {
  if (!user || !(await accountExists(user))) return "There is no such account.";
  return asUser(user, async () => {
    let error = "";
    for (let i = 0; i < TRIES; i++) {
      error = await changeStop(id, mode, r);
      if (error !== BUSY) break;
      await new Promise((done) => setTimeout(done, WAIT_MS));
    }
    // The copies on cTrader follow at once, not at the bot's next run.
    if (!error) await ctraderSync().catch((e) => log("error", `cTrader: ${(e as Error).message}`));
    return error;
  });
}

export async function POST(req: Request) {
  const no = await denied(req);
  if (no) return no;
  const body = (await req.json().catch(() => ({}))) as { mode?: unknown; r?: unknown; trades?: unknown };
  const mode = STOP_MODES.find((m) => m === body.mode);
  if (!mode) return NextResponse.json({ error: "Unknown action." }, { status: 400 });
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
      for (const id of ids) out.push({ user, id, error: await changed(user, id, mode, r) });
      return out;
    }));
    return done.flat();
  });
  if (results.some((x) => !x.error)) await saveNow(); // kept at once
  const failed = results.filter((x) => x.error);
  const error = failed.length === results.length ? failed[0].error : "";
  return NextResponse.json({ error, results, now: Date.now(), accounts: await adminAccounts() }, { status: error ? 409 : 200 });
}
