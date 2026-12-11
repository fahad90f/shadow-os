// SPDX-License-Identifier: GPL-3.0-or-later
// Pending limit orders (lib/pending.ts): the fill on one-minute candles, the
// stop from a rule (the highest high plus a buffer in ATRs), and the bot that
// sets the stop, waits for the price and opens the trade sized by the risk
// per trade. A fresh JSON database file and a scripted price feed.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Candle, MarketSource } from "@/lib/market/types";
import { atrOf, levelsError, limitFill, ruleStop, sideError } from "@/lib/pending";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-pending-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
delete process.env.OANDA_TOKEN;
delete process.env.MARKET_SOURCE;
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const bar = (t: number, open: number, high: number, low: number, close: number, closed = true): Candle =>
  ({ openTime: t, open, high, low, close, volume: 1, closed });

describe("the levels of a limit order", () => {
  it("wants a sell's stop above and target below its entry, a buy's the other way", () => {
    expect(levelsError(false, 2886.88, 2888, 2854.78)).toBe("");
    expect(levelsError(false, 2886.88, 0, 2854.78)).toBe(""); // the stop set later by its rule
    expect(levelsError(false, 2886.88, 2880, 2854.78)).toMatch(/stop must be above/);
    expect(levelsError(false, 2886.88, 2888, 2890)).toMatch(/target must be below/);
    expect(levelsError(true, 100, 99, 105)).toBe("");
    expect(levelsError(true, 100, 101, 105)).toMatch(/stop must be below/);
  });
  it("waits for the price: a sell limit above it, a buy limit below it", () => {
    expect(sideError(false, 2886.88, 2879.62)).toBe("");
    expect(sideError(false, 2870, 2879.62)).toMatch(/waits above the price/);
    expect(sideError(true, 2870, 2879.62)).toBe("");
    expect(sideError(true, 2890, 2879.62)).toMatch(/waits below the price/);
  });
});

describe("the stop from a rule", () => {
  it("keeps the ATR as the engine does", () => {
    const flat = Array.from({ length: 30 }, (_, i) => bar(i * 900_000, 100, 102, 98, 100));
    expect(atrOf(flat)).toBeCloseTo(4, 10);
    expect(atrOf([])).toBe(0);
  });
  it("is the highest high in its span plus the buffer (a sell), the lowest low minus it (a buy)", () => {
    const m = [bar(0, 10, 50, 5, 10), bar(60_000, 10, 20, 8, 10), bar(120_000, 10, 25, 7, 10), bar(180_000, 10, 30, 1, 10)];
    const rule = { since: 60_000, until: 180_000, bufferAtr: 0.25, interval: "15m" };
    expect(ruleStop(false, m, rule, 4)).toEqual({ stop: 26, extreme: 25, extremeAt: 120_000, buffer: 1 });
    expect(ruleStop(true, m, rule, 4)).toEqual({ stop: 6, extreme: 7, extremeAt: 120_000, buffer: 1 });
    expect(ruleStop(false, m, { ...rule, since: 600_000, until: 700_000 }, 4).stop).toBe(0); // no minute in the span
  });
  it("is beyond the entry when the extreme was short of it (the price reaches the entry to fill)", () => {
    const m = [bar(60_000, 10, 20, 8, 10), bar(120_000, 10, 25, 7, 10)];
    const rule = { since: 60_000, until: 180_000, bufferAtr: 0.25, interval: "15m" };
    expect(ruleStop(false, m, rule, 4, 24)).toEqual({ stop: 26, extreme: 25, extremeAt: 120_000, buffer: 1 }); // the high above the entry
    expect(ruleStop(false, m, rule, 4, 30)).toEqual({ stop: 31, extreme: 25, extremeAt: 120_000, buffer: 1, atEntry: true });
    expect(ruleStop(true, m, rule, 4, 5)).toEqual({ stop: 4, extreme: 7, extremeAt: 120_000, buffer: 1, atEntry: true });
  });
});

describe("the fill of a limit order", () => {
  const created = 120_000 + 5_000;
  it("fills a sell at its price when a minute's high reaches it", () => {
    const m = [bar(120_000, 10, 30, 9, 10), bar(180_000, 10, 12, 9, 11), bar(240_000, 11, 15.5, 10, 14)];
    // The minute it was made in counts by its close only (its high of 30 may be from before).
    expect(limitFill(false, 15, m, undefined, created)).toEqual({ time: 240_000, price: 15 });
    expect(limitFill(false, 16, m, undefined, created)).toBeNull();
  });
  it("fills at the open of a minute that opened past it (a gap)", () => {
    const m = [bar(180_000, 17, 18, 16, 17)];
    expect(limitFill(false, 15, m, undefined, created)).toEqual({ time: 180_000, price: 17 });
    expect(limitFill(true, 18, m, undefined, created)).toEqual({ time: 180_000, price: 17 });
  });
  it("counts the minute looked at last only beyond what was seen then", () => {
    const m = [bar(180_000, 10, 14, 9, 12)];
    expect(limitFill(false, 14, m, { time: 180_000, high: 14, low: 9 }, created)).toBeNull();
    expect(limitFill(false, 13.5, m, { time: 180_000, high: 13, low: 9 }, created)).toEqual({ time: 180_000, price: 13.5 });
  });
});

// ---- the bot ------------------------------------------------------------------

const RATE = 1.33; // GBP/USD
const feeds: Record<string, Candle[]> = {};
const source: MarketSource = {
  name: "kraken",
  label: "Scripted",
  markets: () => ["XAUGBP", "GBPUSD"],
  candles: async (symbol, interval, count) => (feeds[`${symbol}:${interval}`] ?? feeds[symbol] ?? []).slice(-count),
  ticker: async (symbol) => ({ symbol, price: feeds[`${symbol}:1m`]?.at(-1)?.close ?? 0, high: 0, low: 0, changePct: 0 }),
};

let bot: typeof import("@/lib/bot");
let settings: typeof import("@/lib/settings");
let db: typeof import("@/lib/db");

beforeAll(async () => {
  (await import("@/lib/market")).setTestSource(source);
  bot = await import("@/lib/bot");
  settings = await import("@/lib/settings");
  db = await import("@/lib/db");
  expect(await settings.changeSetting("market", "add", "XAUGBP")).toBe("");
});

describe("a sell limit on gold in pounds", () => {
  it("sets its stop from the rule, waits for the price, then opens sized by the risk per trade", async () => {
    const realNow = Date.now;
    const base = Math.floor((realNow() - 3 * 3600_000) / 60_000) * 60_000;
    const at = (minute: number, ms = 0) => base + minute * 60_000 + ms;
    // One-minute candles about 2880: a high of 2895 before the rule's span (left out), the recent high 2887 in it.
    const minutes = (upTo: number): Candle[] => Array.from({ length: upTo + 1 }, (_, i) =>
      i === 5 ? bar(at(i), 2880, 2895, 2879, 2880) : i === 30 ? bar(at(i), 2880, 2887, 2879, 2884)
      : i === 61 ? bar(at(i), 2885, 2887.5, 2884.5, 2886.2) : i > 61 ? bar(at(i), 2886.2, 2886.4, 2886, 2886.2, false)
      : bar(at(i), 2880, 2881, 2879, 2880, i < upTo));
    // Fifteen-minute candles with a true range of 4: an ATR of 4, a buffer of 1 at 0.25 ATR.
    feeds["XAUGBP:15m"] = Array.from({ length: 40 }, (_, i) => bar(at(-600 + i * 15), 2880, 2882, 2878, 2880));
    feeds["GBPUSD:1m"] = Array.from({ length: 200 }, (_, i) => bar(at(i - 120), RATE, RATE, RATE, RATE));
    try {
      Date.now = () => at(60, 5_000);
      feeds["XAUGBP:1m"] = minutes(60);
      // A sell limit below the price is refused: it would fill at once.
      expect(await bot.addPending({ symbol: "XAUGBP", long: false, entry: 2870, stop: 2890, takeProfit: 2850 })).toMatch(/waits above the price/);
      expect(await bot.addPending({
        symbol: "XAUGBP", long: false, entry: 2886.88, stop: 0, takeProfit: 2854.78, interval: "15m",
        stopRule: { since: at(10), until: at(60, 5_000), bufferAtr: 0.25, interval: "15m" },
      })).toBe("");
      expect((await bot.pendingOrders()).length).toBe(1);

      // The first look: the stop from the rule (2887 + 1), nothing filled yet.
      Date.now = () => at(60, 10_000);
      await bot.tick(true);
      let orders = await bot.pendingOrders();
      expect(orders.length).toBe(1);
      expect(orders[0].stop).toBeCloseTo(2888, 10);
      const log = (await db.activity(50)).map((r) => r.text);
      expect(log.some((t) => /stop set at 2888, the highest high 2887/.test(t))).toBe(true);

      // A minute reaches 2886.88: the order fills at its price.
      Date.now = () => at(62, 5_000);
      feeds["XAUGBP:1m"] = minutes(62);
      await bot.tick(true);
      orders = await bot.pendingOrders();
      expect(orders.length).toBe(0);
    } finally {
      Date.now = realNow;
    }
    const s = await settings.loadSettings();
    const open = (await bot.loadAccount(s)).account.positions().filter((p) => p.symbol === "XAUGBP");
    expect(open.length).toBe(1);
    const p = open[0];
    expect(p.isLong).toBe(false);
    expect(p.entry).toBeCloseTo(2886.88, 10);
    expect(p.stop).toBeCloseTo(2888, 10);
    expect(p.takeProfit).toBeCloseTo(2854.78, 10);
    expect(p.openedAt).toBe(at(61));
    // The stop loses 100 dollars (1 % of 10,000), held in dollar terms.
    expect(p.quantity * (p.stop - p.entry)).toBeCloseTo(100, 6);
    const story = JSON.parse(p.setup) as { usdRate?: number; limitOrder?: { entry: number } };
    expect(story.usdRate).toBe(RATE);
    expect(story.limitOrder?.entry).toBe(2886.88);
    const log = (await db.activity(50)).map((r) => r.text);
    expect(log.some((t) => /Pending sell limit on XAU\/GBP at 2886\.88 filled: opened short/.test(t))).toBe(true);
  });

  it("is cancelled by you", async () => {
    expect(await bot.addPending({ symbol: "XAUGBP", long: false, entry: 2899, stop: 2905, takeProfit: 2870 })).toBe("");
    const [o] = await bot.pendingOrders();
    expect(await bot.addPending({ symbol: "XAUGBP", long: false, entry: 2898, stop: 2905, takeProfit: 2870 })).toMatch(/already a pending order/);
    expect(await bot.cancelPending(o.id)).toBe("");
    expect(await bot.pendingOrders()).toEqual([]);
    expect(await bot.cancelPending(o.id)).toBe("No such pending order.");
  });
});
