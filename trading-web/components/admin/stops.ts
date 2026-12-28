// SPDX-License-Identifier: GPL-3.0-or-later
// Working out, for the admin dashboard, what a stop set by hand would become at
// the last price known here. The server works it out again at the price of that
// moment (lib/bot.ts changeStop), by the same rule (lib/trail.ts handStop).
import { handStop, startTrail, type StopMode } from "@/lib/trail";
import type { PositionView } from "@/lib/view";

export const MODE_NAME: Record<StopMode, string> = { auto: "Automatic", sl: "First stop", be: "Break-even", trail: "Trailing" };

const isLong = (p: PositionView) => p.side === "buy";
export const riskOf = (p: PositionView) => Math.abs(p.entry - p.firstStop);
// How far a price is the trade's way, in R (null: the trade has no risk to measure by).
export function rOf(p: PositionView, at: number): number | null {
  const risk = riskOf(p);
  return risk > 0 ? (isLong(p) ? at - p.entry : p.entry - at) / risk : null;
}
export const rText = (r: number | null) => (r === null ? "" : `${r > 0.004 ? "+" : r < -0.004 ? "−" : ""}${Math.abs(r).toFixed(2)}R`);

export function preview(p: PositionView, mode: StopMode, r: number): { stop: number; error: string } {
  const trail = startTrail({ entry: p.entry, stop: p.firstStop });
  if (!trail) return { stop: p.stop, error: "This trade has no first stop to go by." };
  const x = handStop({ isLong: isLong(p), entry: p.entry, stop: p.stop, takeProfit: p.takeProfit }, trail, mode, p.price, r);
  return { stop: x.stop, error: x.error };
}

// The same trade on several accounts: market, side, timeframe and model.
export const sameTrade = (p: PositionView) => `${p.symbol}|${p.side}|${p.interval}|${p.model}`;
