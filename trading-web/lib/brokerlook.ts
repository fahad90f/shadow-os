// SPDX-License-Identifier: GPL-3.0-or-later
// The account's models on the broker's own candles (lib/market/mt5.ts), for the
// chart that shows them. Only to be looked at: the bot reads its own price
// service, and nothing here trades, writes to the log or changes what it knows.
import { onMarket, viewOn } from "./bot";
import { history } from "./history";
import { intervalMs, MarketError } from "./market";
import { mt5Feed, mt5Source, MT5_LABEL } from "./market/mt5";
import { readReplay } from "./replay";
import type { Settings } from "./settings";
import type { BrokerFrame, BrokerLook } from "./view";

async function frame(settings: Settings, interval: string, now: number): Promise<BrokerFrame> {
  const src = mt5Source(true), m: Settings = { ...settings, interval, source: src.name };
  const none = { interval, price: 0, sbt: null, qml: null, signal: null, validation: null };
  try {
    const candles = await history(src, m.symbol, interval, now);
    if (!candles.length) return { ...none, error: "No candles." };
    const price = candles[candles.length - 1].close;
    if (m.strategy === "qml") {
      const closed = candles.filter((c) => c.closed), last = closed[closed.length - 1];
      return { ...none, price, qml: last ? readReplay(m, closed, last.openTime + intervalMs(interval)).points[0]?.qml ?? null : null, error: "" };
    }
    const v = await viewOn(m, candles, now);
    return { interval, price, sbt: v.sbt, qml: null, signal: v.signal, validation: v.validation, error: "" };
  } catch (e) {
    return { ...none, error: e instanceof MarketError ? e.message : `The setups could not be read: ${(e as Error).message}` };
  }
}

// One market, on each of these timeframes.
export async function lookAt(settings: Settings, symbol: string, intervals: string[], now = Date.now()): Promise<BrokerLook> {
  const frames = await Promise.all(intervals.map((interval) => frame(onMarket(settings, symbol), interval, now)));
  const feed = mt5Feed();
  return { label: MT5_LABEL, server: feed?.server ?? "", at: feed?.at ?? 0, silent: feed?.silent ?? true, symbol, frames };
}
