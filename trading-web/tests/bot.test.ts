// SPDX-License-Identifier: GPL-3.0-or-later
// The bot end to end with a scripted price feed and a fresh SQLite file:
// the history is never traded, a live entry is placed at once by the rules
// alone (auto trade), the stop closes it, and a trade's story and the CSV
// report come out of it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Candle, MarketSource } from "@/lib/market/types";
import { bullish } from "./fixtures/sbt-charts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-bot-"));
process.env.DATABASE_URL = `file:${path.join(dir, "test.db")}`;
delete process.env.OANDA_TOKEN;
delete process.env.MARKET_SOURCE;

// The bullish Model 1 chart on one-minute candles ending around now.
let feed: Candle[] = [];
const source: MarketSource = {
  name: "kraken",
  label: "Scripted",
  markets: () => ["XAUUSD", "EURUSD", "PAXGUSD", "GBPUSD"],
  candles: async (_s, _i, count) => feed.slice(-count),
  ticker: async (symbol) => ({ symbol, price: feed[feed.length - 1]?.close ?? 0, high: 0, low: 0, changePct: 0 }),
};

function chart(upTo: number, formingIndex: number | null, base: number, patch: Record<number, Partial<Candle>> = {}): Candle[] {
  const v = bullish().map((c, i) => ({ ...c, volume: c.volume ?? 100, ...patch[i], openTime: base + i * 60_000 }));
  const out = v.slice(0, upTo + 1).map((c) => ({ ...c, closed: true }));
  if (formingIndex !== null) {
    const f = v[formingIndex];
    out.push({ ...f, closed: false, high: f.open, low: f.open, close: f.open });
  }
  return out;
}

let bot: typeof import("@/lib/bot");
let settings: typeof import("@/lib/settings");
let db: typeof import("@/lib/db");
let report: typeof import("@/lib/report");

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
  it("never trades the history", async () => {
    expect(await settings.changeSetting("engine", "autoTrade", true)).toBe("");
    // The whole chart is old: the setup was entered and reached Level 3 in the history.
    feed = chart(36, null, Date.now() - 3_600_000);
    const r = await bot.tick(true);
    expect(r.error).toBe("");
    const s = await settings.loadSettings();
    const { account } = await bot.loadAccount(s);
    expect(account.positions()).toEqual([]);
    expect(account.trades()).toEqual([]);
    const log = (await db.activity()).map((a) => a.text);
    expect(log.some((t) => t.includes("to find the present structure"))).toBe(true);
    // The panel never shows a trade made in the history.
    const view = await bot.viewOf(s);
    expect(view?.sbt?.status ?? "").not.toBe("entered");
  });

  it("places a live entry at once, by the rules alone", async () => {
    // Another market key starts its own history: the chart on EURUSD.
    expect(await settings.changeSetting("market", "symbol", "EURUSD")).toBe("");
    const base = Date.now() - 34 * 60_000;
    // First look: up to the candle before the retest (history).
    feed = chart(33, 34, base);
    await bot.tick(true);
    let s = await settings.loadSettings();
    let { account } = await bot.loadAccount(s);
    expect(account.positions()).toEqual([]);
    // The retest closes after the bot started watching; the next candle opens: the entry.
    feed = chart(34, 35, base);
    await bot.tick(true);
    s = await settings.loadSettings();
    ({ account } = await bot.loadAccount(s));
    const positions = account.positions();
    expect(positions.length).toBe(1);
    const p = positions[0];
    expect(p.symbol).toBe("EURUSD");
    expect(p.isLong).toBe(true);
    expect(p.entry).toBeCloseTo(101.3 * 1.0002, 6); // the price now, filled 0.02 % worse
    expect(p.takeProfit).toBeCloseTo(106.5, 6); // Level 3
    expect(p.stop).toBeLessThan(100.0); // beyond the demand (the Level 2 zone)
    expect(p.reasoning.startsWith("[SBT Model 1] ")).toBe(true);
    expect(p.interval).toBe("1m");
    const view = await bot.viewOf(s);
    expect(view?.sbt?.status).toBe("entered");
    expect(view?.signal.traded).toBe(true);
    // Asked again with the same candles: never a second entry.
    await bot.tick(true);
    ({ account } = await bot.loadAccount(await settings.loadSettings()));
    expect(account.positions().length).toBe(1);
  });

  it("closes it at the stop and keeps its story", async () => {
    const s = await settings.loadSettings();
    const before = (await bot.loadAccount(s)).account.positions()[0];
    const base = feed[0].openTime;
    // The entry candle falls through the stop.
    feed = chart(35, 36, base, { 35: { low: 98.0, close: 98.5 } });
    await bot.tick(true);
    const { account } = await bot.loadAccount(await settings.loadSettings());
    expect(account.positions()).toEqual([]);
    const trades = account.trades();
    expect(trades.length).toBe(1);
    expect(trades[0].reason).toBe("stop_loss");
    expect(trades[0].pnl).toBeLessThan(0);
    const story = report.storyOf(trades[0], "EUR/USD", false);
    expect(story.model).toBe("1");
    expect(story.status).toBe("stop");
    const kinds = story.events.map((e) => e.kind);
    for (const k of ["level1", "level2", "bos", "level3", "retest", "entry", "exit"]) expect(kinds).toContain(k);
    expect(kinds[kinds.length - 1]).toBe("exit");
    const csv = report.reportCsv([story], 0);
    const lines = csv.replace(/^﻿/, "").trim().split("\r\n");
    expect(lines.length).toBe(2);
    expect(lines[1]).toContain(",EURUSD,EUR/USD,1m,1,buy,stop,");
    expect(before.id).toBe(trades[0].id);
  });

  it("does not trade late after a gap: missed candles are history", async () => {
    expect(await settings.changeSetting("market", "symbol", "GBPUSD")).toBe("");
    // The retest (34) and the entry candle (35) both closed while the bot did not run.
    const base = Date.now() - 38 * 60_000;
    feed = chart(33, 34, base);
    await bot.tick(true);
    // Pretend the bot last ran ten minutes ago.
    const s = await settings.loadSettings();
    const state = (await bot.marketState(s))!;
    state.lastTick = Date.now() - 600_000;
    await bot.saveMarketState(s, state);
    feed = chart(35, 36, base);
    await bot.tick(true);
    const { account } = await bot.loadAccount(await settings.loadSettings());
    expect(account.positions().filter((p) => p.symbol === "GBPUSD")).toEqual([]);
    const log = (await db.activity()).map((a) => a.text);
    expect(log.some((t) => t.includes("candles were missed"))).toBe(true);
  });
});
