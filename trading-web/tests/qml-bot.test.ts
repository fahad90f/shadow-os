// SPDX-License-Identifier: GPL-3.0-or-later
// An account on the QML model (Settings → Strategy: QML model): the bot
// follows the chart on live prices, sells at the candle after the correction
// candle closed in the aligned zone, sized by the risk per trade, and makes the
// alert for the MT5 bridge. No SBT setup is traded on it. A fresh JSON
// database file and a scripted price feed, on a clock set back.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Candle, MarketSource } from "@/lib/market/types";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-qml-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
delete process.env.OANDA_TOKEN;
delete process.env.MARKET_SOURCE;
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const MIN = 60_000;
const SELL = [2866, 2878, 2872, 2890.5, 2885.8, 2892.7, 2891.5, 2889.9, 2891, 2892.4, 2884, 2881.5, 2887.5, 2879];
function closes(points: number[], step = 2): number[] {
  const prices: number[] = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const from = points[i - 1], to = points[i];
    const k = Math.max(1, Math.round(Math.abs(to - from) / step));
    for (let j = 1; j <= k; j++) prices.push(from + ((to - from) * j) / k);
  }
  return prices;
}
const PRICES = closes(SELL); // candle i opens at PRICES[i] and closes at PRICES[i + 1]
// Closed up to 'upTo', and 'upTo + 1' forming (its open only).
function chart(base: number, upTo: number): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i <= upTo; i++) {
    const open = PRICES[i], close = PRICES[i + 1];
    out.push({ openTime: base + i * MIN, open, close, high: Math.max(open, close), low: Math.min(open, close), volume: 1, closed: true });
  }
  const f = PRICES[upTo + 1];
  out.push({ openTime: base + (upTo + 1) * MIN, open: f, close: f, high: f, low: f, volume: 1, closed: false });
  return out;
}

const feeds: Record<string, Candle[]> = {};
const source: MarketSource = {
  name: "kraken", label: "Scripted",
  markets: () => ["XAUUSD", "EURUSD"],
  candles: async (symbol, _i, count) => (feeds[symbol] ?? []).slice(-count),
  ticker: async (symbol) => ({ symbol, price: feeds[symbol]?.at(-1)?.close ?? 0, high: 0, low: 0, changePct: 0 }),
};

let bot: typeof import("@/lib/bot");
let settings: typeof import("@/lib/settings");
beforeAll(async () => {
  (await import("@/lib/market")).setTestSource(source);
  bot = await import("@/lib/bot");
  settings = await import("@/lib/settings");
  const s = await settings.loadSettings();
  await settings.saveSettings({ ...s, interval: "1m", symbol: "XAUUSD", watchlist: { ...s.watchlist, [s.source]: ["XAUUSD"] } });
  expect(await settings.changeSetting("engine", "strategy", "qml")).toBe("");
  expect(await settings.changeSetting("engine", "autoTrade", true)).toBe("");
  expect(await settings.changeSetting("engine", "strategy", "other")).toMatch(/SBT models or the QML model/);
});

describe("an account on the QML model", () => {
  it("sells at the candle after the correction candle, with the stop beyond the zone and the target at the lower low", async () => {
    const realNow = Date.now;
    const base = Math.floor((realNow() - 3 * 3600_000) / MIN) * MIN;
    try {
      // The bot looks every minute: from candle 20 (the history before it) to the entry candle 35.
      for (let i = 20; i <= 35; i++) {
        Date.now = () => base + i * MIN + 5_000;
        feeds.XAUUSD = chart(base, i - 1);
        await bot.tick(true);
      }
    } finally {
      Date.now = realNow;
    }
    const s = await settings.loadSettings();
    const open = (await bot.loadAccount(s)).account.positions();
    expect(open.length).toBe(1);
    const p = open[0];
    expect(p.symbol).toBe("XAUUSD");
    expect(p.isLong).toBe(false);
    expect(p.entry).toBeCloseTo(2887.5, 6); // the open of the candle after the correction candle
    expect(p.takeProfit).toBeCloseTo(2881.5, 6); // the lower low
    expect(p.stop).toBeGreaterThan(2887.5);
    expect(p.stop).toBeLessThan(2892.7); // beyond the aligned zone, below the top
    expect(p.reasoning.startsWith("[QML] QML model, bearish")).toBe(true);
    expect(p.quantity * (p.stop - p.entry)).toBeCloseTo(100, 6); // 1 % of 10,000 at the stop
    const { modelOfReasoning } = await import("@/lib/report");
    expect(modelOfReasoning(p.reasoning)).toBe("QML");
    const { alertBox } = await import("@/lib/alerts");
    expect((await alertBox()).list.find((a) => a.type === "open" && a.ref === p.id)).toMatchObject({ symbol: "XAUUSD", side: "sell", model: "QML model" });
    const log = (await (await import("@/lib/db")).activity()).map((a) => a.text);
    expect(log.some((t) => t.startsWith("QML model, XAU/USD 1m bearish: momentum structure shift, a close below the higher low 2885.8 after the top 2892.7"))).toBe(true);
    expect(log.some((t) => t.includes("a correction candle closed in the aligned zone"))).toBe(true);
    expect(log.some((t) => /^SBT Model \S+ (BUY|SELL) on/.test(t))).toBe(false); // no SBT trade on this account
  });
});
