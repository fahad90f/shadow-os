// SPDX-License-Identifier: GPL-3.0-or-later
// A trade closed at its stop, opened again with its stop where it should have
// been (lib/bot.ts reopenStopped(), scripts/reopen-stopped.ts): the close is
// undone, the trade goes on from its own entry and is followed on the
// one-minute prices since. A fresh JSON database file and scripted prices.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Candle, MarketSource } from "@/lib/market/types";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-reopen-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
delete process.env.OANDA_TOKEN;
delete process.env.MARKET_SOURCE;
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const MIN = 60_000;
const feeds: Record<string, Candle[]> = {};
const source: MarketSource = {
  name: "oanda",
  label: "Scripted",
  markets: () => ["EURUSD", "GBPUSD", "XAUUSD"],
  candles: async (symbol, interval, count, before) => (feeds[`${symbol}@${interval}`] ?? []).filter((c) => !before || c.openTime < before).slice(-count),
  ticker: async (symbol) => ({ symbol, price: feeds[`${symbol}@1m`]?.at(-1)?.close ?? 0, high: 0, low: 0, changePct: 0 }),
};

let bot: typeof import("@/lib/bot");
let settings: typeof import("@/lib/settings");
let db: typeof import("@/lib/db");
let alerts: typeof import("@/lib/alerts");
const base = Math.floor(Date.now() / MIN) * MIN - 30 * MIN;
const OPENED = base + 2 * MIN + 10_000;
type Row = [number, number, number, number]; // open, high, low, close

beforeAll(async () => {
  (await import("@/lib/market")).setTestSource(source);
  bot = await import("@/lib/bot");
  settings = await import("@/lib/settings");
  db = await import("@/lib/db");
  alerts = await import("@/lib/alerts");
  expect(await settings.changeSetting("risk", "trail_r", 0)).toBe("");
});

const account = async () => (await bot.loadAccount(await settings.loadSettings())).account;
const reopen = (stop: number, opts: Parameters<typeof bot.reopenStopped>[3] = {}, commit = false) => bot.reopenStopped("EURUSD", undefined, stop, opts, commit);
const everything = async () => JSON.stringify([(await account()).toJSON(), await db.getJson("bot:checked", {}), await db.getJson("bot:trail", {}), (await alerts.alertBox()).list, await db.activity(500)]);

// One-minute candles from 'base', flat between 100.05 and 100.2 where none is given.
function prices(n: number, at: Record<number, Row>, symbol = "EURUSD"): void {
  feeds[`${symbol}@1m`] = Array.from({ length: n }, (_, i) => {
    const [open, high, low, close] = at[i] ?? [100.1, 100.2, 100.05, 100.1];
    return { openTime: base + i * MIN, open, high, low, close, volume: 100, closed: i < n - 1 };
  });
}

const DOWN: Record<number, Row> = { 4: [99.9, 100, 97.5, 98.2] }; // through a stop at 98, not to 97

// An account with nothing on it but a trade of the bot's, stopped by the bot itself.
async function stopped(isLong = true, model = "3", down = DOWN): Promise<number> {
  const s = await settings.loadSettings();
  const acc = await bot.loadAccount(s);
  const r = acc.account.open("EURUSD", isLong, 10, 100, isLong ? 98 : 102, isLong ? 106 : 94, OPENED, 100, "", `[SBT Model ${model}] test`, false);
  expect(r.error).toBe("");
  acc.account.describe(r.position.id, s.interval, JSON.stringify({ setupId: "S1", stop: isLong ? 98 : 102 }));
  await bot.saveAccount(acc.account, false, 0);
  prices(6, down);
  await bot.tick(true);
  const t = (await account()).trades().find((x) => x.id === r.position.id)!;
  expect(t.reason).toBe("stop_loss");
  expect(t.exit).toBe(isLong ? 98 : 102);
  return t.id;
}

beforeEach(async () => {
  const s = await settings.loadSettings();
  const acc = await bot.loadAccount(s);
  acc.account.reset(acc.account.state().settings);
  await bot.saveAccount(acc.account, false, 0);
  await db.setJson("bot:checked", {});
  await db.setJson("bot:trail", {});
});

describe("a trade closed at its stop, opened again with a wider one", () => {
  it("a dry run works it out and writes nothing", async () => {
    const id = await stopped();
    prices(9, DOWN);
    const before = await everything();
    const r = await reopen(97);
    expect(r.error).toBe("");
    expect(r.reopened).toMatchObject({ committed: false, tradeId: id, model: "SBT Model 3", side: "BUY", entry: 100, oldStop: 98, oldExit: 98, newStop: 97, target: 106, quantity: 10, riskAmount: 30, result: "open", lowest: 97.5, last: 100.1 });
    expect(r.reopened!.pnl).toBeCloseTo(1, 9);
    expect(await everything()).toBe(before);
  });

  it("written: off the history, the balance has back what the stop took, the same size and target, the new stop", async () => {
    const start = (await account()).balance();
    const id = await stopped();
    expect((await account()).balance()).toBeLessThan(start);
    prices(9, DOWN);
    expect((await reopen(97, {}, true)).error).toBe("");
    const a = await account();
    expect(a.trades()).toEqual([]);
    expect(a.positions()).toHaveLength(1);
    const p = a.positions()[0];
    expect(p).toMatchObject({ id, symbol: "EURUSD", isLong: true, quantity: 10, entry: 100, stop: 97, takeProfit: 106, openedAt: OPENED });
    expect(a.balance()).toBeCloseTo(start - p.openFee, 6);
    expect(JSON.parse(p.setup)).toMatchObject({ setupId: "S1", reopened: { stop: 98, exit: 98, newStop: 97 } });
    // The alert carries the entry's time: a broker's copier sees it as too late to place at its price.
    const last = (await alerts.alertBox()).list.at(-1)!;
    expect(last).toMatchObject({ type: "open", ref: id, time: OPENED, sl: 97, tp: 106 });
    expect((await db.activity(20)).some((x) => /^Opened again: SBT Model 3 BUY on EUR\/USD/.test(x.text))).toBe(true);
    // Not twice: it is open now.
    expect((await reopen(97, {}, true)).error).toMatch(/No trade closed at its stop is on record/);
  });

  it("the bot follows it from there: the old stop no longer counts, the new one and the target do", async () => {
    const id = await stopped();
    prices(9, DOWN);
    expect((await reopen(97, {}, true)).error).toBe("");
    const dip = { ...DOWN, 10: [99, 99.1, 97.4, 98.9] as Row };
    prices(12, dip);
    await bot.tick(true);
    expect((await account()).positions().map((x) => [x.id, x.stop])).toEqual([[id, 97]]);
    prices(14, { ...dip, 12: [101, 106.2, 100.9, 106] });
    await bot.tick(true);
    expect((await account()).trades()).toMatchObject([{ id, reason: "take_profit", exit: 106 }]);
  });

  it("the new stop closes it too, later", async () => {
    const id = await stopped();
    prices(9, DOWN);
    expect((await reopen(97, {}, true)).error).toBe("");
    prices(12, { ...DOWN, 10: [98, 98.1, 96.5, 96.8] });
    await bot.tick(true);
    expect((await account()).trades()).toMatchObject([{ id, reason: "stop_loss", exit: 97 }]);
  });

  it("closed at its target when the price has been there since", async () => {
    const start = (await account()).balance();
    const id = await stopped();
    prices(9, { ...DOWN, 7: [100.2, 106.5, 100.1, 106.1] });
    const r = await reopen(97, {}, true);
    expect(r.reopened).toMatchObject({ result: "take_profit", exit: 106, closedAt: base + 8 * MIN });
    const a = await account();
    expect(a.positions()).toEqual([]);
    expect(a.trades()).toMatchObject([{ id, reason: "take_profit", exit: 106 }]);
    expect(a.balance()).toBeGreaterThan(start);
  });

  it("mirrors a sell", async () => {
    const id = await stopped(false, "3", { 4: [100.1, 102.5, 100, 101.8] });
    expect((await reopen(102.4)).error).toMatch(/would have been stopped too/);
    expect((await reopen(103, {}, true)).reopened).toMatchObject({ side: "SELL", result: "open", newStop: 103, highest: 102.5 });
    expect((await account()).positions()).toMatchObject([{ id, isLong: false, stop: 103, takeProfit: 94 }]);
  });
});

describe("refused, with nothing changed", () => {
  it("when the price reached the new stop too, or the stop is not one", async () => {
    await stopped();
    prices(9, DOWN);
    const before = await everything();
    expect((await reopen(97.6, {}, true)).error).toMatch(/would have been stopped too, in the minute to .*lowest 97.5/);
    expect((await reopen(98.5, {}, true)).error).toMatch(/not beyond that/);
    expect((await reopen(100.5, {}, true)).error).toMatch(/below its entry/);
    expect((await reopen(NaN, {}, true)).error).toMatch(/not a price/);
    expect(await everything()).toBe(before);
  });

  it("when no trade fits what was asked: another model, side, entry, or an older stop", async () => {
    await stopped();
    prices(9, DOWN);
    const none = /trade closed at its stop is on record/;
    expect((await reopen(97, { model: "4" })).error).toMatch(none);
    expect((await reopen(97, { side: "sell" })).error).toMatch(none);
    expect((await reopen(97, { entry: 100.01 })).error).toMatch(none);
    expect((await reopen(97, { closedAfter: Date.now() + MIN })).error).toMatch(none);
    expect((await reopen(97, { model: "3", side: "buy", entry: 100, closedAfter: base })).error).toBe("");
  });

  it("when the account is in a trade there, or has traded it again since", async () => {
    await stopped();
    prices(9, DOWN);
    const s = await settings.loadSettings();
    const acc = await bot.loadAccount(s);
    const next = acc.account.open("EURUSD", true, 1, 100, 95, 110, base + 6 * MIN, 100, "", "[SBT Model 1] next", false);
    expect(next.error).toBe("");
    acc.account.describe(next.position.id, "15m", "{}"); // on whatever timeframe: one trade per chart
    await bot.saveAccount(acc.account, false, 0);
    expect((await reopen(97, {}, true)).error).toMatch(/is in a trade on EUR\/USD/);
    const again = await bot.loadAccount(s);
    again.account.close(next.position.id, 100.1, base + 7 * MIN, "manual");
    await bot.saveAccount(again.account, false, 0);
    expect((await reopen(97, {}, true)).error).toMatch(/has traded EUR\/USD .* again since that stop/);
  });
});
