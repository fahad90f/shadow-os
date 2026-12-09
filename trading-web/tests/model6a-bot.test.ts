// SPDX-License-Identifier: GPL-3.0-or-later
// SBT Model 6A on the website: on by default (the engine's own default is off,
// for the parity with the C++ engine), traded by the bot on live prices with
// every other model on and the order of the models, and explained under the
// chart. A fresh JSON database file and a scripted price feed, on a clock set
// back so that nothing is ahead of now.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Candle, MarketSource } from "@/lib/market/types";
import { bar, bullish, trended } from "./fixtures/sbt-charts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-6a-"));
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

// The uptrend (HH and HL: the confirmed HL 100.0 at 40), the drop, the first
// candle of the shift (54), the second (55), the entry candle (56).
const SHIFT = [...trended(bullish()), bar(52, 106.2, 106.3, 103.0, 103.2), bar(53, 103.2, 103.4, 100.4, 100.6),
  bar(54, 100.6, 100.8, 99.2, 99.4), bar(55, 99.4, 99.6, 98.6, 98.8), bar(56, 98.8, 99.0, 97.0, 97.2)];
function chart(upTo: number, forming: number, base: number): Candle[] {
  const v = SHIFT.map((c, i) => ({ ...c, volume: c.volume ?? 100, openTime: base + i * 60_000 }));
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
  expect(await settings.changeSetting("market", "interval", "1m")).toBe("");
  expect(await settings.changeSetting("engine", "autoTrade", true)).toBe("");
});

describe("SBT Model 6A on the website", () => {
  it("is on by default, and a setting can switch it off", async () => {
    const s = settings.defaults();
    expect(s.sbt.model6a).toBe(true);
    expect(bot.sbtRules(s).model6a).toBe(true);
    expect(settings.normalize({ sbt: { model6a: false } as never }).sbt.model6a).toBe(false);
  });

  it("sells at the open after the second candle of the shift closed, with every model on", async () => {
    const realNow = Date.now;
    const base = realNow() - 70 * 60_000;
    try {
      Date.now = () => base + 55 * 60_000 + 5_000;
      feeds.EURUSD = chart(54, 55, base); // the first look: history, up to the first candle; 55 forming
      await bot.tick(true);
      Date.now = () => base + 56 * 60_000 + 5_000;
      feeds.EURUSD = chart(55, 56, base); // the second candle closed: the SELL at the open of 56
      await bot.tick(true);
    } finally {
      Date.now = realNow;
    }
    const s = await settings.loadSettings();
    const open = (await bot.loadAccount(s)).account.positions().filter((p) => p.symbol === "EURUSD");
    expect(open.length).toBe(1);
    const p = open[0];
    expect(p.isLong).toBe(false);
    expect(p.reasoning.startsWith("[SBT Model 6A]")).toBe(true);
    expect(p.entry).toBe(98.8);
    expect(p.stop).toBeGreaterThan(98.8);
    expect(p.takeProfit).toBeCloseTo(98.8 - (p.stop - 98.8), 9); // 1R
    const log = (await (await import("@/lib/db")).activity()).map((a) => a.text);
    expect(log.some((t) => t.startsWith("SBT Model 6A, EUR/USD 1m bearish: a proper market structure shift"))).toBe(true);

    // The chart and the panel: the setup in the trade, explained as a shift.
    const { buildState } = await import("@/lib/state");
    const state = await buildState({ symbol: "EURUSD" });
    expect(state.sbt?.label).toBe("6A");
    expect(state.sbt?.zoneName).toBe("MSS");
    expect(state.sbt?.status).toBe("entered");
    expect(state.sbt?.demand?.time).toBe(base + 54 * 60_000); // the first candle
    const { explainSetup } = await import("@/lib/explain");
    const why = explainSetup(state.sbt!, { sbt: state.settings.sbt, validation: state.validation });
    const titles = why.map((x) => x.title);
    expect(titles).toEqual(["The trend (HH and HL)", "The confirmed HL (mark HL, the MSS line)", "The HH (mark HH)", "Shared structure validation",
      "First candle (mark MSS 1)", "Second candle (mark MSS 2)", "Entry", "Stop loss", "Take profit", "Now"]);
    expect(why.find((x) => x.title.startsWith("Second candle"))!.text).toContain("with its whole body below the HL: a proper market structure shift");
    expect(why.find((x) => x.title === "Take profit")!.text).toContain("1R, the same distance from the entry as the stop (1:1). Reward to risk 1.00.");
    expect(why.at(-1)).toMatchObject({ title: "Now", text: "In the trade. Placed on the paper account.", state: "done" });
  });
});
