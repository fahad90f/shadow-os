// SPDX-License-Identifier: GPL-3.0-or-later
// The chart's bar replay: the setup the strategy had in play from a past
// moment on, candle by candle (lib/replay.ts). The candles come from /api/candles.
import { NextResponse } from "next/server";
import { forDevice, onMarket } from "@/lib/bot";
import { chartOfRequest } from "@/lib/chart";
import { limited, RULES } from "@/lib/limits";
import { INTERVALS, MarketError, sourceFor } from "@/lib/market";
import { mt5Source } from "@/lib/market/mt5";
import { replayOf } from "@/lib/replay";
import { withUser } from "@/lib/session";
import { loadSettings } from "@/lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleGET(req: Request) {
  const url = new URL(req.url);
  const settings = forDevice(await loadSettings(), chartOfRequest(req).strategy);
  const symbol = url.searchParams.get("symbol") || settings.symbol;
  const interval = url.searchParams.get("interval") || settings.interval;
  const at = Number(url.searchParams.get("at"));
  const src = url.searchParams.get("source") === "mt5" ? mt5Source(true) : sourceFor(settings.source);
  if (!src.markets().includes(symbol) || !(INTERVALS as readonly string[]).includes(interval))
    return NextResponse.json({ error: `${symbol} ${interval} is not offered by ${src.label}.` }, { status: 400 });
  if (!(at > 0) || at > Date.now()) return NextResponse.json({ error: "The replay's moment must be in the past." }, { status: 400 });
  try {
    return NextResponse.json(await replayOf(src, { ...onMarket(settings, symbol), interval, source: src.name }, at));
  } catch (e) {
    return NextResponse.json({ error: e instanceof MarketError ? e.message : `The setups could not be read: ${(e as Error).message}` }, { status: 502 });
  }
}

// As the signed-in account (lib/session.ts).
export const GET = withUser(limited("replay", RULES.replay, handleGET));
