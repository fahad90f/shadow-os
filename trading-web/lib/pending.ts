// SPDX-License-Identifier: GPL-3.0-or-later
// Pending (limit) orders you place by hand: a sell limit above the price, a
// buy limit below it. They are kept with the account (kv "orders:pending").
// On every run the bot looks at each one on one-minute candles and opens it
// on the paper account once the price reaches its entry. It is sized like
// every trade, by the risk per trade: its stop loses that share of the
// account. It fills at its price, or better when a minute opened past it.
//
// The stop is either given or worked out by the bot from its own prices:
// beyond the extreme the price made between two times (for a sell, the
// highest high; for a buy, the lowest low), plus a buffer in ATRs, as the SBT
// stops are.
import type { Candle } from "./market";

export const PENDING_KEY = "orders:pending";

// The stop beyond the extreme of the one-minute candles that began from
// 'since' up to 'until', plus 'bufferAtr' times the ATR of the 'interval'
// candles.
export interface StopRule {
  since: number;
  until: number;
  bufferAtr: number;
  interval: string;
}

// The minute last looked at, as it was then (as with positions).
export interface OrderSeen { time: number; high: number; low: number }

export interface PendingOrder {
  id: number;
  symbol: string;
  long: boolean;
  entry: number;
  stop: number; // 0 until the stop rule has set it
  stopRule?: StopRule;
  takeProfit: number;
  interval: string; // the timeframe the trade is listed under
  createdAt: number;
  expiresAt: number; // 0: good until cancelled
  note: string;
  seen?: OrderSeen;
}

const usable = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x > 0;

// Why the levels cannot make a limit order ("" when they can). A sell: the
// stop above the entry and the target below it. A buy: the other way round.
export function levelsError(long: boolean, entry: number, stop: number, takeProfit: number): string {
  if (!usable(entry) || !usable(takeProfit)) return "The entry and the target must be prices above zero.";
  if (stop !== 0 && !usable(stop)) return "The stop must be a price above zero.";
  if (long) {
    if (!(takeProfit > entry)) return "A buy's target must be above its entry.";
    if (stop > 0 && !(stop < entry)) return "A buy's stop must be below its entry.";
  } else {
    if (!(takeProfit < entry)) return "A sell's target must be below its entry.";
    if (stop > 0 && !(stop > entry)) return "A sell's stop must be above its entry.";
  }
  return "";
}

// A limit order waits for the price to come to it: a sell limit above the
// price now, a buy limit below it. ("" when it does.)
export function sideError(long: boolean, entry: number, price: number): string {
  if (!usable(price)) return "";
  if (long && !(entry < price)) return `A buy limit waits below the price (now ${+price.toPrecision(8)}); at or above it, buy now instead.`;
  if (!long && !(entry > price)) return `A sell limit waits above the price (now ${+price.toPrecision(8)}); at or below it, sell now instead.`;
  return "";
}

// The ATR as the SBT engine keeps it: the plain average of the true ranges
// over the first 14 candles, then Wilder's smoothing.
export function atrOf(candles: readonly Candle[], period = 14): number {
  let atr = 0;
  let count = 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    let tr = c.high - c.low;
    if (i > 0) {
      const prev = candles[i - 1];
      tr = Math.max(tr, Math.abs(c.high - prev.close), Math.abs(c.low - prev.close));
    }
    ++count;
    atr = count <= period ? atr + (tr - atr) / count : (atr * (period - 1) + tr) / period;
  }
  return atr;
}

// The stop from a rule: the extreme of the minutes that began in
// [since, until), plus the buffer. 0 when no candle is in that span. With
// 'entry': the price has reached the entry by the time the order fills, so a
// sell's high is at least its entry (a buy's low at most): the stop is then
// beyond the entry when the extreme was short of it ('atEntry').
export function ruleStop(long: boolean, minutes: readonly Candle[], rule: StopRule, atr: number, entry = 0):
  { stop: number; extreme: number; extremeAt: number; buffer: number; atEntry?: boolean } {
  let extreme = 0;
  let extremeAt = 0;
  for (const c of minutes) {
    if (c.openTime < rule.since || c.openTime >= rule.until) continue;
    if (long ? extreme === 0 || c.low < extreme : c.high > extreme) {
      extreme = long ? c.low : c.high;
      extremeAt = c.openTime;
    }
  }
  if (!(extreme > 0)) return { stop: 0, extreme: 0, extremeAt: 0, buffer: 0 };
  const buffer = Math.max(0, rule.bufferAtr) * (atr > 0 ? atr : 0);
  const atEntry = entry > 0 && (long ? extreme > entry : extreme < entry);
  const from = atEntry ? entry : extreme;
  return { stop: long ? from - buffer : from + buffer, extreme, extremeAt, buffer, ...(atEntry ? { atEntry } : {}) };
}

// The first minute that reached the entry, and the price it fills at. The
// minute looked at last counts only beyond the high and low seen then, and
// the minute the order was made in only by its close (its range may be from
// before the order). A limit fills at its price, or at the open of a minute
// that opened past it (a sell above, a buy below), or at the close of a minute
// counted by its close alone.
export function limitFill(long: boolean, entry: number, minutes: readonly Candle[], seen: OrderSeen | undefined, createdAt: number):
  { time: number; price: number } | null {
  for (const c of minutes) {
    if (seen && c.openTime < seen.time) continue;
    let high: number, low: number, open = NaN;
    if (seen && c.openTime === seen.time) {
      high = c.high > seen.high ? c.high : c.close;
      low = c.low < seen.low ? c.low : c.close;
    } else if (c.openTime <= createdAt) {
      high = low = c.close;
    } else {
      high = c.high;
      low = c.low;
      open = c.open;
    }
    const reached = long ? low <= entry : high >= entry;
    if (!reached) continue;
    const time = Math.max(c.openTime, createdAt);
    if (Number.isFinite(open)) return { time, price: long ? Math.min(open, entry) : Math.max(open, entry) };
    return { time, price: long ? Math.min(c.close, entry) : Math.max(c.close, entry) };
  }
  return null;
}

// What the browser lists.
export interface PendingOrderView {
  id: number;
  symbol: string;
  name: string;
  side: "buy" | "sell";
  entry: number;
  stop: number; // 0: the bot sets it at its next look (see stopNote)
  stopNote: string;
  takeProfit: number;
  interval: string;
  createdAt: number;
  expiresAt: number;
  note: string;
}

export function stopRuleText(long: boolean, rule: StopRule): string {
  const t = (ms: number) => new Date(ms).toISOString().slice(11, 16);
  return `${rule.bufferAtr} ATR (${rule.interval}) ${long ? "below the lowest low" : "above the highest high"} from ${t(rule.since)} to ${t(rule.until)} UTC`;
}
