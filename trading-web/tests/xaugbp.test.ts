// SPDX-License-Identifier: GPL-3.0-or-later
// Gold in pounds (XAU/GBP) on a paper account in dollars: the bot reads the
// GBP/USD price with the market's candles, opens the trade held as its ounces
// times that rate, so its value, risk and profit come out in dollars, and shows
// the real ounces. Every trade is sized by the risk per trade (1 %: 100 dollars). A fresh JSON database file and a scripted price feed, on a
// clock set back so that nothing is ahead of now.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Candle, MarketSource } from "@/lib/market/types";
import { bullish } from "./fixtures/sbt-charts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-xaugbp-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
delete process.env.OANDA_TOKEN;
delete process.env.MARKET_SOURCE;
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const RATE = 1.25; // GBP/USD
const feeds: Record<string, Candle[]> = {};
const source: MarketSource = {
  name: "kraken",
  label: "Scripted",
  markets: () => ["XAUGBP", "PAXGUSD", "EURUSD", "GBPUSD"],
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
// GBP/USD flat at RATE over the same minutes.
const pound = (upTo: number, base: number): Candle[] =>
  Array.from({ length: upTo + 1 }, (_, i) => ({ openTime: base + i * 60_000, open: RATE, high: RATE, low: RATE, close: RATE, volume: 1, closed: i < upTo }));

let bot: typeof import("@/lib/bot");
let settings: typeof import("@/lib/settings");

beforeAll(async () => {
  (await import("@/lib/market")).setTestSource(source);
  bot = await import("@/lib/bot");
  settings = await import("@/lib/settings");
  expect(await settings.changeSetting("market", "add", "XAUGBP")).toBe("");
  await settings.saveSettings({ ...(await settings.loadSettings()), interval: "1m" }); // the engine on one-minute candles (a choice of 5m or 15m only on the site)
  expect(await settings.changeSetting("engine", "autoTrade", true)).toBe("");
  for (const m of ["model2", "model3", "model4", "model5", "model7a", "model7b", "model8a", "model8b", "model9", "model10"])
    expect(await settings.changeSetting("sbt", m, false)).toBe("");
});

describe("gold in pounds on a dollar account", () => {
  it("opens the trade held in dollars at the GBP/USD rate and shows the real ounces", async () => {
    const realNow = Date.now;
    const base = realNow() - 40 * 60_000;
    try {
      Date.now = () => base + 34 * 60_000 + 5_000;
      feeds.XAUGBP = chart(33, 34, base); // the first look: history; 34 (the test candle) forming
      feeds.GBPUSD = pound(34, base);
      await bot.tick(true);
      Date.now = () => base + 35 * 60_000 + 5_000;
      feeds.XAUGBP = chart(34, 35, base); // the test candle closed in the zone: the entry, the open of 35
      feeds.GBPUSD = pound(35, base);
      await bot.tick(true);
    } finally {
      Date.now = realNow;
    }
    const s = await settings.loadSettings();
    const open = (await bot.loadAccount(s)).account.positions().filter((p) => p.symbol === "XAUGBP");
    expect(open.length).toBe(1);
    const p = open[0];
    expect(p.isLong).toBe(true);
    // Sized by the risk per trade: the stop loses 100 dollars (1 % of 10,000), held in dollar terms.
    expect(p.quantity * (p.entry - p.stop)).toBeCloseTo(100, 6);
    const oz = p.quantity / RATE; // the real ounces
    const story = JSON.parse(p.setup) as { usdRate?: number; quoteCurrency?: string };
    expect(story.usdRate).toBe(RATE);
    expect(story.quoteCurrency).toBe("GBP");

    const { buildState, usdRateOfStory, tradeViewOf } = await import("@/lib/state");
    const state = await buildState({ symbol: "XAUGBP" });
    const shown = state.positions.find((x) => x.id === p.id)!;
    expect(shown.quantity).toBeCloseTo(oz, 9); // the real ounces
    expect(oz * (p.entry - p.stop) * RATE).toBeCloseTo(100, 6); // their pounds at the stop, in dollars: 100
    expect(shown.pnl).toBeCloseTo((shown.price - p.entry) * oz * RATE, 6); // pounds turned into dollars
    expect(shown.value).toBeCloseTo(p.entry * oz * RATE, 6);
    const log = (await (await import("@/lib/db")).activity()).map((a) => a.text);
    const { lotText } = await import("@/lib/lots");
    expect(log.some((t) => t.startsWith(`Opened long XAU/GBP: ${lotText("XAUGBP", oz / 100)}, 100.00 at risk at the stop (1 % of the account), at `))).toBe(true);
    // The alert for the MT5 bridge: the real ounces, in lots of 100 oz, with the stop and target.
    const { alertBox } = await import("@/lib/alerts");
    const alert = (await alertBox()).list.find((a) => a.type === "open" && a.ref === p.id)!;
    expect(alert).toMatchObject({ symbol: "XAUGBP", side: "buy", entry: p.entry, sl: p.stop, tp: p.takeProfit, riskPct: 1, trailR: 1 });
    expect(alert.units).toBeCloseTo(oz, 9);
    expect(alert.lots).toBeCloseTo(oz / 100, 9);
    expect(alert.riskUsd).toBeCloseTo(100, 6);
    // The closed trade and the report show the ounces too.
    expect(usdRateOfStory(p.setup)).toBe(RATE);
    expect(usdRateOfStory("")).toBe(1);
    expect(usdRateOfStory("{oops")).toBe(1);
    expect(tradeViewOf({ ...p, exit: p.entry, closedAt: 1, fees: 0, pnl: 0, pnlPct: 0, reason: "manual" } as never).quantity).toBeCloseTo(oz, 9);
    const { storyOf } = await import("@/lib/report");
    expect(storyOf(p as never, "XAU/GBP", true).quantity).toBeCloseTo(oz, 9);
  });

  it("makes no trade when the GBP/USD price cannot be read, and says why", async () => {
    const s = await settings.loadSettings();
    feeds.GBPUSD = [];
    expect(await bot.usdRateOf(s, "XAUGBP")).toBe(0);
    expect(await bot.usdRateOf(s, "EURUSD")).toBe(1); // priced in dollars
    expect(bot.rateMissing("XAUGBP")).toBe("the GBP/USD price, which turns XAU/GBP's GBP into the account's dollars, could not be read");
    feeds.GBPUSD = pound(3, Date.now() - 4 * 60_000);
    expect(await bot.usdRateOf(s, "XAUGBP")).toBe(RATE);
  });
});
