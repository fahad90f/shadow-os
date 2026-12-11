// SPDX-License-Identifier: GPL-3.0-or-later
// Never bought late, also after a change of the rules: the market is read
// again by the new rules, and an entry found in a candle the bot had already
// looked past is an old one (missed), not a trade at the price now. A fresh
// JSON database file and a scripted price feed, on a clock set back so that
// nothing is ahead of now.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Candle, MarketSource } from "@/lib/market/types";
import { bullish } from "./fixtures/sbt-charts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-late-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
delete process.env.OANDA_TOKEN;
delete process.env.MARKET_SOURCE;
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const feeds: Record<string, Candle[]> = {};
const source: MarketSource = {
  name: "kraken",
  label: "Scripted",
  markets: () => ["PAXGUSD", "EURUSD", "GBPUSD"],
  candles: async (symbol, _i, count) => (feeds[symbol] ?? []).slice(-count),
  ticker: async (symbol) => ({ symbol, price: feeds[symbol]?.at(-1)?.close ?? 0, high: 0, low: 0, changePct: 0 }),
};

// The bullish Model 1 chart on one-minute candles: closed up to 'upTo', and
// 'forming' as the candle forming now (its open only).
function chart(upTo: number, forming: number, base: number): Candle[] {
  const v = bullish().map((c, i) => ({ ...c, volume: c.volume ?? 100, openTime: base + i * 60_000 }));
  const f = v[forming];
  return [...v.slice(0, upTo + 1).map((c) => ({ ...c, closed: true })), { ...f, closed: false, high: f.open, low: f.open, close: f.open }];
}

let bot: typeof import("@/lib/bot");
let settings: typeof import("@/lib/settings");

beforeAll(async () => {
  (await import("@/lib/market")).setTestSource(source);
  bot = await import("@/lib/bot");
  settings = await import("@/lib/settings");
  expect(await settings.changeSetting("market", "symbol", "EURUSD")).toBe("");
  await settings.saveSettings({ ...(await settings.loadSettings()), interval: "1m" }); // the engine on one-minute candles (a choice of 5m or 15m only on the site)
  expect(await settings.changeSetting("engine", "autoTrade", true)).toBe("");
  // Model 1 alone, the close rule: the retest (34) closes, the entry is the open of 35.
  for (const m of ["model2", "model3", "model4", "model5", "model7a", "model7b", "model8a", "model8b", "model9", "model10"])
    expect(await settings.changeSetting("sbt", m, false)).toBe("");
  expect(await settings.changeSetting("sbt", "touch_entry", false)).toBe("");
});

describe("a change of the rules", () => {
  it("never buys an old entry that it finds in a candle the bot had looked past", async () => {
    // Model 1 off while the market makes its entry (the open of 35) and the bot looks every
    // minute. Model 1 switched on in candle 36: the market is read again by the new rules,
    // and the entry of 35 is found. Its candle closed before the bot's last look: missed.
    expect(await settings.changeSetting("sbt", "model1", false)).toBe("");
    const realNow = Date.now;
    const base = realNow() - 40 * 60_000;
    const eur = bot.onMarket(await settings.loadSettings(), "EURUSD");
    const positions = async () => (await bot.loadAccount(await settings.loadSettings())).account.positions();
    try {
      Date.now = () => base + 34 * 60_000 + 5_000;
      feeds.EURUSD = chart(33, 34, base); // the first look: history
      await bot.tick(true);
      const state = (await bot.marketState(eur))!;
      state.lastTick = base + 35 * 60_000 + 50_000; // a look in candle 35, the entry's
      await bot.saveMarketState(eur, state);
      feeds.EURUSD = chart(35, 36, base);
      Date.now = () => base + 36 * 60_000 + 10_000; // the next look, in candle 36: Model 1 is off
      await bot.tick(true);
      expect(await positions()).toEqual([]);
      expect(await settings.changeSetting("sbt", "model1", true)).toBe("");
      Date.now = () => base + 36 * 60_000 + 40_000; // 30 seconds later, by the new rules
      await bot.tick(true);
    } finally {
      Date.now = realNow;
    }
    expect(await positions()).toEqual([]);
    const view = await bot.viewOf(eur);
    expect(view?.sbt?.label).toBe("1");
    expect(view?.sbt?.status).toBe("entered"); // the strategy's own entry, on the chart
    expect(view?.sbt?.traded).toBe(false);
    expect(view?.sbt?.outcome).toMatch(/^Missed: /);
  });
});

describe("an open trade made on another strategy timeframe", () => {
  it("is shown with its setup on a browser whose strategy runs on another timeframe", async () => {
    delete feeds.EURUSD;
    const realNow = Date.now;
    const base = realNow() - 40 * 60_000;
    try {
      Date.now = () => base + 34 * 60_000 + 5_000;
      feeds.GBPUSD = chart(33, 34, base); // the first look: history; 34 (the retest) forming
      await bot.tick(true);
      Date.now = () => base + 35 * 60_000 + 5_000;
      feeds.GBPUSD = chart(34, 35, base); // the retest closed, 35 opens: the entry, on 1m
      await bot.tick(true);
    } finally {
      Date.now = realNow;
    }
    const open = (await bot.loadAccount(await settings.loadSettings())).account.positions().filter((p) => p.symbol === "GBPUSD");
    expect(open.length).toBe(1);
    const { buildState, setupOfPosition } = await import("@/lib/state");
    // A browser trading 5m, its chart on GBP/USD: no 5m setup, the 1m trade is shown and drawn.
    const other = await buildState({ symbol: "GBPUSD", strategy: "5m" });
    expect(other.settings.interval).toBe("5m");
    expect(other.inTrade?.positionId).toBe(open[0].id);
    expect(other.inTrade?.interval).toBe("1m");
    expect(other.inTrade?.setup?.label).toBe("1");
    expect(other.inTrade?.setup?.status).toBe("entered");
    expect(other.inTrade?.setup?.entry).toBe(open[0].entry);
    expect(other.inTrade?.setup?.stop).toBe(open[0].stop);
    expect(other.inTrade?.setup?.target).toBe(open[0].takeProfit);
    expect(other.inTrade?.setup?.zone.top).toBeGreaterThan(0);
    // The browser trading 1m: its own view has the entered setup; nothing more to show.
    const same = await buildState({ symbol: "GBPUSD" });
    expect(same.sbt?.status).toBe("entered");
    expect(same.inTrade).toBeNull();
    // Another market's chart: nothing of GBP/USD.
    expect((await buildState({ symbol: "PAXGUSD", strategy: "5m" })).inTrade).toBeNull();
    // Why this setup, from the real setup: every point has its price and time, the entry is made.
    const { explainSetup } = await import("@/lib/explain");
    const why = explainSetup(other.inTrade!.setup!, { sbt: other.settings.sbt, validation: other.validation });
    for (const title of ["Level 1", "Level 2", "Break of structure", "Level 3", "Entry", "Stop loss", "Take profit"])
      expect(why.find((s) => s.title.startsWith(title))).toMatchObject({ state: "done" });
    expect(why.find((s) => s.title.startsWith("Level 1"))?.text).not.toContain("—");
    expect(why.at(-1)).toMatchObject({ title: "Now", text: "In the trade." });
    // A position without a readable setup still shows (its levels from the position).
    expect(setupOfPosition({ ...open[0], setup: "" })).toBeNull();
    expect(setupOfPosition({ ...open[0], setup: "{not json" })).toBeNull();
  });
});
