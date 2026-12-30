// SPDX-License-Identifier: GPL-3.0-or-later
// The account's setups on the broker's own candles (lib/brokerlook.ts), for one
// market and the timeframes of its charts. The candles come from
// /api/candles?source=mt5.
import { NextResponse } from "next/server";
import { forDevice } from "@/lib/bot";
import { atmify } from "@/lib/brand";
import { lookAt } from "@/lib/brokerlook";
import { chartOfRequest } from "@/lib/chart";
import { limited, RULES } from "@/lib/limits";
import { isTimeframe } from "@/lib/market";
import { mt5Source } from "@/lib/market/mt5";
import { withUser } from "@/lib/session";
import { loadSettings } from "@/lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function handleGET(req: Request) {
  const url = new URL(req.url);
  const settings = forDevice(await loadSettings(), chartOfRequest(req).strategy);
  const symbol = url.searchParams.get("symbol") || settings.symbol;
  const intervals = [...new Set((url.searchParams.get("intervals") || settings.interval).split(","))];
  if (!mt5Source().markets().includes(symbol) || intervals.length > 4 || !intervals.every(isTimeframe))
    return NextResponse.json({ error: "No such market or timeframe." }, { status: 400 });
  return NextResponse.json(atmify(await lookAt(settings, symbol, intervals)));
}

// As the signed-in account (lib/session.ts).
export const GET = withUser(limited("broker", RULES.broker, handleGET));
