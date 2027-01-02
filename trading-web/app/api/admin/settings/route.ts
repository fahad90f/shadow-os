// SPDX-License-Identifier: GPL-3.0-or-later
// The admin dashboard's per-account settings (only with the admin cookie,
// ADMIN_PASSWORD): one account's settings (GET ?user=) and changing any of
// them (POST { group, name, value }). Each change runs AS that account
// (asUser) through changeSetting — the very validation and ranges the
// account's own Settings page uses — so the admin can set anything the user
// could, for any account, and nothing can be set out of range. A manager
// (lib/managers.ts) sees and changes only what is ticked: the risk, the pairs,
// auto-trade.
import { NextResponse } from "next/server";
import { denied, forbidden, staffOf, whose } from "@/lib/adminapi";
import { asUser, saveNow } from "@/lib/db";
import { noteManager } from "@/lib/managers";
import { availableSources, displayName, sourceFor, TIMEFRAMES } from "@/lib/market";
import { may, type Power, type Staff } from "@/lib/powers";
import { changeSetting, loadSettings, NEWS_RANGES, PAPER_RANGES, RISK_RANGES, SBT_RANGES, type Settings } from "@/lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// The editable ranges and choices, the same for every account; the client
// builds the form from them so it never drifts from the settings model.
function meta() {
  return { risk: RISK_RANGES, paper: PAPER_RANGES, sbt: SBT_RANGES, news: NEWS_RANGES, sources: availableSources(), timeframes: TIMEFRAMES };
}

const SETS: Power[] = ["risk", "pairs", "switch"];
// What a manager needs for a change; every other one is the admin's.
function powerFor(group: string, name: string): Power | null {
  if (group === "risk") return "risk";
  if (group === "market" && (name === "add" || name === "remove")) return "pairs";
  if (group === "engine" && name === "autoTrade") return "switch";
  return null;
}

// The settings as this person may see them, with the pairs the account's price service has.
function shown(who: Staff, user: string, s: Settings) {
  const pairs = sourceFor(s.source).markets().map((symbol) => ({ symbol, name: displayName(symbol) }));
  if (who.admin) return { user, settings: s, pairs, meta: meta() };
  return {
    user, pairs: may(who, "pairs") ? pairs : [], meta: { risk: RISK_RANGES },
    settings: { ...(may(who, "risk") ? { risk: s.risk } : {}), ...(may(who, "pairs") ? { source: s.source, watchlist: s.watchlist } : {}), ...(may(who, "switch") ? { autoTrade: s.autoTrade } : {}) },
  };
}

export async function GET(req: Request) {
  const who = await staffOf(req, ...SETS);
  if (who instanceof NextResponse) return who;
  const user = await whose(req);
  return NextResponse.json(shown(who, user, await asUser(user, loadSettings)), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const who = await staffOf(req, ...SETS);
  if (who instanceof NextResponse) return who;
  const body = (await req.json().catch(() => ({}))) as { group?: unknown; name?: unknown; value?: unknown };
  const group = String(body.group ?? ""), name = String(body.name ?? "");
  if (!who.admin) {
    const needs = powerFor(group, name);
    const no = needs ? forbidden(who, needs) : await denied(req);
    if (no) return no;
  }
  const user = await whose(req);
  return asUser(user, async () => {
    let error: string;
    try {
      error = await changeSetting(group, name, body.value);
    } catch {
      error = "That value is not accepted.";
    }
    if (!error) {
      if (who.name !== "admin") await noteManager(who.name, `${group === "market" ? (name === "add" ? "added" : "removed") : `set ${name} to`} ${String(body.value).slice(0, 40)} on ${user}`);
      await saveNow(); // kept at once
    }
    return NextResponse.json({ error, ...shown(who, user, await loadSettings()) }, { status: error ? 400 : 200 });
  });
}
