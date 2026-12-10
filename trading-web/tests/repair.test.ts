// SPDX-License-Identifier: GPL-3.0-or-later
// Open trades are followed on one-minute candles from their own entry, whatever
// timeframe a run of the bot is for: a longer timeframe's candle that began
// before the entry (with a high from before it) never stops a trade out. And
// the closes made that way before are checked once and undone (lib/repair.ts):
// the trade opens again, or closes where the price really went.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { Candle, MarketSource } from "@/lib/market/types";
import { closeWasReached, replayFrom } from "@/lib/repair";
import { makeTrade } from "@/lib/core";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-repair-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
delete process.env.OANDA_TOKEN;
delete process.env.MARKET_SOURCE;

const MIN = 60_000;
// Candles by "SYMBOL@interval"; 'before' as the services take it.
const feeds: Record<string, Candle[]> = {};
const source: MarketSource = {
  name: "oanda",
  label: "Scripted",
  markets: () => ["XAUUSD", "EURUSD", "NAS100", "US30", "USOIL"],
  candles: async (symbol, interval, count, before) =>
    (feeds[`${symbol}@${interval}`] ?? []).filter((c) => !before || c.openTime < before).slice(-count),
  ticker: async (symbol) => ({ symbol, price: feeds[`${symbol}@1m`]?.at(-1)?.close ?? 0, high: 0, low: 0, changePct: 0 }),
};

let bot: typeof import("@/lib/bot");
let settings: typeof import("@/lib/settings");
let db: typeof import("@/lib/db");

beforeAll(async () => {
  const market = await import("@/lib/market");
  market.setTestSource(source);
  bot = await import("@/lib/bot");
  settings = await import("@/lib/settings");
  db = await import("@/lib/db");
  // NAS100 on the watchlist, as on the site: every run reads its candles on its own timeframe.
  expect(await settings.changeSetting("market", "add", "NAS100")).toBe("");
  // These trades keep the stop they opened with (break-even and the trailing stop: tests/trail.test.ts).
  expect(await settings.changeSetting("risk", "trail_r", 0)).toBe("");
});

// The chart of the screenshot, on one-minute candles: an hour ago a spike to
// 26,640 (before the entry), the sell at 26,560 at minute 33, then the price
// falls to 26,466 without coming back to the stop (26,610.15).
const ENTRY = 26_560, STOP = 26_610.15, TARGET = 26_374;
function nasdaq(base: number, patch: Record<number, Partial<Candle>> = {}, n = 61): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < n; i++) {
    const close = i < 33 ? 26_570 : 26_560 - (i - 33) * 3.4;
    const c: Candle = { openTime: base + i * MIN, open: close + 2, high: close + 12, low: close - 12, close, volume: 100, closed: i < n - 1 };
    if (i === 5) c.high = 26_640;
    out.push({ ...c, ...patch[i] });
  }
  return out;
}

async function account() {
  return bot.loadAccount(await settings.loadSettings());
}

// A sell on 'symbol' opened at minute 33 (and 20 s), as the bot opens one.
async function sell(symbol: string, openedAt: number) {
  const acc = await account();
  const r = acc.account.open(symbol, false, 0.1, ENTRY, STOP, TARGET, openedAt);
  expect(r.error).toBe("");
  await bot.saveAccount(acc.account, false, 0);
  return r.position;
}

describe("replayFrom and closeWasReached", () => {
  const base = 1_800_000_000_000;
  const p = { isLong: false, entry: ENTRY, stop: STOP, takeProfit: TARGET, openedAt: base + 33 * MIN + 20_000 };

  it("counts the minute of the entry only by its close, and every later minute whole", () => {
    // The entry's minute reached 26,620 (before the entry): no stop.
    const v = nasdaq(base, { 33: { high: 26_620 } });
    const o = replayFrom(p, v, base + 61 * MIN)!;
    expect(o.reason).toBe("");
    expect(o.last).toBeCloseTo(v[60].close, 6);
    expect(o.low).toBeCloseTo(v[60].low, 6); // the lowest price after the entry
    expect(o.high).toBeCloseTo(26_568.6, 6); // minute 34's high, not the 26,620 of the entry's minute
    // A later minute reaching it stops the trade out at the stop.
    const w = nasdaq(base, { 40: { high: 26_611 } });
    const s = replayFrom(p, w, base + 61 * MIN)!;
    expect(s.reason).toBe("stop_loss");
    expect(s.price).toBeCloseTo(STOP, 6);
    expect(s.at).toBe(base + 41 * MIN);
  });

  it("fills a stop the price opened beyond at that open, takes the stop first, and the target at its price", () => {
    const gap = replayFrom(p, nasdaq(base, { 40: { open: 26_650, high: 26_660 } }), base + 61 * MIN)!;
    expect(gap.reason).toBe("stop_loss");
    expect(gap.price).toBeCloseTo(26_650, 6);
    const both = replayFrom(p, nasdaq(base, { 40: { high: 26_620, low: 26_300 } }), base + 61 * MIN)!;
    expect(both.reason).toBe("stop_loss");
    const target = replayFrom(p, nasdaq(base, { 50: { low: 26_370 } }), base + 61 * MIN)!;
    expect(target.reason).toBe("take_profit");
    expect(target.price).toBe(TARGET);
    expect(target.at).toBe(base + 51 * MIN);
  });

  it("knows nothing without the minutes back to the entry", () => {
    expect(replayFrom(p, nasdaq(base).slice(40), base + 61 * MIN)).toBeNull();
    const t = makeTrade({ ...p, reason: "stop_loss", exit: STOP, closedAt: p.openedAt + 17 * MIN });
    expect(closeWasReached(t, nasdaq(base).slice(40))).toBeNull();
    expect(closeWasReached(t, nasdaq(base))).toBe(false); // the 26,640 was before the entry
    expect(closeWasReached(t, nasdaq(base, { 45: { high: 26_611 } }))).toBe(true);
    expect(closeWasReached(t, nasdaq(base, { 55: { high: 26_611 } }))).toBe(false); // after the close
    expect(closeWasReached(t, nasdaq(base, { 33: { high: 26_611 } }))).toBe(true); // the entry's minute: in doubt, it stands
  });
});

describe("the bot", () => {
  it("never stops a trade out by a longer timeframe's candle from before the entry", async () => {
    const base = Math.floor(Date.now() / MIN) * MIN - 60 * MIN;
    const openedAt = base + 33 * MIN + 20_000;
    feeds["NAS100@1m"] = nasdaq(base);
    // A browser on 1h looked earlier, in the hour before.
    const earlier = { openTime: base - 59 * MIN, open: 26_500, high: 26_580, low: 26_480, close: 26_570, volume: 100, closed: true };
    feeds["NAS100@1h"] = [{ ...earlier, closed: false }];
    await bot.tick(true, "1h");
    // The one-hour candle forming now began an hour ago: it carries the 26,640 from before the entry.
    feeds["NAS100@1h"] = [earlier, { openTime: base + MIN, open: 26_570, high: 26_640, low: 26_452, close: 26_466, volume: 100, closed: false }];
    const p = await sell("NAS100", openedAt);
    await bot.tick(true, "1h");
    await bot.tick(true, "5m");
    expect((await account()).account.positions().map((x) => x.id)).toEqual([p.id]);
    // The price really comes back to the stop: now it stops the trade out.
    feeds["NAS100@1m"] = nasdaq(base, { 61: { high: 26_612, close: 26_605 } }, 62);
    await bot.tick(true, "1h");
    const { account: a } = await account();
    expect(a.positions()).toEqual([]);
    const t = a.trades().find((x) => x.id === p.id)!;
    expect(t.reason).toBe("stop_loss");
    expect(t.exit).toBeCloseTo(STOP, 6);
  });

  it("opens again a trade that was stopped out by a price from before its entry", async () => {
    const base = Math.floor(Date.now() / MIN) * MIN - 60 * MIN;
    const openedAt = base + 33 * MIN + 20_000;
    feeds["US30@1m"] = nasdaq(base);
    const start = (await account()).account.balance();
    const p = await sell("US30", openedAt);
    // The wrong close, as the old check made it: the 26,640 high counted at 17 minutes.
    const acc = await account();
    const closed = acc.account.onPrice("US30", 26_470, 26_640, 26_460, openedAt + 17 * MIN);
    expect(closed[0].reason).toBe("stop_loss");
    expect(closed[0].pnl).toBeLessThan(0);
    await bot.saveAccount(acc.account, false, 0);
    await db.setJson("bot:repair", null);
    await bot.tick(true);
    const { account: a } = await account();
    expect(a.trades().some((x) => x.id === p.id)).toBe(false);
    const again = a.positions().find((x) => x.symbol === "US30")!;
    expect({ id: again.id, entry: again.entry, stop: again.stop, takeProfit: again.takeProfit, openedAt: again.openedAt, isLong: again.isLong })
      .toEqual({ id: p.id, entry: ENTRY, stop: STOP, takeProfit: TARGET, openedAt, isLong: false });
    expect(again.high).toBeLessThan(STOP); // its story starts at the entry
    expect(a.balance()).toBeCloseTo(start, 6); // the loss is gone
    expect(a.unrealized()).toBeGreaterThan(0); // and it is in profit now
    const said = (await db.activity()).map((r) => r.text);
    expect(said.some((x) => x.startsWith("Corrected: the ") && x.includes("It is open again"))).toBe(true);
  });

  it("closes it where the price really went: at the target reached later", async () => {
    const base = Math.floor(Date.now() / MIN) * MIN - 60 * MIN;
    const openedAt = base + 33 * MIN + 20_000;
    feeds["USOIL@1m"] = nasdaq(base, { 55: { low: 26_370 } });
    const start = (await account()).account.balance();
    const p = await sell("USOIL", openedAt);
    const acc = await account();
    acc.account.onPrice("USOIL", 26_470, 26_640, 26_460, openedAt + 17 * MIN);
    await bot.saveAccount(acc.account, false, 0);
    await db.setJson("bot:repair", null);
    await bot.tick(true);
    const { account: a } = await account();
    expect(a.positions().some((x) => x.symbol === "USOIL")).toBe(false);
    const t = a.trades().find((x) => x.id === p.id)!;
    expect(t.reason).toBe("take_profit");
    expect(t.exit).toBe(TARGET);
    expect(t.closedAt).toBe(base + 56 * MIN);
    expect(t.pnl).toBeCloseTo((ENTRY - TARGET) * 0.1, 6);
    expect(a.balance()).toBeCloseTo(start + t.pnl, 6);
  });

  it("leaves a stop the price really reached after the entry as it is", async () => {
    const base = Math.floor(Date.now() / MIN) * MIN - 60 * MIN;
    const openedAt = base + 33 * MIN + 20_000;
    feeds["XAUUSD@1m"] = nasdaq(base, { 45: { high: 26_615 } });
    const p = await sell("XAUUSD", openedAt);
    const acc = await account();
    acc.account.onPrice("XAUUSD", 26_600, 26_615, 26_560, base + 46 * MIN);
    await bot.saveAccount(acc.account, false, 0);
    const before = (await account()).account.balance();
    await db.setJson("bot:repair", null);
    await bot.tick(true);
    const { account: a } = await account();
    const t = a.trades().find((x) => x.id === p.id)!;
    expect(t.reason).toBe("stop_loss");
    expect(t.exit).toBeCloseTo(STOP, 6);
    expect(a.positions().some((x) => x.symbol === "XAUUSD")).toBe(false);
    expect(a.balance()).toBeCloseTo(before, 6);
    // Each close is checked once: the next run checks nothing again.
    expect((await db.getJson<{ done: boolean } | null>("bot:repair", null))?.done).toBe(true);
  });
});

describe("taking trades off the history", () => {
  // The three trades of 3 December the list showed, and one like them that stays.
  const day = Date.UTC(2026, 11, 3, 8);
  const listed = [
    { symbol: "USDCHF", isLong: true, entry: 0.8492801, exit: 0.8479972, pnl: -5.04, reason: "stop_loss", interval: "1h", reasoning: "[SBT Model 4] x" },
    { symbol: "NZDUSD", isLong: false, entry: 0.5400118, exit: 0.5394, pnl: -2.88, reason: "take_profit", interval: "15m", reasoning: "[SBT Model 4] x" },
    { symbol: "EURUSD", isLong: false, entry: 1.081241, exit: 1.082079, pnl: -9.23, reason: "stop_loss", interval: "1m", reasoning: "[SBT Model 7B] x" },
    { symbol: "EURUSD", isLong: false, entry: 1.08124, exit: 1.08208, pnl: -9.5, reason: "stop_loss", interval: "5m", reasoning: "[SBT Model 2] x" },
  ];

  it("removes the trades you listed, once, and gives the balance back what they lost", async () => {
    const acc = await account();
    const s = acc.account.state();
    const start = s.balance;
    for (const [i, l] of listed.entries())
      s.trades.push(makeTrade({ ...l, id: 900 + i, quantity: 1000, takeProfit: 0.5394, stop: 1, openedAt: day + i * 60 * MIN, closedAt: day + i * 60 * MIN + 600_000 }));
    s.balance += listed.reduce((a, l) => a + l.pnl, 0);
    expect(acc.account.restore(s)).toBe(true);
    await bot.saveAccount(acc.account, false, 0);
    await bot.tick(true);
    const { account: a } = await account();
    expect(a.trades().filter((t) => t.id >= 900).map((t) => t.id)).toEqual([903]); // the fourth is not on the list
    expect(a.balance()).toBeCloseTo(start - 9.5, 6);
    const said = (await db.activity()).map((r) => r.text).filter((x) => x.startsWith("Removed from the history, as you asked: "));
    expect(said.length).toBe(3);
    expect(said.some((x) => x.includes("USD/CHF 1h BUY 4 from 0.8492801 to 0.8479972 (−5.04 USD)"))).toBe(true);
    // Done: a later run removes nothing more.
    await bot.tick(true);
    expect((await account()).account.trades().some((t) => t.id === 903)).toBe(true);
    expect((await db.getJson<{ done: boolean } | null>("bot:removed", null))?.done).toBe(true);
  });

  it("removes a closed trade by hand (the admin dashboard)", async () => {
    const before = (await account()).account;
    const t = before.trades().find((x) => x.id === 903)!;
    expect(await bot.removeTrade(903)).toBe("");
    const { account: a } = await account();
    expect(a.trades().some((x) => x.id === 903)).toBe(false);
    expect(a.balance()).toBeCloseTo(before.balance() - t.pnl, 6);
    expect(await bot.removeTrade(903)).toBe("No such closed trade.");
    expect((await db.activity()).some((r) => r.text.startsWith("Removed from the history by you: "))).toBe(true);
  });
});
