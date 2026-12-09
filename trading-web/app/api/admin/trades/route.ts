// SPDX-License-Identifier: GPL-3.0-or-later
// The admin dashboard's trade history of one account (?user=): every closed
// trade (GET), and taking trades off it (POST { ids }). Only with the admin cookie (ADMIN_PASSWORD).
import { NextResponse } from "next/server";
import { ADMIN_COOKIE, ADMIN_UNSET, adminPassword, cookieOf, isAdmin } from "@/lib/admin";
import { loadAccount, removeTrades } from "@/lib/bot";
import { accountExists, botAccounts } from "@/lib/accounts";
import { asUser, saveNow } from "@/lib/db";
import { loadSettings } from "@/lib/settings";
import { tradeViewOf } from "@/lib/state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function denied(req: Request): Promise<NextResponse | null> {
  if (!adminPassword()) return NextResponse.json({ error: ADMIN_UNSET }, { status: 503 });
  if (!(await isAdmin(cookieOf(req, ADMIN_COOKIE)))) return NextResponse.json({ error: "Sign in with the admin password first." }, { status: 401 });
  return null;
}

// Whose trades: the account named in ?user= (the first account without one).
async function whose(req: Request): Promise<string> {
  const asked = (new URL(req.url).searchParams.get("user") ?? "").trim().toLowerCase();
  if (asked && (await accountExists(asked))) return asked;
  return (await botAccounts())[0];
}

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
