// SPDX-License-Identifier: GPL-3.0-or-later
// An account that trades two timeframes: one position per market AND
// timeframe, so the same setup on 5m and on 15m of one market is traded on
// both; each position's stop is checked on its own (PaperAccount.onPriceFor);
// and the Live page gets a Strategy chart for each timeframe, the first on top.
// A fresh JSON database file and a scripted price feed, on a clock set back so
// that nothing is ahead of now.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Candle, MarketSource } from "@/lib/market/types";
import { PaperAccount, makePaperSettings } from "@/lib/core";
import { bullish } from "./fixtures/sbt-charts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-frames-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
delete process.env.OANDA_TOKEN;
delete process.env.MARKET_SOURCE;
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

// A feed per market and timeframe.
const feeds: Record<string, Candle[]> = {};
const source: MarketSource = {
  name: "kraken",
  label: "Scripted",
  markets: () => ["PAXGUSD", "EURUSD", "GBPUSD"],
  candles: async (symbol, interval, count) => (feeds[`${symbol}|${interval}`] ?? []).slice(-count),
  ticker: async (symbol) => ({ symbol, price: feeds[`${symbol}|5m`]?.at(-1)?.close ?? 0, high: 0, low: 0, changePct: 0 }),
};

// The bullish Model 1 chart on candles of 'step' ms: closed up to 'upTo', and
// 'forming' as the candle forming now (its open only).
function chart(upTo: number, forming: number, base: number, step: number): Candle[] {
  const v = bullish().map((c, i) => ({ ...c, volume: c.volume ?? 100, openTime: base + i * step }));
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
  await settings.saveSettings({ ...(await settings.loadSettings()), interval: "5m", timeframes: ["5m", "15m"] });
  expect(await settings.changeSetting("engine", "autoTrade", true)).toBe("");
  // Model 1 alone, the close rule: the retest (34) closes, the entry is the open of 35.
  for (const m of ["model2", "model3", "model4", "model5", "model7a", "model7b", "model8a", "model8b", "model9", "model10"])
    expect(await settings.changeSetting("sbt", m, false)).toBe("");
  expect(await settings.changeSetting("sbt", "touch_entry", false)).toBe("");
  expect(await settings.changeSetting("sbt", "validation", false)).toBe("");
});

describe("two timeframes", () => {
  it("trades the same setup on 5m and on 15m of one market, one position each", async () => {
    const realNow = Date.now;
    const now = realNow();
    const base5 = now - 40 * 300_000;
    const base15 = now - 40 * 900_000;
    try {
      // 5m: the history first, then the look in the entry's candle (35).
      Date.now = () => base5 + 34 * 300_000 + 5_000;
      feeds["EURUSD|5m"] = chart(33, 34, base5, 300_000);
      await bot.tick(true, "5m");
      Date.now = () => base5 + 35 * 300_000 + 20_000;
      feeds["EURUSD|5m"] = chart(34, 35, base5, 300_000);
      await bot.tick(true, "5m");
      // 15m: the same.
      Date.now = () => base15 + 34 * 900_000 + 5_000;
      feeds["EURUSD|15m"] = chart(33, 34, base15, 900_000);
      await bot.tick(true, "15m");
      Date.now = () => base15 + 35 * 900_000 + 20_000;
      feeds["EURUSD|15m"] = chart(34, 35, base15, 900_000);
      await bot.tick(true, "15m");
    } finally {
      Date.now = realNow;
    }
    const positions = (await bot.loadAccount(await settings.loadSettings())).account.positions();
    expect(positions.map((p) => [p.symbol, p.interval, p.isLong])).toEqual([["EURUSD", "5m", true], ["EURUSD", "15m", true]]);
  });

  it("gives the Live page a chart for each timeframe, the first on top, each with its own trade", async () => {
    const { buildState } = await import("@/lib/state");
    const state = await buildState({ symbol: "EURUSD" });
    expect(state.frames.map((f) => f.interval)).toEqual(["5m", "15m"]);
    for (const f of state.frames) {
      const setup = f.inTrade?.setup ?? f.sbt;
      expect(setup?.status).toBe("entered");
    }
  });
});

describe("PaperAccount.onPriceFor", () => {
  it("checks one position: the other on the same market is left alone", () => {
    const a = new PaperAccount(makePaperSettings({ startingBalance: 10_000, feePct: 0, slippagePct: 0, leverage: 100 }));
    const first = a.open("EURUSD", true, 1000, 1.1, 1.09, 1.12, 1_000);
    expect(first.ok).toBe(true);
    expect(a.open("EURUSD", true, 1000, 1.1, 1.095, 1.12, 2_000).ok).toBe(false); // one per market, as the C++
    const second = a.open("EURUSD", true, 1000, 1.1, 1.095, 1.12, 2_000, 0, "", "", false, true);
    expect(second.ok).toBe(true);
    // A minute down to 1.094: below the second's stop (1.095), above the first's (1.09).
    const closed = a.onPriceFor(second.position.id, 1.096, 1.097, 1.094, 3_000);
    expect(closed.map((t) => [t.id, t.reason])).toEqual([[second.position.id, "stop_loss"]]);
    expect(a.positions().map((p) => [p.id, p.lastPrice])).toEqual([[first.position.id, 1.1]]);
    // The first, on its own minute: its stop.
    expect(a.onPriceFor(first.position.id, 1.091, 1.092, 1.089, 4_000).map((t) => t.reason)).toEqual(["stop_loss"]);
  });
});
