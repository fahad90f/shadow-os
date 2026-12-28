// SPDX-License-Identifier: GPL-3.0-or-later
// The admin dashboard's trade history of one account (?user=): every closed
// trade (GET), and taking trades off it (POST { ids }). Only with the admin cookie (ADMIN_PASSWORD).
import { NextResponse } from "next/server";
import { denied, whose } from "@/lib/adminapi";
import { loadAccount, removeTrades } from "@/lib/bot";
import { asUser, saveNow } from "@/lib/db";
import { loadSettings } from "@/lib/settings";
import { tradeViewOf } from "@/lib/state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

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

export async function POST(req: Request) {
  const no = await denied(req);
  if (no) return no;
  const body = (await req.json().catch(() => ({}))) as { action?: unknown; ids?: unknown };
  if (body.action !== "remove") return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  const ids = Array.isArray(body.ids) ? body.ids.map(Number).filter((n) => Number.isInteger(n)) : [];
  const user = await whose(req);
  return asUser(user, async () => {
    const error = await removeTrades(ids);
    if (!error) await saveNow(); // kept at once
    return NextResponse.json({ error, user, ...(await history()) }, { status: error ? 409 : 200 });
  });
}
