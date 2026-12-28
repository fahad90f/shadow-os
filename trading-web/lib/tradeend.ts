// SPDX-License-Identifier: GPL-3.0-or-later
// How a setup's trade ends on closed candles, as the engine counts it
// (lib/sbt, outcome()): its stop or its target reached, the stop first when
// one candle reached both. For the bar replay, on the server and in the page.
import type { Candle } from "./market/types";

export function endOf(t: { side: "buy" | "sell"; stop: number; target: number }, candles: readonly Candle[], from: number): { result: "target" | "stopped"; end: number } | null {
  let lo = 0, hi = candles.length; // the first candle that opened at 'from' or later
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (candles[mid].openTime < from) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo; i < candles.length; i++) {
    const c = candles[i];
    if (t.side === "buy" ? c.low <= t.stop : c.high >= t.stop) return { result: "stopped", end: c.openTime };
    if (t.side === "buy" ? c.high >= t.target : c.low <= t.target) return { result: "target", end: c.openTime };
  }
  return null;
}
