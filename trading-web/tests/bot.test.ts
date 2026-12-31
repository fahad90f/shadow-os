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
import { bar, bullish, handOverBullish, longRun } from "./fixtures/sbt-charts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-bot-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
delete process.env.OANDA_TOKEN;
delete process.env.MARKET_SOURCE;

// Each market's candles; a market with none is skipped by the scan.
const feeds: Record<string, Candle[]> = {};
const source: MarketSource = {
  name: "kraken",
  label: "Scripted",
  markets: () => ["XAUUSD", "EURUSD", "PAXGUSD", "GBPUSD", "AUDUSD", "NZDUSD", "USDCHF", "USDCAD", "USDJPY", "XAGUSD",
                  "XAUTUSD", "NAS100", "US30", "USOIL"],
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

// Any chart on one-minute candles (or 'step' apart) from 'base', the same way.
function feedOf(v: readonly SbtCandle[], upTo: number, formingIndex: number | null, base: number, step = 60_000): Candle[] {
  const w = v.map((c, i) => ({ ...c, volume: c.volume ?? 100, openTime: base + i * step }));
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
let history: typeof import("@/lib/history");
let settings: typeof import("@/lib/settings");
let db: typeof import("@/lib/db");
let report: typeof import("@/lib/report");

const positionsOn = async (symbol: string) =>
  (await bot.loadAccount(await settings.loadSettings())).account.positions().filter((p) => p.symbol === symbol);

beforeAll(async () => {
  const market = await import("@/lib/market");
  market.setTestSource(source);
  bot = await import("@/lib/bot");
  history = await import("@/lib/history");
  settings = await import("@/lib/settings");
  db = await import("@/lib/db");
  report = await import("@/lib/report");
  expect(await settings.changeSetting("market", "symbol", "XAUUSD")).toBe("");
  await settings.saveSettings({ ...(await settings.loadSettings()), interval: "1m" }); // the engine on one-minute candles (a choice of 5m or 15m only on the site)
  expect(await settings.changeSetting("sbt", "validation", false)).toBe("");
  expect(await settings.changeSetting("sbt", "zone", "wick")).toBe(""); // the prices below are for the whole candle (tests/level2-zone.test.ts: its body)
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

  it("runs one market of the watchlist on its own (a timer in pieces), and plans the pieces", async () => {
    const s = await settings.loadSettings();
    const when = async (sym: string) => (await bot.viewOf(bot.onMarket(s, sym)))?.time ?? 0;
    const before: Record<string, number> = {};
    for (const sym of bot.scanList(s)) before[sym] = await when(sym);
    await new Promise((r) => setTimeout(r, 5));
    const r = await bot.tick(true, undefined, "EURUSD");
    expect(r.ran).toBe(true);
    for (const sym of bot.scanList(s)) {
      if (sym === "EURUSD") expect(await when(sym)).toBeGreaterThan(before[sym]);
      else expect(await when(sym)).toBe(before[sym]);
    }
    const plan = await bot.tickPlan();
    expect(plan).toHaveLength(1);
    expect(plan[0].markets).toEqual(bot.scanList(s));
    expect(plan[0].intervals.length).toBeGreaterThan(0);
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
    expect(p.takeProfit).toBeCloseTo(105.8, 6); // Level 3's body (its wick: 106.5)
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
    // The story keeps the engine's setup, so a trade closed early releases its structure (the next model at once).
    const setupId = (JSON.parse(trades[0].setup) as { setupId?: string }).setupId ?? "";
    expect(setupId).toContain("AUDUSD");
    const loaded = await settings.loadSettings();
    const forAud = { ...loaded, symbol: "AUDUSD", interval: trades[0].interval };
    const step = 60_000 * (trades[0].interval === "1m" ? 1 : Number.parseInt(trades[0].interval, 10));
    // At its stop: the release says so (a stop ends the structure).
    expect(bot.closedTrades(account, forAud, 0)).toContainEqual({ id: setupId, time: Math.floor(trades[0].closedAt / step) * step, stopped: true });
    expect(bot.closedTrades(account, { ...forAud, sbt: { ...forAud.sbt, next_after_close: false } }, 0)).toEqual([]);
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
    // The size in lots beside the quantity (AUD/USD: 100,000 units a lot).
    const header = lines[0].split(","), row = lines[1].split(",");
    expect(header.slice(header.indexOf("quantity"), header.indexOf("quantity") + 3)).toEqual(["quantity", "lots", "fees"]);
    expect(row[header.indexOf("lots")]).toBe((story.quantity / 100000).toFixed(2));
  });

  it("opens the trade the moment the price touches the zone, before the candle closes", async () => {
    expect((await settings.loadSettings()).sbt.touch_entry).toBe(false); // the default: the test candle has to close
    expect(await settings.changeSetting("sbt", "touch_entry", true)).toBe(""); // the touch entry, switched on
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
    expect(positions[0].takeProfit).toBeCloseTo(105.8, 6); // Level 3's body (its wick: 106.5)
    expect(positions[0].stop).toBeLessThan(100.0); // beyond the zone and Level 2
    // The candle then closes: no second trade.
    feeds.USDCHF = chart(34, 35, base);
    await bot.tick(true);
    expect((await positionsOn("USDCHF")).length).toBe(1);
  });

  it("never closes a trade by what its candle did before the entry", async () => {
    // Candle 34 first rises to Level 3 (106.5; the target, its body, is 105.8), then comes down to the zone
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
    expect((await positionsOn("USDCAD"))[0].takeProfit).toBeCloseTo(105.8, 6);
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
    expect(trade.exit).toBeCloseTo(105.8, 6); // Level 3's body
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
    expect(await settings.changeSetting("sbt", "ob_extreme", false)).toBe(""); // this chart's MCOB is the last bearish candle, above the Level 2 zone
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
    expect(positions[0].takeProfit).toBeCloseTo(105.8, 6); // Level 3's body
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
    // The browsers seen: a laptop on 5m, a phone on 5m that then chose 15m, one gone for a month,
    // and one kept on 4h from before only 5m and 15m were offered (not run).
    await bot.noteDevice("laptop0001", "5m");
    await bot.noteDevice("phone00001", "5m");
    await bot.noteDevice("phone00001", "15m");
    await bot.noteDevice("oldtablet1", "5m", Date.now() - 31 * 86_400_000);
    await bot.noteDevice("oldphone01", "4h");
    expect(await bot.strategyIntervals(s)).toEqual(["5m", "15m"]);
    const r = await bot.tickScheduled();
    expect(r.intervals).toEqual(["5m", "15m"]);
    expect(r.ran).toBe(true);
    expect((await db.activity()).some((a) => a.text.includes("price history of GBP/USD 15m"))).toBe(true);
    expect((await db.activity()).some((a) => a.text.includes("GBP/USD 4h"))).toBe(false);
    (await import("@/lib/sameprices")).forgetShared(); // no scheduler from here on: a page weighs the trades itself
  });

  it("weighs and logs an entry once with auto trade off, and places it by hand once", async () => {
    expect(await bot.resetAccount()).toBe("");
    expect(await settings.changeSetting("engine", "autoTrade", false)).toBe("");
    for (const m of ["USDCHF", "USDCAD", "USDJPY", "XAGUSD"]) expect(await settings.changeSetting("market", "remove", m)).toBe("");
    expect(await settings.changeSetting("market", "add", "XAUTUSD")).toBe("");
    clear();
    const base = Date.now() - 34 * 60_000;
    feeds.XAUTUSD = chart(33, 34, base); // the first look: history
    await bot.tick(true);
    feeds.XAUTUSD = chart(33, 34, base);
    Object.assign(feeds.XAUTUSD[feeds.XAUTUSD.length - 1], { low: 101.35, close: 101.5 }); // the touch
    for (let i = 0; i < 4; i++) await bot.tick(true); // the bot looks four times
    expect(await positionsOn("XAUTUSD")).toEqual([]);
    const entries = (await db.activity(500)).filter((a) => a.text.startsWith("SBT Model 1 BUY on XAUT/USD 1m: entry"));
    expect(entries.length).toBe(1);
    const s = await settings.loadSettings();
    let view = await bot.viewOf(bot.onMarket(s, "XAUTUSD"));
    expect(view?.sbt?.outcome).toBe("Passes the risk rules. Auto trade is off, so nothing was placed.");
    expect(view?.signal.placeable).toBe(true);
    // The admin dashboard lists it, to be opened by hand (lib/adminview.ts); only the setup that was looked at.
    const { openEntries } = await import("@/lib/adminview");
    expect(await (await import("@/lib/accounts")).createAccount("fahad", "a long password")).toBe("");
    expect(await settings.changeSetting("market", "timeframes", ["1m"])).toBe("");
    expect(await openEntries()).toMatchObject([{ user: "fahad", symbol: "XAUTUSD", interval: "1m", side: "buy", model: "1", setup: view!.sbt!.id, entry: view!.signal.entry, stop: view!.signal.stop,
      why: "Passes the risk rules. Auto trade is off, so nothing was placed." }]);
    expect(await openEntries(Date.now() + 5 * 60_000)).toEqual([]); // two candles later it is too late
    expect(await bot.placeByHand("XAUTUSD", "1m", "another setup")).toBe("That entry is no longer there.");
    // By hand: once.
    expect(await bot.placeByHand("XAUTUSD", "1m", view!.sbt!.id)).toBe("");
    expect((await positionsOn("XAUTUSD")).length).toBe(1);
    expect(await bot.placeByHand("XAUTUSD")).toBe("This setup was placed already.");
    expect(await openEntries()).toMatchObject([{ setup: view!.sbt!.id }]); // as of the bot's last look
    await bot.tick(true);
    expect((await positionsOn("XAUTUSD")).length).toBe(1);
    view = await bot.viewOf(bot.onMarket(s, "XAUTUSD"));
    expect(view?.sbt?.outcome).toBe("Placed on the paper account by hand.");
    expect(view?.signal.placeable).toBe(false);
    expect(await openEntries()).toEqual([]);
    expect(await settings.changeSetting("market", "timeframes", [])).toBe("");
    expect(await settings.changeSetting("engine", "autoTrade", true)).toBe("");
  });

  it("still buys an entry seen 70 seconds after the last look, and misses one seen later", async () => {
    // Five-minute candles, a scheduler that looks about once a minute. The touch of the
    // zone comes in candle 34 after a look; the next look is in candle 35.
    expect(await bot.resetAccount()).toBe("");
    expect(await settings.changeSetting("market", "add", "NAS100")).toBe("");
    expect(await settings.changeSetting("market", "add", "USOIL")).toBe("");
    clear();
    const step = 300_000;
    const base = Math.floor(Date.now() / step) * step - 34 * step; // candle 34 is forming now
    const five = (upTo: number, forming: number, patch: Record<number, Partial<Candle>> = {}) =>
      feedOf(bullish().map((c, i) => ({ ...c, ...patch[i] })), upTo, forming, base, step);
    feeds.NAS100 = five(33, 34);
    feeds.USOIL = five(33, 34);
    await bot.tick(true, "5m"); // the first look: history
    const s = bot.forDevice(await settings.loadSettings(), "5m");
    const lookedAt = async (symbol: string, time: number) => {
      const state = (await bot.marketState(bot.onMarket(s, symbol)))!;
      state.lastTick = time;
      await bot.saveMarketState(bot.onMarket(s, symbol), state);
    };
    const close35 = base + 35 * step;
    await lookedAt("NAS100", close35 - 55_000); // 70 seconds before the look below
    await lookedAt("USOIL", close35 - 85_000); // 100 seconds before it
    const touched = { 34: { low: 101.35, close: 101.6 }, 35: { open: 101.6 } };
    feeds.NAS100 = five(34, 35, touched);
    feeds.USOIL = five(34, 35, touched);
    const realNow = Date.now;
    Date.now = () => close35 + 15_000;
    try {
      await bot.tick(true, "5m");
    } finally {
      Date.now = realNow;
    }
    expect((await positionsOn("NAS100")).length).toBe(1);
    expect((await positionsOn("NAS100"))[0].entry).toBeCloseTo(101.6, 6); // the price now
    expect(await positionsOn("USOIL")).toEqual([]);
    const log = (await db.activity(500)).map((a) => a.text);
    expect(log.some((t) => t.startsWith("SBT Model 1 BUY on USOIL 5m: missed."))).toBe(true);
    expect(log.some((t) => t.startsWith("SBT Model 1 BUY on NAS100 5m: missed."))).toBe(false);
  });

  it("finds on a kept reading of a market what a new server instance finds", async () => {
    // Every model; nothing is placed (the two markets share the account).
    expect(await bot.resetAccount()).toBe("");
    expect(await settings.changeSetting("engine", "autoTrade", false)).toBe("");
    const models = ["model2", "model3", "model4", "model5", "model7a", "model7b", "model8a", "model8b", "model9", "model10"];
    for (const m of models) expect(await settings.changeSetting("sbt", m, true)).toBe("");
    for (const m of ["XAUTUSD", "USOIL", "AUDUSD"]) expect(await settings.changeSetting("market", "remove", m)).toBe("");
    expect(await settings.changeSetting("market", "add", "US30")).toBe("");
    clear();
    const run = longRun(1600).slice(1000); // 600 candles of a random walk
    const FIRST = 490; // read as history up to here; the rest comes candle by candle
    const base = Date.now() - run.length * 60_000;
    const s = await settings.loadSettings();
    const kept = bot.onMarket(s, "NAS100"); // read on, candle by candle
    const fresh = bot.onMarket(s, "US30"); // read from the start at every look
    const look = async (upTo: number) => {
      // The candle forming has moved already: its high and low so far, the price in between.
      const f = run[upTo + 1];
      const feed = feedOf(run, upTo, upTo + 1, base);
      Object.assign(feed[feed.length - 1], { high: f.high, low: f.low, close: (f.high + f.low) / 2 });
      feeds.NAS100 = feed;
      feeds.US30 = feed.map((c) => ({ ...c }));
      bot.forgetReads(bot.marketKey(fresh));
      await bot.tick(true);
    };
    await look(FIRST);
    // Both went live at the same moment: the candles after it are live.
    for (const m of [kept, fresh]) {
      const state = (await bot.marketState(m))!;
      state.liveSince = base + FIRST * 60_000;
      await bot.saveMarketState(m, state);
    }
    const seen = new Set<string>();
    for (let upTo = FIRST + 1; upTo < run.length - 1; upTo++) {
      if (upTo % 40 === 0) history.forgetHistory(); // the candles read again, too
      await look(upTo);
      const a = await bot.viewOf(kept);
      const b = await bot.viewOf(fresh);
      expect(a?.candles).toBe(upTo + 2);
      expect(JSON.parse(JSON.stringify(b).replaceAll("US30", "NAS100"))).toEqual(a);
      for (const x of a?.setups ?? []) seen.add(`${x.id}|${x.status}`);
    }
    expect(seen.size).toBeGreaterThan(20); // setups came and went on the way
    for (const m of models) expect(await settings.changeSetting("sbt", m, false)).toBe("");
    expect(await settings.changeSetting("engine", "autoTrade", true)).toBe("");
  }, 30_000);

  it("sizes every trade by the risk per trade: its stop loses 1 % of the account", async () => {
    expect(await bot.resetAccount()).toBe("");
    for (const m of ["XAGUSD", "USDJPY", "AUDUSD"]) expect(await settings.changeSetting("market", "add", m)).toBe("");
    const s0 = await settings.loadSettings();
    expect([s0.risk.risk_per_trade_pct, s0.paper.starting_balance, s0.paper.leverage]).toEqual([1, 10000, 100]); // the defaults
    clear();
    const base = Date.now() - 34 * 60_000;
    const traded = ["XAGUSD", "USDJPY", "AUDUSD"];
    for (const m of traded) feeds[m] = chart(33, 34, base); // the first look: history
    await bot.tick(true);
    for (const m of traded) feeds[m] = chart(34, 35, base); // the entry, at 101.3
    await bot.tick(true);
    const [xag] = await positionsOn("XAGUSD");
    const [jpy] = await positionsOn("USDJPY");
    const [aud] = await positionsOn("AUDUSD");
    // Each stop loses 100 (1 % of 10,000), whatever the market; USD/JPY counted in dollars.
    expect(xag.quantity * (101.3 - xag.stop)).toBeCloseTo(100, 6);
    expect(aud.quantity * (101.3 - aud.stop)).toBeCloseTo(100, 6);
    expect(jpy.inverse).toBe(true);
    expect((jpy.quantity * (101.3 - jpy.stop)) / jpy.stop).toBeCloseTo(100, 6);
    const s = await settings.loadSettings();
    const log = (await db.activity(500)).map((a) => a.text);
    for (const name of ["XAG/USD", "USD/JPY", "AUD/USD"])
      expect(log.some((t) => t.startsWith(`Opened long ${name}: `) && t.includes(" lot (") && t.includes(", 100.00 at risk at the stop (1 % of the account), at 101.3, stop "))).toBe(true);
    const size = (await bot.viewOf(bot.onMarket(s, "XAGUSD")))!.signal.checks.find((c) => c.name === "Position size")!;
    expect(size.passed).toBe(true);
    expect(size.detail).toBe("100.00 at risk (1.00 % of equity)");
    // The stop closes it: the loss is 100.
    feeds.XAGUSD = chart(35, 36, base, { 35: { low: 98.0, close: 98.5 } });
    feeds.USDJPY = [];
    feeds.AUDUSD = [];
    await bot.tick(true);
    const closed = (await bot.loadAccount(s)).account.trades().find((t) => t.symbol === "XAGUSD")!;
    expect(closed.reason).toBe("stop_loss");
    expect(closed.pnl).toBeCloseTo(-100, 6);
  });

  it("sizes a trade down only when the account's free margin cannot carry it, and says so", async () => {
    expect(await bot.resetAccount()).toBe("");
    expect(await settings.changeSetting("paper", "leverage", 1)).toBe(""); // a position may use at most the free balance
    expect(await settings.changeSetting("risk", "risk_per_trade_pct", 5)).toBe(""); // 500 at risk: about 31,000 of position
    expect(await settings.changeSetting("lots", "NZDUSD", 1)).toBe("Lot sizes are not used: every trade is sized by the risk per trade (Risk Manager).");
    clear();
    const base = Date.now() - 34 * 60_000;
    feeds.NZDUSD = chart(33, 34, base);
    await bot.tick(true);
    feeds.NZDUSD = chart(34, 35, base);
    await bot.tick(true);
    const [nzd] = await positionsOn("NZDUSD");
    // Cut to what the free balance carries at 1:1 (half a percent kept for the costs), not to a share of the account.
    expect(nzd.quantity * 101.3).toBeCloseTo(10000 * 0.995, 6); // all the free balance carries at 1:1
    expect(nzd.quantity * (101.3 - nzd.stop)).toBeLessThan(500);
    const log = (await db.activity(500)).map((a) => a.text);
    expect(log.some((t) => t.startsWith("Opened long NZD/USD: ") && t.includes("at risk at the stop (5 % of the account, the size limited by the account's free margin), at 101.3"))).toBe(true);
    expect(await settings.changeSetting("paper", "leverage", 100)).toBe("");
    expect(await settings.changeSetting("risk", "risk_per_trade_pct", 1)).toBe("");
  });

  it("opens no trade around news that concerns the market, and trades the others", async () => {
    const news = await import("@/lib/news");
    expect(await bot.resetAccount()).toBe("");
    expect((await settings.loadSettings()).news).toEqual({ enabled: true, before_minutes: 60, after_minutes: 60, impact: "medium" });
    expect(await settings.changeSetting("market", "add", "USDCHF")).toBe("");
    // Swiss news in 40 minutes (medium impact) and Japanese news 2 hours away.
    const soon = new Date(Date.now() + 40 * 60_000).toISOString();
    const later = new Date(Date.now() + 120 * 60_000).toISOString();
    let asked = 0;
    news.setTestNews(async () => {
      asked++;
      return [
        { title: "SNB Chairman Speaks", country: "CHF", date: soon, impact: "Medium", forecast: "", previous: "" },
        { title: "BOJ Policy Rate", country: "JPY", date: later, impact: "High", forecast: "", previous: "" },
      ];
    });
    await db.deleteKey("news:calendar"); // the copy the earlier runs kept
    try {
      clear();
      const base = Date.now() - 34 * 60_000;
      const markets = ["USDCHF", "USDJPY", "AUDUSD"];
      for (const m of markets) feeds[m] = chart(33, 34, base); // the first look: history
      await bot.tick(true);
      for (const m of markets) feeds[m] = chart(34, 35, base); // the entry on all three
      await bot.tick(true);
      expect(asked).toBe(1); // the calendar is read once, then its copy is used
      expect(await positionsOn("USDCHF")).toEqual([]); // held back
      expect((await positionsOn("USDJPY")).length).toBe(1); // its news is two hours away
      expect((await positionsOn("AUDUSD")).length).toBe(1); // no news of its currencies
      const s = await settings.loadSettings();
      const view = await bot.viewOf(bot.onMarket(s, "USDCHF"));
      expect(view?.sbt?.status).toBe("entered"); // the strategy's own entry, shown
      expect(view?.sbt?.traded).toBe(false);
      expect(view?.sbt?.outcome).toMatch(/^Not traded: medium impact news \(CHF SNB Chairman Speaks, \d\d:\d\d UTC\)\. No trade on USD\/CHF from 60 min before a release to 60 min after it\.$/);
      expect(view?.signal.placeable).toBe(false);
      const log = (await db.activity(500)).map((a) => a.text);
      expect(log.filter((t) => t.startsWith("SBT Model 1 BUY on USD/CHF 1m: entry 101.4. Not traded: medium impact news")).length).toBe(1);
      // Looked at again, during the window and after it: never bought late.
      await bot.tick(true);
      news.setTestNews(async () => []);
      await db.deleteKey("news:calendar");
      await bot.tick(true);
      expect(await positionsOn("USDCHF")).toEqual([]);
      // The pages: what holds the chart's market back, and what is coming for the watchlist.
      news.setTestNews(null);
      await db.setJson("news:calendar", { read: Date.now(), tried: Date.now(), error: "", events: news.parseCalendar([
        { title: "SNB Chairman Speaks", country: "CHF", date: soon, impact: "Medium" },
        { title: "BOJ Policy Rate", country: "JPY", date: later, impact: "High" },
      ]) });
      const { buildState } = await import("@/lib/state");
      const app = await buildState({ symbol: "USDCHF" });
      expect(app.chart.symbol).toBe("USDCHF");
      expect(app.news.held?.event).toMatchObject({ currency: "CHF", impact: "medium", title: "SNB Chairman Speaks", markets: ["USD/CHF"] });
      expect(app.news.held?.until).toBe(Date.parse(soon) + 3_600_000);
      expect(app.news.coming.map((e) => [e.title, e.markets])).toEqual([["SNB Chairman Speaks", ["USD/CHF"]], ["BOJ Policy Rate", ["USD/JPY"]]]);
      expect(app.watchlist.find((w) => w.symbol === "USDCHF")?.newsUntil).toBe(Date.parse(soon) + 3_600_000);
      expect(app.watchlist.find((w) => w.symbol === "AUDUSD")?.newsUntil).toBe(0);
      // Switched off: nothing is held back.
      expect(await settings.changeSetting("news", "enabled", false)).toBe("");
      const off = await buildState({ symbol: "USDCHF" });
      expect([off.news.held, off.news.coming]).toEqual([null, []]);
      expect(await settings.changeSetting("news", "enabled", true)).toBe("");
    } finally {
      news.setTestNews(null);
      await db.deleteKey("news:calendar");
    }
  });

  it("opens no new trade outside the trading hours, Pakistan time, and keeps the open ones", async () => {
    const hours = await import("@/lib/hours");
    const { MIDDAY_PAKISTAN } = await import("./setup");
    expect(await bot.resetAccount()).toBe("");
    expect((await settings.loadSettings()).hours).toEqual({ enabled: true, currencies_from: "22:00", all_from: "00:00", until: "05:00" });
    for (const m of ["EURUSD", "XAGUSD", "USOIL"]) {
      const error = await settings.changeSetting("market", "add", m);
      expect(error === "" || error === `${m} is already in the watchlist.`).toBe(true);
    }
    const pair = "Not traded: no new trade on currency pairs from 22:00 to 05:00 Pakistan time (17:00 – 00:00 UTC).";
    const all = "Not traded: no new trade on any market from 00:00 to 05:00 Pakistan time (19:00 – 00:00 UTC).";
    try {
      // 22:30 Pakistan time: the currency pair is held back, silver trades.
      hours.setTestClock(() => Date.UTC(2026, 11, 17, 17, 30));
      clear();
      const base = Date.now() - 34 * 60_000;
      for (const m of ["EURUSD", "XAGUSD"]) feeds[m] = chart(33, 34, base);
      await bot.tick(true);
      for (const m of ["EURUSD", "XAGUSD"]) feeds[m] = chart(34, 35, base);
      await bot.tick(true);
      expect(await positionsOn("EURUSD")).toEqual([]);
      expect((await positionsOn("XAGUSD")).length).toBe(1);
      const s = await settings.loadSettings();
      const view = await bot.viewOf(bot.onMarket(s, "EURUSD"));
      expect(view?.sbt?.status).toBe("entered");
      expect(view?.sbt?.traded).toBe(false);
      expect(view?.sbt?.outcome).toBe(pair);
      let log = (await db.activity(500)).map((a) => a.text);
      expect(log.filter((t) => t === `SBT Model 1 BUY on EUR/USD 1m: entry 101.4. ${pair}`).length).toBe(1);
      const { buildState } = await import("@/lib/state");
      const app = await buildState({ symbol: "EURUSD" });
      expect(app.watchlist.find((w) => w.symbol === "EURUSD")?.hoursUntil).toBe(Date.UTC(2026, 11, 18, 0, 0)); // 05:00 Pakistan time
      expect(app.watchlist.find((w) => w.symbol === "XAGUSD")?.hoursUntil).toBe(0);
      // 00:30 Pakistan time: no new trade on any market; the open one keeps running.
      hours.setTestClock(() => Date.UTC(2026, 11, 17, 19, 30));
      feeds.USOIL = chart(33, 34, base);
      await bot.tick(true);
      feeds.USOIL = chart(34, 35, base);
      await bot.tick(true);
      expect(await positionsOn("USOIL")).toEqual([]);
      expect((await positionsOn("XAGUSD")).length).toBe(1);
      log = (await db.activity(500)).map((a) => a.text);
      expect(log.filter((t) => t === `SBT Model 1 BUY on USOIL 1m: entry 101.4. ${all}`).length).toBe(1);
      // At 05:00 an entry held at night is still never bought late.
      hours.setTestClock(() => Date.UTC(2026, 11, 18, 0, 0));
      await bot.tick(true);
      expect(await positionsOn("EURUSD")).toEqual([]);
      expect(await positionsOn("USOIL")).toEqual([]);
      // Switched off: no hold, at any hour.
      expect(await settings.changeSetting("hours", "enabled", false)).toBe("");
      expect(hours.hoursHold("EURUSD", (await settings.loadSettings()).hours, Date.UTC(2026, 11, 17, 17, 30))).toBeNull();
      expect(await settings.changeSetting("hours", "enabled", true)).toBe("");
    } finally {
      hours.setTestClock(() => MIDDAY_PAKISTAN);
    }
  });

  it("says once when the news calendar cannot be read, and trades meanwhile", async () => {
    const news = await import("@/lib/news");
    expect(await bot.resetAccount()).toBe("");
    news.setTestNews(async () => { throw new Error("the calendar answered with error 503"); });
    await db.deleteKey("news:calendar");
    try {
      clear();
      const base = Date.now() - 34 * 60_000;
      feeds.GBPUSD = chart(33, 34, base);
      await bot.tick(true);
      feeds.GBPUSD = chart(34, 35, base);
      await bot.tick(true);
      await bot.tick(true);
      expect((await positionsOn("GBPUSD")).length).toBe(1);
      const said = (await db.activity(500)).filter((a) => a.text.startsWith("The news calendar could not be read (the calendar answered with error 503)."));
      expect(said.length).toBe(1);
      expect(said[0].text).toContain("no trade is held back around news until it can be read");
      const { buildState } = await import("@/lib/state");
      expect((await buildState()).news).toMatchObject({ read: 0, error: "the calendar answered with error 503", held: null, coming: [] });
      // It answers again.
      news.setTestNews(async () => []);
      await db.deleteKey("news:calendar");
      await bot.tick(true);
      expect((await db.activity(500)).some((a) => a.text === "The news calendar is read again.")).toBe(true);
    } finally {
      news.setTestNews(null);
      await db.deleteKey("news:calendar");
    }
  });
});
