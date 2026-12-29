// SPDX-License-Identifier: GPL-3.0-or-later
// An account that trades two timeframes: one trade per chart. Of the setups on
// 5m and on 15m of one market the one that executes first is taken, the other
// is left; a position's stop is checked on its own (PaperAccount.onPriceFor);
// and the Live page gets a Strategy chart for each timeframe, the first on top.
// A fresh JSON database file and a scripted price feed, on a clock set back so
// that nothing is ahead of now.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Candle, MarketSource } from "@/lib/market/types";
import { PaperAccount, makePaperSettings } from "@/lib/core";
import { bullish, mirror } from "./fixtures/sbt-charts";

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

const M5 = 300_000, M15 = 900_000;
// The chart of a market on one timeframe, its entry candle (35) opening at 'entry': as it stands at 'at'.
function show(symbol: string, step: number, entry: number, at: number, sell = false) {
  const base = entry - 35 * step;
  const forming = Math.floor((at - base) / step);
  const v = chart(forming - 1, forming, base, step);
  feeds[`${symbol}|${step / 60_000}m`] = sell ? (mirror(v) as Candle[]) : v;
}
// The bot's run on one timeframe at a time of the test.
async function run(interval: string, at: number) {
  Date.now = () => at;
  await bot.tick(true, interval);
}
const account = async () => (await bot.loadAccount(await settings.loadSettings())).account;
const open = async (symbol: string) => (await account()).positions().filter((p) => p.symbol === symbol);
const outcome = async (symbol: string, interval: string) => {
  const s = await settings.loadSettings();
  return Object.values((await bot.marketState({ ...bot.onMarket(s, symbol), interval }))!.outcomes);
};

describe("two timeframes", () => {
  const realNow = Date.now;
  const T = Math.floor(realNow() / M15) * M15 - 30 * M15; // an entry on 5m, and later or earlier one on 15m
  afterEach(() => { Date.now = realNow; });

  it("takes the setup that executes first and leaves the other timeframe's: one trade per chart", async () => {
    // 5m enters at T, 15m a quarter of an hour later.
    show("EURUSD", M5, T, T - 50_000); await run("5m", T - 50_000);
    show("EURUSD", M5, T, T + 20_000); await run("5m", T + 20_000);
    expect((await open("EURUSD")).map((p) => [p.interval, p.isLong])).toEqual([["5m", true]]);
    show("EURUSD", M15, T + M15, T + M15 - 50_000); await run("15m", T + M15 - 50_000);
    show("EURUSD", M15, T + M15, T + M15 + 20_000); await run("15m", T + M15 + 20_000);
    expect((await open("EURUSD")).map((p) => [p.interval, p.isLong])).toEqual([["5m", true]]);
    const [why] = await outcome("EURUSD", "15m");
    expect(why).toMatch(/^Not traded: one trade per chart\. The 5m BUY on EUR\/USD executed first \(.* UTC\) and is still open\.$/);
    const { activity } = await import("@/lib/db");
    expect((await activity()).some((a) => a.text === `SBT Model 1 on EUR/USD 15m: ${why}`)).toBe(true);
    const { alertBox } = await import("@/lib/alerts"); // so the MetaTrader gets one trade only
    expect((await alertBox()).list.filter((a) => a.type === "open" && a.symbol === "EURUSD")).toHaveLength(1);
  });

  it("gives the Live page a chart for each timeframe, the first on top: the trade on its own, the other's says why not", async () => {
    const { buildState } = await import("@/lib/state");
    const state = await buildState({ symbol: "EURUSD" });
    expect(state.frames.map((f) => f.interval)).toEqual(["5m", "15m"]);
    for (const f of state.frames) expect((f.inTrade?.setup ?? f.sbt)?.status).toBe("entered");
    expect(state.frames[1].inTrade).toBeNull();
    expect(state.frames[1].sbt?.outcome).toMatch(/^Not traded: one trade per chart\./);
  });

  it("does not take the one it left when the first closes", async () => {
    const [first] = await open("EURUSD");
    const at = T + M15 + 80_000;
    Date.now = () => at;
    expect(await bot.closeByHand(first.id)).toBe("");
    show("EURUSD", M15, T + M15, at); await run("15m", at + 1_000);
    expect(await open("EURUSD")).toEqual([]);
  });

  it("whichever timeframe is first, and also when the other setup is the other way", async () => {
    // 15m buys at T; 5m sells five minutes later: the trade is not turned round.
    show("GBPUSD", M15, T, T - 50_000); await run("15m", T - 50_000);
    show("GBPUSD", M15, T, T + 20_000); await run("15m", T + 20_000);
    const E = T + M5;
    show("GBPUSD", M5, E, E - 50_000, true); await run("5m", E - 50_000);
    show("GBPUSD", M5, E, E + 20_000, true); await run("5m", E + 20_000);
    expect((await open("GBPUSD")).map((p) => [p.interval, p.isLong])).toEqual([["15m", true]]);
    expect((await outcome("GBPUSD", "5m"))[0]).toMatch(/^Not traded: one trade per chart\. The 15m BUY on GBP\/USD executed first/);
  });

  it("in the same minute the shorter timeframe is first; after that trade the other timeframe trades again", async () => {
    for (const m of [M5, M15]) show("PAXGUSD", m, T, T - 50_000);
    Date.now = () => T - 50_000; await bot.tickScheduled();
    for (const m of [M5, M15]) show("PAXGUSD", m, T, T + 20_000);
    Date.now = () => T + 20_000; await bot.tickScheduled();
    expect((await open("PAXGUSD")).map((p) => p.interval)).toEqual(["5m"]);
    // The 5m trade closes; a 15m setup that executes later is taken.
    Date.now = () => T + 80_000;
    expect(await bot.closeByHand((await open("PAXGUSD"))[0].id)).toBe("");
    const s = await settings.loadSettings();
    const { deleteKey } = await import("@/lib/db");
    await deleteKey(`bot:${bot.marketKey({ ...bot.onMarket(s, "PAXGUSD"), interval: "15m" })}`); // a new chart
    const E = T + 4 * M15;
    show("PAXGUSD", M15, E, E - 50_000); await run("15m", E - 50_000);
    show("PAXGUSD", M15, E, E + 20_000); await run("15m", E + 20_000);
    expect((await open("PAXGUSD")).map((p) => p.interval)).toEqual(["15m"]);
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
