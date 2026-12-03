// SPDX-License-Identifier: GPL-3.0-or-later
// The bot end to end with a scripted price feed (one per market) and a fresh
// JSON database file: every market in the watchlist is scanned, the history is never
// traded, a live entry is placed at once by the rules alone (auto trade) on
// any market of the watchlist, not only the one on the chart; the stop
// closes it, and a trade's story and the CSV report come out of it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Candle, MarketSource } from "@/lib/market/types";
import type { Candle as SbtCandle } from "@/lib/sbt";
import { bar, bullish, handOverBullish } from "./fixtures/sbt-charts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-bot-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
delete process.env.OANDA_TOKEN;
delete process.env.MARKET_SOURCE;

// Each market's candles; a market with none is skipped by the scan.
const feeds: Record<string, Candle[]> = {};
const source: MarketSource = {
  name: "kraken",
  label: "Scripted",
  markets: () => ["XAUUSD", "EURUSD", "PAXGUSD", "GBPUSD", "AUDUSD", "NZDUSD", "USDCHF", "USDCAD", "USDJPY", "XAGUSD"],
  candles: async (symbol, _i, count) => (feeds[symbol] ?? []).slice(-count),
  ticker: async (symbol) => ({ symbol, price: feeds[symbol]?.at(-1)?.close ?? 0, high: 0, low: 0, changePct: 0 }),
};

// The bullish Model 1 chart on one-minute candles: closed up to 'upTo', and
// 'formingIndex' as the candle forming now (its open only).
function chart(upTo: number, formingIndex: number | null, base: number, patch: Record<number, Partial<Candle>> = {}): Candle[] {
  const v = bullish().map((c, i) => ({ ...c, volume: c.volume ?? 100, ...patch[i], openTime: base + i * 60_000 }));
  const out = v.slice(0, upTo + 1).map((c) => ({ ...c, closed: true }));
  if (formingIndex !== null) {
    const f = v[formingIndex];
    out.push({ ...f, closed: false, high: f.open, low: f.open, close: f.open });
  }
  return out;
}

// Any chart on one-minute candles from 'base', the same way.
function feedOf(v: readonly SbtCandle[], upTo: number, formingIndex: number | null, base: number): Candle[] {
  const w = v.map((c, i) => ({ ...c, volume: c.volume ?? 100, openTime: base + i * 60_000 }));
  const out = w.slice(0, upTo + 1).map((c) => ({ ...c, closed: true }));
  if (formingIndex !== null) {
    const f = w[formingIndex];
    out.push({ ...f, closed: false, high: f.open, low: f.open, close: f.open });
  }
  return out;
}

const clear = () => { for (const k of Object.keys(feeds)) delete feeds[k]; };
let audBase = 0; // the AUDUSD chart's times, kept for the later tests

let bot: typeof import("@/lib/bot");
let settings: typeof import("@/lib/settings");
let db: typeof import("@/lib/db");
let report: typeof import("@/lib/report");

const positionsOn = async (symbol: string) =>
  (await bot.loadAccount(await settings.loadSettings())).account.positions().filter((p) => p.symbol === symbol);

beforeAll(async () => {
  const market = await import("@/lib/market");
  market.setTestSource(source);
  bot = await import("@/lib/bot");
  settings = await import("@/lib/settings");
  db = await import("@/lib/db");
  report = await import("@/lib/report");
  expect(await settings.changeSetting("market", "symbol", "XAUUSD")).toBe("");
  expect(await settings.changeSetting("market", "interval", "1m")).toBe("");
  expect(await settings.changeSetting("sbt", "validation", false)).toBe("");
  for (const m of ["model2", "model3", "model4", "model5", "model7a", "model7b", "model8a", "model8b", "model9", "model10"])
    expect(await settings.changeSetting("sbt", m, false)).toBe("");
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("the bot", () => {
  it("scans every market of the watchlist and never trades the history", async () => {
    expect(await settings.changeSetting("engine", "autoTrade", true)).toBe("");
    const s = await settings.loadSettings();
    expect(bot.scanList(s)[0]).toBe("XAUUSD"); // the chart's market first
    expect(bot.scanList(s)).toEqual(expect.arrayContaining(["PAXGUSD", "EURUSD", "GBPUSD", "XAUUSD"]));
    // Every market's chart is old: its setup was entered and reached Level 3 in the history.
    clear();
    for (const sym of bot.scanList(s)) feeds[sym] = chart(36, null, Date.now() - 3_600_000);
    const r = await bot.tick(true);
    expect(r.error).toBe("");
    const { account } = await bot.loadAccount(s);
    expect(account.positions()).toEqual([]);
    expect(account.trades()).toEqual([]);
    const log = (await db.activity()).map((a) => a.text);
    for (const sym of ["XAU/USD", "PAXG/USD", "EUR/USD", "GBP/USD"])
      expect(log.some((t) => t.includes(`price history of ${sym} 1m`))).toBe(true);
    // Each market has its own view, and none shows a trade made in the history.
    for (const sym of bot.scanList(s)) {
      const view = await bot.viewOf(bot.onMarket(s, sym));
      expect(view).not.toBeNull();
      expect(view?.sbt?.status ?? "").not.toBe("entered");
    }
  });

  it("places a live entry at once, by the rules alone", async () => {
    // Another market starts its own history: the chart on AUDUSD.
    expect(await settings.changeSetting("market", "symbol", "AUDUSD")).toBe("");
    clear();
    const base = (audBase = Date.now() - 34 * 60_000);
    // First look: up to the candle before the retest (history).
    feeds.AUDUSD = chart(33, 34, base);
    await bot.tick(true);
    expect(await positionsOn("AUDUSD")).toEqual([]);
    // The retest closes after the bot started watching; the next candle opens: the entry.
    feeds.AUDUSD = chart(34, 35, base);
    await bot.tick(true);
    const positions = await positionsOn("AUDUSD");
    expect(positions.length).toBe(1);
    const p = positions[0];
    expect(p.isLong).toBe(true);
    expect(p.entry).toBeCloseTo(101.3, 6); // the price now (no trading costs by default)
    expect(p.takeProfit).toBeCloseTo(106.5, 6); // Level 3
    expect(p.stop).toBeLessThan(100.0); // beyond the demand (the Level 2 zone)
    expect(p.reasoning.startsWith("[SBT Model 1] ")).toBe(true);
    expect(p.interval).toBe("1m");
    const s = await settings.loadSettings();
    const view = await bot.viewOf(s);
    expect(view?.sbt?.status).toBe("entered");
    expect(view?.signal.traded).toBe(true);
    // Asked again with the same candles: never a second entry.
    await bot.tick(true);
    expect((await positionsOn("AUDUSD")).length).toBe(1);
  });

  it("trades a market of the watchlist whose chart is not open", async () => {
    // The chart shows XAUUSD; the entry comes on GBPUSD.
    expect(await settings.changeSetting("market", "symbol", "XAUUSD")).toBe("");
    clear();
    const base = Date.now() - 34 * 60_000;
    feeds.GBPUSD = chart(33, 34, base);
    await bot.tick(true);
    // The first look at GBPUSD in this test came earlier (the first test): this is its next run,
    // after a gap; start it afresh so that the retest below happens on live prices.
    let s = await settings.loadSettings();
    const gbp = bot.onMarket(s, "GBPUSD");
    const state = (await bot.marketState(gbp))!;
    state.liveSince = Date.now() - 60_000;
    await bot.saveMarketState(gbp, state);
    feeds.GBPUSD = chart(34, 35, base);
    await bot.tick(true);
    s = await settings.loadSettings();
    expect(s.symbol).toBe("XAUUSD"); // the chart never moved
    const positions = await positionsOn("GBPUSD");
    expect(positions.length).toBe(1);
    expect(positions[0].reasoning.startsWith("[SBT Model 1] ")).toBe(true);
    // The watchlist says what the bot found there.
    const { buildState } = await import("@/lib/state");
    const app = await buildState();
    const row = app.watchlist.find((w) => w.symbol === "GBPUSD");
    expect(row?.setup).toEqual({ label: "1", direction: "bullish", status: "entered", shiftedFrom: "" });
    expect(row?.scanned).toBeGreaterThan(0);
  });

  it("closes a trade at its stop and keeps its story", async () => {
    // The AUDUSD trade: the same chart, its entry candle falls through the stop.
    const before = (await positionsOn("AUDUSD"))[0];
    clear();
    feeds.AUDUSD = chart(35, 36, audBase, { 35: { low: 98.0, close: 98.5 } });
    await bot.tick(true);
    expect(await positionsOn("AUDUSD")).toEqual([]);
    const { account } = await bot.loadAccount(await settings.loadSettings());
    const trades = account.trades().filter((t) => t.symbol === "AUDUSD");
    expect(trades.length).toBe(1);
    expect(trades[0].reason).toBe("stop_loss");
    expect(trades[0].pnl).toBeLessThan(0);
    expect(trades[0].id).toBe(before.id);
    const story = report.storyOf(trades[0], "AUD/USD", false);
    expect(story.model).toBe("1");
    expect(story.status).toBe("stop");
    const kinds = story.events.map((e) => e.kind);
    for (const k of ["level1", "level2", "bos", "level3", "retest", "entry", "exit"]) expect(kinds).toContain(k);
    expect(kinds[kinds.length - 1]).toBe("exit");
    const csv = report.reportCsv([story], 0);
    const lines = csv.replace(/^﻿/, "").trim().split("\r\n");
    expect(lines.length).toBe(2);
    expect(lines[1]).toContain(",AUDUSD,AUD/USD,1m,1,buy,stop,");
  });

  it("opens the trade the moment the price touches the zone, before the candle closes", async () => {
    expect((await settings.loadSettings()).sbt.touch_entry).toBe(true); // the default
    expect(await settings.changeSetting("market", "add", "USDCHF")).toBe("");
    clear();
    const base = Date.now() - 34 * 60_000;
    feeds.USDCHF = chart(33, 34, base); // the first look: history; candle 34 has only opened (102.2)
    await bot.tick(true);
    expect(await positionsOn("USDCHF")).toEqual([]);
    // Candle 34, still forming, comes down to the Level 2 zone (its top 101.4): the trade opens now.
    const touching = chart(33, 34, base);
    Object.assign(touching[touching.length - 1], { low: 101.35, close: 101.5 });
    feeds.USDCHF = touching;
    await bot.tick(true);
    const positions = await positionsOn("USDCHF");
    expect(positions.length).toBe(1);
    expect(positions[0].isLong).toBe(true);
    expect(positions[0].entry).toBeCloseTo(101.5, 6); // the price now
    expect(positions[0].reasoning.startsWith("[SBT Model 1] ")).toBe(true);
    expect(positions[0].takeProfit).toBeCloseTo(106.5, 6); // Level 3
    expect(positions[0].stop).toBeLessThan(100.0); // beyond the zone and Level 2
    // The candle then closes: no second trade.
    feeds.USDCHF = chart(34, 35, base);
    await bot.tick(true);
    expect((await positionsOn("USDCHF")).length).toBe(1);
  });

  it("never closes a trade by what its candle did before the entry", async () => {
    // Candle 34 first rises to Level 3 (106.5, the target), then comes down to the zone
    // (101.35): the buy opens on the touch. That candle's high is from before the entry.
    expect(await settings.changeSetting("market", "add", "USDCAD")).toBe("");
    clear();
    const base = Date.now() - 34 * 60_000;
    feeds.USDCAD = chart(33, 34, base); // history; 34 has only opened
    await bot.tick(true);
    const forming = (patch: Partial<Candle>) => {
      const v = chart(33, 34, base);
      Object.assign(v[v.length - 1], patch);
      return v;
    };
    feeds.USDCAD = forming({ high: 106.5, low: 101.35, close: 101.5 });
    await bot.tick(true);
    expect((await positionsOn("USDCAD")).length).toBe(1);
    expect((await positionsOn("USDCAD"))[0].takeProfit).toBeCloseTo(106.5, 6);
    // The next look: the same candle, a little lower. Its high (106.5) was before the entry.
    feeds.USDCAD = forming({ high: 106.5, low: 101.3, close: 101.6 });
    await bot.tick(true);
    expect((await positionsOn("USDCAD")).length).toBe(1); // still open
    // Later the price really reaches Level 3: the target closes it.
    const later = chart(34, 35, base, { 34: { high: 106.5, low: 101.3, close: 101.6 } });
    Object.assign(later[later.length - 1], { high: 106.7, close: 106.6 });
    feeds.USDCAD = later;
    await bot.tick(true);
    expect(await positionsOn("USDCAD")).toEqual([]);
    const { account } = await bot.loadAccount(await settings.loadSettings());
    const trade = account.trades().find((t) => t.symbol === "USDCAD")!;
    expect(trade.reason).toBe("take_profit");
    expect(trade.exit).toBeCloseTo(106.5, 6);
  });

  it("has no trading costs by default, and drops the old crypto costs of saved settings once", async () => {
    const fresh = await settings.loadSettings();
    expect([fresh.paper.fee_pct, fresh.paper.slippage_pct]).toEqual([0, 0]);
    // Settings saved before the change: 0.1 % fee, 0.02 % slippage, no costs version.
    const saved = await db.getJson<Record<string, unknown>>("settings", {});
    await db.setJson("settings", { ...saved, paper: { starting_balance: 10000, fee_pct: 0.1, slippage_pct: 0.02 }, costsVersion: undefined });
    const migrated = await settings.loadSettings();
    expect([migrated.paper.fee_pct, migrated.paper.slippage_pct]).toEqual([0, 0]);
    expect((await db.getJson<{ costsVersion: number }>("settings", { costsVersion: 0 })).costsVersion).toBe(2); // kept
    // A cost the user sets afterwards stays.
    expect(await settings.changeSetting("paper", "fee_pct", 0.05)).toBe("");
    expect((await settings.loadSettings()).paper.fee_pct).toBe(0.05);
    expect(await settings.changeSetting("paper", "fee_pct", 0)).toBe("");
  });

  it("does not trade late after a gap: missed candles are history", async () => {
    expect(await settings.changeSetting("market", "add", "EURUSD").catch(() => "")).toBeDefined();
    clear();
    // The retest (34) and the entry candle (35) both closed while the bot did not run.
    const base = Date.now() - 38 * 60_000;
    feeds.EURUSD = chart(33, 34, base);
    await bot.tick(true);
    // Pretend the bot last ran ten minutes ago.
    const s = await settings.loadSettings();
    const eur = bot.onMarket(s, "EURUSD");
    const state = (await bot.marketState(eur))!;
    state.lastTick = Date.now() - 600_000;
    await bot.saveMarketState(eur, state);
    feeds.EURUSD = chart(35, 36, base);
    await bot.tick(true);
    expect(await positionsOn("EURUSD")).toEqual([]);
    const log = (await db.activity()).map((a) => a.text);
    expect(log.some((t) => t.includes("candles were missed on EUR/USD"))).toBe(true);
  });

  it("hands an invalidated Model 4 structure to Model 1 and trades it", async () => {
    // Model 4 on as well; NZDUSD is in the watchlist, its chart is not open. With the
    // close rule: on the first touch Model 4 would take the trade before it could be invalidated.
    expect(await settings.changeSetting("sbt", "model4", true)).toBe("");
    expect(await settings.changeSetting("sbt", "touch_entry", false)).toBe("");
    expect(await settings.changeSetting("market", "add", "NZDUSD")).toBe("");
    expect(await settings.changeSetting("market", "symbol", "XAUUSD")).toBe("");
    clear();
    // Model 4 holds the structure (Model 1 held back); 33 closes under the
    // MCOB but above the Level 2 zone, 34 retests the Level 2 zone, 35 opens.
    const v = handOverBullish();
    v.push(bar(33, 103.2, 103.4, 101.5, 101.6), bar(34, 101.6, 101.7, 101.2, 101.3), bar(35, 101.3, 103.0, 101.2, 102.9));
    const base = Date.now() - 33 * 60_000;
    feeds.NZDUSD = feedOf(v, 32, 33, base); // the first look: history
    await bot.tick(true);
    expect(await positionsOn("NZDUSD")).toEqual([]);
    feeds.NZDUSD = feedOf(v, 33, 34, base); // Model 4 invalidated on live prices
    await bot.tick(true);
    let log = (await db.activity()).map((a) => a.text);
    expect(log.some((t) => t.startsWith("SBT Model 4, NZD/USD 1m bullish setup invalidated: a candle closed below the MCOB zone. "
                                        + "The structure carries on as SBT Model 1"))).toBe(true);
    expect(log.some((t) => t.startsWith("SBT Model 1, NZD/USD 1m bullish: SBT Model 4 was invalidated, so the structure carries on as SBT Model 1."))).toBe(true);
    const s = await settings.loadSettings();
    const view = await bot.viewOf(bot.onMarket(s, "NZDUSD"));
    expect(view?.sbt?.label).toBe("1");
    expect(view?.sbt?.status).toBe("armed");
    expect(view?.sbt?.shiftedFrom).toBe("4"); // the panel says "taken over from Model 4"
    const { buildState } = await import("@/lib/state");
    expect((await buildState()).watchlist.find((w) => w.symbol === "NZDUSD")?.setup)
      .toEqual({ label: "1", direction: "bullish", status: "armed", shiftedFrom: "4" });
    expect(view?.signal.note).toContain("SBT Model 4 was invalidated: the structure carries on as SBT Model 1.");
    feeds.NZDUSD = feedOf(v, 34, 35, base); // the retest closes; 35 opens: the entry
    await bot.tick(true);
    const positions = await positionsOn("NZDUSD");
    expect(positions.length).toBe(1);
    expect(positions[0].reasoning.startsWith("[SBT Model 1] ")).toBe(true);
    expect(positions[0].entry).toBeCloseTo(101.3, 6);
    expect(positions[0].takeProfit).toBeCloseTo(106.5, 6);
    // Asked again: the hand-over is logged once.
    await bot.tick(true);
    log = (await db.activity()).map((a) => a.text);
    expect(log.filter((t) => t.includes("so the structure carries on as SBT Model 1")).length).toBe(1);
  });

  it("never buys late: an entry whose candle closed before the bot looked again is missed", async () => {
    // Model 1 alone, the close rule: the retest (34) closes, the entry is the open of 35 (101.3).
    expect(await bot.resetAccount()).toBe(""); // the positions of the tests above
    expect(await settings.changeSetting("sbt", "model4", false)).toBe("");
    expect(await settings.changeSetting("sbt", "touch_entry", false)).toBe("");
    expect(await settings.changeSetting("market", "add", "USDJPY")).toBe("");
    clear();
    const base = Date.now() - 34 * 60_000;
    feeds.USDJPY = chart(33, 34, base); // the first look: history
    await bot.tick(true);
    // The bot looks again only when 35 has closed (the page was hidden): the price has run
    // up to 102.6 meanwhile. The strategy's entry was 101.3; a buy now would be another
    // trade at another price, not the strategy's.
    feeds.USDJPY = chart(35, 36, base, { 35: { high: 102.8, close: 102.6 }, 36: { open: 102.6 } });
    await bot.tick(true);
    expect(await positionsOn("USDJPY")).toEqual([]);
    const log = (await db.activity()).map((a) => a.text);
    const missed = log.find((t) => t.startsWith("SBT Model 1 BUY on USD/JPY 1m: missed."));
    expect(missed).toBeDefined();
    expect(missed).toContain("The entry (101.3) came in a candle that closed before the bot looked again");
    expect(missed).toContain("It is not traded late at 102.6");
    const s = await settings.loadSettings();
    const view = await bot.viewOf(bot.onMarket(s, "USDJPY"));
    expect(view?.sbt?.status).toBe("entered"); // the strategy's own entry, shown on the chart
    expect(view?.sbt?.traded).toBe(false);
    expect(view?.sbt?.outcome).toMatch(/^Missed: /);
    expect(view?.signal.placeable).toBe(false);
    // Asked again: still nothing, and logged once.
    await bot.tick(true);
    expect(await positionsOn("USDJPY")).toEqual([]);
    expect((await db.activity()).filter((a) => a.text.startsWith("SBT Model 1 BUY on USD/JPY 1m: missed.")).length).toBe(1);
  });

  it("buys an entry the bot just missed by one look, within the minute", async () => {
    // The touch came after the bot's look in that candle, and the candle closed before the
    // next look a few seconds later: still the strategy's entry, at the price now.
    expect(await settings.changeSetting("sbt", "touch_entry", true)).toBe("");
    expect(await settings.changeSetting("market", "add", "XAGUSD")).toBe("");
    clear();
    const base = Date.now() - 34 * 60_000;
    feeds.XAGUSD = chart(33, 34, base);
    await bot.tick(true);
    // The bot's last look was during candle 34 (on the clock), seconds ago.
    const s = await settings.loadSettings();
    const xag = bot.onMarket(s, "XAGUSD");
    const state = (await bot.marketState(xag))!;
    state.lastTick = base + 34 * 60_000 + 50_000;
    await bot.saveMarketState(xag, state);
    feeds.XAGUSD = chart(34, 35, base, { 34: { low: 101.35, close: 101.6 }, 35: { open: 101.6 } });
    const now = Date.now();
    const realNow = Date.now;
    Date.now = () => Math.max(now, base + 35 * 60_000 + 5_000);
    try {
      await bot.tick(true);
    } finally {
      Date.now = realNow;
    }
    expect((await positionsOn("XAGUSD")).length).toBe(1);
  });

  it("runs each browser's own strategy timeframe, and a scheduler runs them all", async () => {
    clear();
    feeds.GBPUSD = chart(33, 34, Date.now() - 34 * 60_000);
    const site = (await settings.loadSettings()).interval; // 1m
    // A browser that chose 5m: the bot reads the markets on 5m for it, with their own history.
    expect((await bot.tick(false, "5m")).ran).toBe(true);
    expect((await db.activity()).some((a) => a.text.includes("price history of GBP/USD 5m"))).toBe(true);
    expect((await settings.loadSettings()).interval).toBe(site); // the site's default did not change
    // Each timeframe is due on its own: 5m just ran, 15m has not.
    expect((await bot.tick(false, "5m")).ran).toBe(false);
    expect((await bot.tick(false, "15m")).ran).toBe(true);
    const s = await settings.loadSettings();
    expect(await bot.viewOf(bot.onMarket(bot.forDevice(s, "5m"), "GBPUSD"))).not.toBeNull();
    // The browsers seen: a laptop on 5m, a phone on 15m that then chose 4h, one gone for a month.
    await bot.noteDevice("laptop0001", "5m");
    await bot.noteDevice("phone00001", "15m");
    await bot.noteDevice("phone00001", "4h");
    await bot.noteDevice("oldtablet1", "1h", Date.now() - 31 * 86_400_000);
    expect(await bot.strategyIntervals(s)).toEqual(["5m", "4h"]);
    const r = await bot.tickScheduled();
    expect(r.intervals).toEqual(["5m", "4h"]);
    expect(r.ran).toBe(true);
    expect((await db.activity()).some((a) => a.text.includes("price history of GBP/USD 4h"))).toBe(true);
  });
});
