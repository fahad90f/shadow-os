// SPDX-License-Identifier: GPL-3.0-or-later
// The admin dashboard's accounts (only with the admin cookie, ADMIN_PASSWORD):
// the list (GET), and creating one, setting its password, resetting its
// second sign-in step (lost phone) or deleting it with all its data (POST
// { action, username, password }). A new password or a reset second step
// signs the account out everywhere. There is no sign-up: this is the only way
// an account is made. A manager (lib/managers.ts) with "accounts" may create
// one, and nothing else here.
import { NextResponse } from "next/server";
import { accountExists, createAccount, deleteAccount, ensureFirstAccount, listAccounts, setPassword } from "@/lib/accounts";
import { denied, staffOf } from "@/lib/adminapi";
import { endAllSessions, mfaEnabled, removeMfa } from "@/lib/authstore";
import { databaseKind, DEFAULT_USER, importStatus } from "@/lib/db";
import { noteManager } from "@/lib/managers";

// An optional number from the form: "" or missing means "copy the source
// account's value", so it is left out (undefined), not read as 0.
function optNum(v: unknown): number | undefined {
  if (v === undefined || v === null || String(v).trim() === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN; // NaN fails the range check with a clear message
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function listing() {
  await ensureFirstAccount();
  const accounts = await listAccounts();
  const mfa: Record<string, boolean> = {};
  for (const a of accounts) mfa[a.username] = await mfaEnabled("user", a.username).catch(() => false);
  return { accounts, mfa, database: databaseKind(), imported: await importStatus().catch(() => null) };
}

export async function GET(req: Request) {
  const no = await denied(req);
  if (no) return no;
  return NextResponse.json(await listing(), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as {
    action?: unknown; username?: unknown; password?: unknown; confirm?: unknown;
    copyFrom?: unknown; timeframe?: unknown; balance?: unknown; risk?: unknown; dailyLoss?: unknown; maxDrawdown?: unknown;
  };
  const who = await staffOf(req, ...(body.action === "create" ? ["accounts" as const] : []));
  if (who instanceof NextResponse) return who;
  let error: string;
  if (body.action === "create") {
    // New accounts are a copy of fahad (markets, price service, strategy rules,
    // hours, news) with auto-trade on, so they trade at once. The form may
    // override the balance, the risk per trade, the daily loss limit, the max
    // drawdown and the timeframe; anything left blank keeps fahad's value.
    const copyFrom = who.admin && body.copyFrom !== undefined && String(body.copyFrom).trim() ? String(body.copyFrom).trim().toLowerCase() : DEFAULT_USER;
    const timeframe = body.timeframe !== undefined && String(body.timeframe).trim() ? [String(body.timeframe).trim()] : undefined;
    error = await createAccount(body.username, body.password, {
      copyFrom, timeframes: timeframe, autoTrade: true,
      startingBalance: optNum(body.balance), riskPerTradePct: optNum(body.risk),
      maxDailyLossPct: optNum(body.dailyLoss), maxDrawdownPct: optNum(body.maxDrawdown),
    });
    if (!who.admin) {
      if (!error) await noteManager(who.name, `made the account ${String(body.username).trim().toLowerCase()}`);
      return NextResponse.json({ error }, { status: error ? 400 : 200 });
    }
  }
  else if (body.action === "password") {
    error = await setPassword(body.username, body.password);
    if (!error) await endAllSessions(String(body.username).trim().toLowerCase());
  } else if (body.action === "reset-mfa") {
    const name = String(body.username ?? "").trim().toLowerCase();
    if (!(await accountExists(name))) error = "No such account.";
    else {
      await removeMfa("user", name);
      await endAllSessions(name);
      error = "";
    }
  }
  else if (body.action === "delete") {
    // Typed again, so that no account is deleted by a slip.
    error = String(body.confirm ?? "").trim().toLowerCase() !== String(body.username ?? "").trim().toLowerCase()
      ? "Type the username again to delete the account." : await deleteAccount(body.username);
  } else error = "Unknown action.";
  return NextResponse.json({ error, ...(await listing()) }, { status: error ? 400 : 200 });
}
