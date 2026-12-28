// SPDX-License-Identifier: GPL-3.0-or-later
// The admin dashboard's trade history of one account (?user=): every closed
// trade (GET); taking trades off it (POST { action: "remove", ids }); and
// changing the result of closed trades (lib/edittrade.ts), after a look at what
// it would be (POST { action: "preview" | "edit", mode, value, trades: [{ user, id }] }).
// Only with the admin cookie (ADMIN_PASSWORD).
import { NextResponse } from "next/server";
import { accountExists, listAccounts } from "@/lib/accounts";
import { denied, whose } from "@/lib/adminapi";
import { loadAccount, removeTrades } from "@/lib/bot";
import { asUser, saveNow } from "@/lib/db";
import { EDIT_MODES } from "@/lib/edited";
import { EDIT_BUSY, editTrade, previewEdit, ruleError, type Preview } from "@/lib/edittrade";
import { loadSettings } from "@/lib/settings";
import { tradeViewOf } from "@/lib/state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MOST = 50; // trades changed in one call
const TRIES = 12, WAIT_MS = 1000; // while the bot is looking at the account

async function history() {
  const settings = await loadSettings();
  const acc = await loadAccount(settings);
  const account = acc.account;
  const stats = account.stats();
  return {
    trades: account.trades().slice().reverse().map(tradeViewOf),
    balance: account.balance(),
    currency: "USD",
    wins: stats.wins,
    losses: stats.losses,
  };
}

export async function GET(req: Request) {
  const no = await denied(req);
  if (no) return no;
  const user = await whose(req);
  return NextResponse.json({ user, ...(await asUser(user, history)) }, { headers: { "Cache-Control": "no-store" } });
}

interface Body { action?: unknown; ids?: unknown; mode?: unknown; value?: unknown; trades?: unknown }
interface Asked { user: string; id: number }

export async function POST(req: Request) {
  const no = await denied(req);
  if (no) return no;
  const body = (await req.json().catch(() => ({}))) as Body;
  if (body.action === "preview" || body.action === "edit") return change(req, body, body.action);
  if (body.action !== "remove") return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  const ids = Array.isArray(body.ids) ? body.ids.map(Number).filter((n) => Number.isInteger(n)) : [];
  const user = await whose(req);
  return asUser(user, async () => {
    const error = await removeTrades(ids);
    if (!error) await saveNow(); // kept at once
    return NextResponse.json({ error, user, ...(await history()) }, { status: error ? 409 : 200 });
  });
}

// The trades asked for, account by account at the same time, each account's one after the other.
async function each<T>(trades: Asked[], work: (user: string, id: number) => Promise<T>): Promise<T[]> {
  const byUser = new Map<string, number[]>();
  for (const t of trades) byUser.set(t.user, [...(byUser.get(t.user) ?? []), t.id]);
  const done = await Promise.all([...byUser].map(([user, ids]) => asUser(user, async () => {
    const out: T[] = [];
    for (const id of ids) out.push(await work(user, id));
    return out;
  })));
  return done.flat();
}

async function change(req: Request, body: Body, action: "preview" | "edit") {
  const mode = EDIT_MODES.find((m) => m === body.mode);
  if (!mode) return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  const value = mode === "be" || mode === "trail" ? Number(body.value) : 0;
  const wrong = ruleError(mode, value);
  if (wrong) return NextResponse.json({ error: wrong }, { status: 400 });
  const asked = ((Array.isArray(body.trades) ? body.trades : []) as { user?: unknown; id?: unknown }[])
    .map((t): Asked => ({ user: String(t?.user ?? "").trim().toLowerCase(), id: Number(t?.id) })).filter((t) => t.user && Number.isInteger(t.id));
  if (!asked.length) return NextResponse.json({ error: "Choose a trade first." }, { status: 400 });
  if (asked.length > MOST) return NextResponse.json({ error: `At most ${MOST} trades at a time.` }, { status: 400 });
  for (const user of new Set(asked.map((t) => t.user)))
    if (!(await accountExists(user))) return NextResponse.json({ error: "There is no such account." }, { status: 404 });

  if (action === "preview") {
    const rows = (await each(asked, (user, id) => previewEdit(user, id, mode, value))).filter((r): r is Preview => r !== null);
    // One trade: the same one on the other accounts too.
    const others: Preview[] = [];
    if (asked.length === 1) {
      const { user, id } = asked[0];
      const t = await asUser(user, async () => (await loadAccount(await loadSettings())).account.trades().find((x) => x.id === id));
      const rest = t ? (await listAccounts()).filter((a) => a.username !== user) : [];
      for (const r of await Promise.all(rest.map((a) => asUser(a.username, () => previewEdit(a.username, t!, mode, value))))) if (r) others.push(r);
    }
    return NextResponse.json({ rows, others });
  }

  const results = await each(asked, async (user, id) => {
    let error = "";
    for (let i = 0; i < TRIES; i++) {
      error = await editTrade(id, mode, value);
      if (error !== EDIT_BUSY) break;
      await new Promise((done) => setTimeout(done, WAIT_MS));
    }
    return { user, id, error };
  });
  if (results.some((r) => !r.error)) await saveNow(); // kept at once
  const error = results.every((r) => r.error) ? results[0].error : "";
  const user = await whose(req);
  return NextResponse.json({ error, results, user, ...(await asUser(user, history)) }, { status: error ? 409 : 200 });
}
