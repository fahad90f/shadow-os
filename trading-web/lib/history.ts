// SPDX-License-Identifier: GPL-3.0-or-later
// The price history the strategy reads on a market.
//
// The SBT models trade the external structure, and what counts as external
// depends on where the reading starts: started inside a larger structure, the
// first highs and lows it meets are taken for the structure itself. Measured
// on real candles (EUR/USD and gold, 1m to 15m, 40,000 candles each): reading
// only the newest 1,000 candles, the structure in force differed from a
// reading of the whole history at 12 to 30 % of the moments (720 candles: 17
// to 35 %; 3,000: 1 to 3 %; 5,000: none). Each difference is a setup the
// market made that the bot did not see, or one it saw that was not there.
//
// So the bot reads at least HISTORY_MIN candles where the price service has
// them, and always from the same first candle: its time is kept in the
// database, so every run and every server instance reads the same history
// and finds the same structure. The start moves forward only when more than
// HISTORY_MAX candles have gathered behind it.
//
// Closed candles do not change, so a server instance keeps them in memory and
// asks the price service only for the newest ones; a new instance reads the
// whole history once.
import { getJson, setJson } from "./db";
import { intervalMs, type Candle, type MarketSource } from "./market";

export const HISTORY_MIN = 5000; // candles read at least, when the service has them
export const HISTORY_MAX = 7000; // the start moves forward past this many
const TAIL_MAX = 500; // more candles than this since the last look: the history is read again

// Where the reading of a market starts: the candle's time and its open (a
// history that has another candle there is not the one this was set on).
interface Start { time: number; open: number }

// The closed candles of each market a server instance has read, oldest first,
// and when it last asked the price service for them.
const kept = new Map<string, { candles: Candle[]; readAt: number }>();
const KEEP_MARKETS = 80;

export function forgetHistory(): void {
  kept.clear();
}

const same = (a: Candle, b: Candle) =>
  a.openTime === b.openTime && a.open === b.open && a.high === b.high && a.low === b.low && a.close === b.close;

// The candles kept with the newest ones read just now; null when they do not
// continue what is kept (a hole, or a closed candle that is not as it was).
export function joinCandles(old: Candle[], fresh: Candle[]): Candle[] | null {
  if (!old.length || !fresh.length) return null;
  const last = old[old.length - 1].openTime;
  if (fresh[0].openTime > last) return null; // nothing in common: candles may be missing in between
  let at = old.length - 1;
  while (at >= 0 && old[at].openTime > fresh[0].openTime) at--;
  if (at < 0 || old[at].openTime !== fresh[0].openTime) return null;
  // What both have must be the same candles.
  for (let i = 0; at + i < old.length; i++) {
    if (i >= fresh.length || !same(old[at + i], fresh[i])) return null;
  }
  return [...old.slice(0, at), ...fresh];
}

// Every candle the service gives from 'from' on (0: its newest page), newest
// last: one request, and older ones where the service has them.
async function readDeep(src: MarketSource, symbol: string, interval: string, from: number): Promise<Candle[]> {
  const page = Math.max(1, Math.min(src.page ?? HISTORY_MAX, HISTORY_MAX));
  const most = HISTORY_MAX + 50; // a start further back than this has moved (see history())
  let all = await src.candles(symbol, interval, page);
  while (src.older && all.length && from > 0 && all[0].openTime > from && all.length < most) {
    const more = await src.candles(symbol, interval, Math.min(page, most - all.length), all[0].openTime);
    const older = more.filter((c) => c.openTime < all[0].openTime);
    if (!older.length) break;
    all = [...older, ...all];
  }
  return all;
}

// The candles of a market the strategy reads now: from the start kept for it
// (see above), the newest last; the last one may still be forming.
export async function history(src: MarketSource, symbol: string, interval: string, now = Date.now()): Promise<Candle[]> {
  const key = `${src.name}:${symbol}:${interval}`;
  const step = intervalMs(interval);
  const startKey = `bot:start:${key}`;
  const start = await getJson<Start | null>(startKey, null);

  // The newest candles joined to what this instance has, else all of it.
  let all: Candle[] | null = null;
  const had = kept.get(key);
  const old = had?.candles ?? [];
  if (had && old.length && now >= had.readAt && (!start || old[0].openTime <= start.time || !src.older)) {
    // The candles that can have come since the last look (a closed market
    // adds none), and two it already has.
    const missing = Math.ceil((now - had.readAt) / step) + 3;
    if (missing <= Math.min(TAIL_MAX, src.page ?? TAIL_MAX)) all = joinCandles(old, await src.candles(symbol, interval, missing));
  }
  all ??= await readDeep(src, symbol, interval, start?.time ?? 0);
  if (!all.length) return all;

  // The start: kept while its candle is still there and at most HISTORY_MAX
  // candles follow it; else HISTORY_MIN candles back (or all there is).
  let first = start ? all.findIndex((c) => c.openTime >= start.time) : -1;
  if (first < 0 || !start || all[first].openTime !== start.time || all[first].open !== start.open || all.length - first > HISTORY_MAX) {
    first = Math.max(0, all.length - HISTORY_MIN);
    await setJson(startKey, { time: all[first].openTime, open: all[first].open } satisfies Start);
  }
  const candles = first > 0 ? all.slice(first) : all;
  kept.delete(key);
  kept.set(key, { candles: candles.filter((c) => c.closed), readAt: now });
  if (kept.size > KEEP_MARKETS) kept.delete(kept.keys().next().value as string);
  return candles;
}
