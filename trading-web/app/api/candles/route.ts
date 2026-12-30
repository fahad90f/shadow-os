// SPDX-License-Identifier: GPL-3.0-or-later
// The chart's candles, straight from the price service; with source=mt5 the
// broker's own (lib/market/mt5.ts).
import { limited, RULES } from "@/lib/limits";
import { NextResponse } from "next/server";
import { INTERVALS, MarketError, sourceFor } from "@/lib/market";
import { mt5Source } from "@/lib/market/mt5";
import { forDevice } from "@/lib/bot";
import { chartOfRequest } from "@/lib/chart";
import { loadSettings } from "@/lib/settings";
import { withUser } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleGET(req: Request) {
  const url = new URL(req.url);
  const settings = forDevice(await loadSettings(), chartOfRequest(req).strategy);
  const symbol = url.searchParams.get("symbol") || settings.symbol;
  const interval = url.searchParams.get("interval") || settings.interval;
  const count = Math.max(1, Math.min(1000, Number(url.searchParams.get("count")) || 500));
  const before = Number(url.searchParams.get("before")) || undefined;
  const src = url.searchParams.get("source") === "mt5" ? mt5Source(true) : sourceFor(settings.source);
  if (!src.markets().includes(symbol) || !(INTERVALS as readonly string[]).includes(interval))
    return NextResponse.json({ error: `${symbol} ${interval} is not offered by ${src.label}.` }, { status: 400 });
  try {
    return NextResponse.json({ symbol, interval, candles: await src.candles(symbol, interval, count, before) });
  } catch (e) {
    return NextResponse.json({ error: e instanceof MarketError ? e.message : `The prices could not be read: ${(e as Error).message}` }, { status: 502 });
  }
}

// As the signed-in account (lib/session.ts).
export const GET = withUser(limited("candles", RULES.candles, handleGET));
