// SPDX-License-Identifier: GPL-3.0-or-later
// The same prices for every account.
//
// The bot goes over the accounts one after the other (three at a time), and
// each one read the prices for itself. In a fast market the price moves
// between the first account and the last: on 24 December 2026 seven accounts
// took one XAU/USD sell within seven seconds at 3,619.73 to 3,623.47. With the
// same stop, three of them were 1R in profit at a price where the other four
// were not half way there: those three closed in profit, the four at their
// stop. One signal, one result: so
//   - one run of the scheduler reads each market once, and every account is
//     run on those prices (withSharedPrices(), samePrices()): entries, stops,
//     targets and the trailing stop are weighed on the same candles;
//   - an entry has one price: the first account that takes it sets it, and the
//     others that take the same entry within moments get that price
//     (sameEntry()), also an account that an open page ran a few seconds
//     before the scheduler;
//   - an open trade is weighed against its stop, target and trailing stop by
//     the scheduler's run alone, for every account at the same prices. An open
//     page runs its account every few seconds: were it to weigh the trades too,
//     that account would lock a profit or close at a moment the others never
//     looked at. It does so only where no scheduler runs (sharedLately()).
import { AsyncLocalStorage } from "node:async_hooks";
import type { Candle, MarketSource } from "./market";

interface Read { at: number; asked: number; candles: Candle[] }
interface Slot { read: Read | null; queue: Promise<unknown> }

const run = new AsyncLocalStorage<Map<string, Slot>>();

// Kept for the whole server process (the pages and the scheduler can be separate bundles of it).
const world = globalThis as { apexSharedRun?: number; apexEntries?: Map<string, { price: number; at: number }> };
const SCHEDULER_GONE_MS = 150_000; // no run for this long (it comes every minute): there is none

// Everything 'work' reads with samePrices() is read once for all of it.
export async function withSharedPrices<T>(work: () => Promise<T>): Promise<T> {
  world.apexSharedRun = Date.now();
  try {
    return await run.run(new Map(), work);
  } finally {
    world.apexSharedRun = Date.now();
  }
}

// The same for a change made by hand on several accounts at once (it is not a run of the scheduler).
export function withPricesOnce<T>(work: () => Promise<T>): Promise<T> {
  return run.run(new Map(), work);
}

// Whether a scheduler runs the accounts together (its last run was just now).
export function sharedLately(now = Date.now()): boolean {
  return Math.abs(now - (world.apexSharedRun ?? 0)) < SCHEDULER_GONE_MS;
}

const LEAST = 10; // candles asked for at first: enough for most, so that one request does for all

// The price service, its newest candles shared within a run. Candles asked for
// with 'beforeMs' (older ones) are passed on as they are. Outside a run: the
// service itself.
export interface SharedSource extends MarketSource {
  shared: boolean; // read within a run
  // When the newest candles of a market given in this run were read; 0
  // outside a run (each call reads them then).
  readAt(symbol: string, interval: string): number;
}

export function samePrices(src: MarketSource): SharedSource {
  const slots = run.getStore();
  if (!slots) return { ...src, shared: false, readAt: () => 0 };
  const keyOf = (symbol: string, interval: string) => `${src.name}:${symbol}:${interval}`;
  async function newest(symbol: string, interval: string, count: number): Promise<Candle[]> {
    const key = keyOf(symbol, interval);
    let slot = slots!.get(key);
    if (!slot) slots!.set(key, slot = { read: null, queue: Promise.resolve() });
    const s = slot;
    // One at a time for a market: who comes meanwhile waits for the same answer.
    const mine = s.queue.then(async () => {
      const had = s.read;
      if (!had) {
        const at = Date.now();
        const asked = Math.max(count, LEAST);
        s.read = { at, asked, candles: await src.candles(symbol, interval, asked) };
      } else if (had.asked < count && had.candles.length >= had.asked) {
        // More are wanted than were read: the older ones are added, the newest stay as they were.
        const first = had.candles[0];
        if (src.older && first) {
          const more = await src.candles(symbol, interval, count - had.candles.length, first.openTime);
          s.read = { at: had.at, asked: count, candles: [...more.filter((c) => c.openTime < first.openTime), ...had.candles] };
        } else {
          const at = Date.now();
          s.read = { at, asked: count, candles: await src.candles(symbol, interval, count) };
        }
      }
      return s.read!.candles;
    });
    s.queue = mine.catch(() => undefined); // a failed request is made again by the next one who asks
    return (await mine).slice(-count);
  }
  return {
    ...src,
    shared: true,
    candles: (symbol, interval, count, beforeMs) =>
      beforeMs ? src.candles(symbol, interval, count, beforeMs) : newest(symbol, interval, count),
    readAt: (symbol, interval) => slots.get(keyOf(symbol, interval))?.read?.at ?? 0,
  };
}

// ---- one price for one entry ----------------------------------------------------

const SAME_ENTRY_MS = 60_000; // accounts that take an entry within this long of the first one get its price
const entries: Map<string, { price: number; at: number }> = (world.apexEntries ??= new Map());

// The price of an entry: 'price' (the one now) for the first account that
// takes it, the first one's for the others. 'fits' says whether a price can be
// this account's entry at all (between its own stop and target).
export function sameEntry(entry: string, price: number, fits: (price: number) => boolean, now = Date.now()): number {
  for (const [k, e] of entries) if (Math.abs(now - e.at) > SAME_ENTRY_MS) entries.delete(k);
  const first = entries.get(entry);
  if (first) return fits(first.price) ? first.price : price;
  if (fits(price)) entries.set(entry, { price, at: now });
  return price;
}

export function forgetShared(): void {
  entries.clear();
  delete world.apexSharedRun;
}
