// SPDX-License-Identifier: GPL-3.0-or-later
// The admin dashboard's per-account settings (only with the admin cookie,
// ADMIN_PASSWORD): one account's settings (GET ?user=) and changing any of
// them (POST { group, name, value }). Each change runs AS that account
// (asUser) through changeSetting — the very validation and ranges the
// account's own Settings page uses — so the admin can set anything the user
// could, for any account, and nothing can be set out of range.
import { NextResponse } from "next/server";
import { ADMIN_COOKIE, ADMIN_UNSET, adminPassword, cookieOf, isAdmin } from "@/lib/admin";
import { accountExists, botAccounts } from "@/lib/accounts";
import { asUser, saveNow } from "@/lib/db";
import { availableSources, TIMEFRAMES } from "@/lib/market";
import { changeSetting, loadSettings, NEWS_RANGES, PAPER_RANGES, RISK_RANGES, SBT_RANGES } from "@/lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// The editable ranges and choices, the same for every account; the client
// builds the form from them so it never drifts from the settings model.
function meta() {
  return { risk: RISK_RANGES, paper: PAPER_RANGES, sbt: SBT_RANGES, news: NEWS_RANGES, sources: availableSources(), timeframes: TIMEFRAMES };
}

async function denied(req: Request): Promise<NextResponse | null> {
  if (!adminPassword()) return NextResponse.json({ error: ADMIN_UNSET }, { status: 503 });
  if (!(await isAdmin(cookieOf(req, ADMIN_COOKIE)))) return NextResponse.json({ error: "Sign in with the admin password first." }, { status: 401 });
  return null;
}

// Whose settings: the account named in ?user= (else the first account).
async function whose(req: Request): Promise<string> {
  const asked = (new URL(req.url).searchParams.get("user") ?? "").trim().toLowerCase();
  if (asked && (await accountExists(asked))) return asked;
  return (await botAccounts())[0];
}

export async function GET(req: Request) {
  const no = await denied(req);
  if (no) return no;
  const user = await whose(req);
  const settings = await asUser(user, loadSettings);
  return NextResponse.json({ user, settings, meta: meta() }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const no = await denied(req);
  if (no) return no;
  const body = (await req.json().catch(() => ({}))) as { group?: unknown; name?: unknown; value?: unknown };
  const user = await whose(req);
  return asUser(user, async () => {
    let error: string;
    try {
      error = await changeSetting(String(body.group ?? ""), String(body.name ?? ""), body.value);
    } catch {
      error = "That value is not accepted.";
    }
    if (!error) await saveNow(); // kept at once
    const settings = await loadSettings();
    return NextResponse.json({ error, user, settings, meta: meta() }, { status: error ? 400 : 200 });
  });
}
