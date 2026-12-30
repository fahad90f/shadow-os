// SPDX-License-Identifier: GPL-3.0-or-later
// A missed entry, taken afterwards (lib/bot.ts takeMissed(), scripts/take-missed.ts):
// the trade the bot would have made, at the setup's own entry, followed on the
// one-minute prices from there; never a trade at the price now. A fresh JSON
// database file and a scripted price feed, on a clock set back so that nothing
// is ahead of now.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Candle, MarketSource } from "@/lib/market/types";
import { bar, bullish } from "./fixtures/sbt-charts";
import { MIDDAY_PAKISTAN } from "./setup";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-missed-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
delete process.env.OANDA_TOKEN;
delete process.env.MARKET_SOURCE;
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const MIN = 60_000;
const feeds: Record<string, Candle[]> = {};
const source: MarketSource = {
  name: "kraken",
  label: "Scripted",
  markets: () => ["PAXGUSD", "EURUSD", "GBPUSD"],
  candles: async (symbol, _i, count) => (feeds[symbol] ?? []).slice(-count),
  ticker: async (symbol) => ({ symbol, price: feeds[symbol]?.at(-1)?.close ?? 0, high: 0, low: 0, changePct: 0 }),
};

// The bullish Model 1 chart on one-minute candles (the retest at 34, the entry
// at the open of 35: 101.3), and what came after it: 'tail' replaces the
// chart's own candle 36 and adds more. Closed up to 'upTo'; 'forming' is the
// candle forming now, its open only.
function chart(base: number, upTo: number, forming: number, tail?: ReturnType<typeof bar>[]): Candle[] {
  const all = tail ? [...bullish().slice(0, 36), ...tail] : bullish();
  const v = all.map((c, i) => ({ ...c, volume: c.volume ?? 100, openTime: base + i * MIN }));
  const f = v[forming];
  return [...v.slice(0, upTo + 1).map((c) => ({ ...c, closed: true })), { ...f, closed: false, high: f.open, low: f.open, close: f.open }];
}

// A start 45 minutes back, on one UTC day with everything that follows it
// (an entry of an earlier day is never taken afterwards).
function start(): number {
  let base = Date.now() - 45 * MIN;
  if (Math.floor(base / 86_400_000) !== Math.floor((base + 44 * MIN) / 86_400_000)) base -= 60 * MIN;
  return base;
}

let bot: typeof import("@/lib/bot");
let settings: typeof import("@/lib/settings");
let db: typeof import("@/lib/db");
let alerts: typeof import("@/lib/alerts");
let hours: typeof import("@/lib/hours");

const realNow = Date.now;
const base = start();
const ENTRY = base + 35 * MIN;
const at = (minute: number, seconds = 0) => { Date.now = () => base + minute * MIN + seconds * 1000; };
const market = async (symbol: string) => bot.onMarket(await settings.loadSettings(), symbol);
const account = async () => (await bot.loadAccount(await settings.loadSettings())).account;
const setupOf = async (symbol: string) => (await bot.viewOf(await market(symbol)))?.setups.find((s) => s.label === "1" && s.entryTime === ENTRY);

beforeAll(async () => {
  (await import("@/lib/market")).setTestSource(source);
  bot = await import("@/lib/bot");
  settings = await import("@/lib/settings");
  db = await import("@/lib/db");
  alerts = await import("@/lib/alerts");
  hours = await import("@/lib/hours");
  expect(await settings.changeSetting("market", "symbol", "EURUSD")).toBe("");
  await settings.saveSettings({ ...(await settings.loadSettings()), interval: "1m" }); // the engine on one-minute candles
  expect(await settings.changeSetting("engine", "autoTrade", true)).toBe("");
  for (const m of ["model2", "model3", "model4", "model5", "model7a", "model7b", "model8a", "model8b", "model9", "model10"])
    expect(await settings.changeSetting("sbt", m, false)).toBe("");
  expect(await settings.changeSetting("sbt", "touch_entry", false)).toBe("");
  // No trailing stop at first (in candle 35 the price goes more than 1R the trade's way, and candle 36
  // opens at +1R): the trades below run to their target. The last test has it on, as an account does.
  expect(await settings.changeSetting("risk", "trail_r", 0)).toBe("");

  // Three markets make the same entry (the open of 35) while Model 1 is off and
  // the bot looks every minute; Model 1 is switched on in candle 36: the markets
  // are read again by the new rules and each entry is found in a candle the bot
  // had looked past. Missed, three times.
  const symbols = ["EURUSD", "GBPUSD", "PAXGUSD"];
  expect(await settings.changeSetting("sbt", "model1", false)).toBe("");
  try {
    at(34, 5);
    for (const s of symbols) feeds[s] = chart(base, 33, 34);
    await bot.tick(true);
    for (const s of symbols) {
      const state = (await bot.marketState(await market(s)))!;
      state.lastTick = base + 35 * MIN + 50_000; // a look in candle 35, the entry's
      await bot.saveMarketState(await market(s), state);
    }
    for (const s of symbols) feeds[s] = chart(base, 35, 36);
    at(36, 10);
    await bot.tick(true);
    expect(await settings.changeSetting("sbt", "model1", true)).toBe("");
    at(36, 40);
    await bot.tick(true);
  } finally {
    Date.now = realNow;
  }
  for (const s of symbols) {
    const v = await setupOf(s);
    expect(v?.status).toBe("entered");
    expect(v?.traded).toBe(false);
    expect(v?.outcome).toMatch(/^Missed: /);
  }
  expect((await account()).positions()).toEqual([]);
});

afterAll(() => { Date.now = realNow; });

describe("the entries on record as missed", () => {
  it("are listed with their own entry, stop and target", async () => {
    const list = await bot.missedEntries("EURUSD");
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ symbol: "EURUSD", interval: "1m", model: "SBT Model 1", side: "BUY", status: "entered", entry: 101.3, entryTime: ENTRY });
    expect(list[0].stop).toBeLessThan(100.01);
    expect(list[0].target).toBeGreaterThan(105);
  });
});

describe("a dry run", () => {
  it("works the trade out and writes nothing", async () => {
    const before = JSON.stringify([(await account()).toJSON(), await bot.marketState(await market("EURUSD")), (await alerts.alertBox()).list, await db.activity(500)]);
    let r: Awaited<ReturnType<typeof bot.takeMissed>>;
    try {
      at(36, 50);
      r = await bot.takeMissed("EURUSD");
    } finally {
      Date.now = realNow;
    }
    expect(r.error).toBe("");
    expect(r.taken).toMatchObject({ committed: false, symbol: "EURUSD", side: "BUY", entry: 101.3, entryTime: ENTRY, result: "open", exit: 0, closedAt: 0 });
    expect(r.taken!.followedTo).toBe(base + 36 * MIN);
    expect(r.taken!.last).toBe(102.9);
    expect(r.taken!.pnl).toBeCloseTo((102.9 - 101.3) * r.taken!.quantity, 6);
    expect(JSON.stringify([(await account()).toJSON(), await bot.marketState(await market("EURUSD")), (await alerts.alertBox()).list, await db.activity(500)])).toBe(before);
  });
});

describe("taken while it is still open", () => {
  it("opens at the setup's own entry and time, sized by the risk rule, and says it was taken afterwards", async () => {
    const equity = (await account()).equity();
    let r: Awaited<ReturnType<typeof bot.takeMissed>>;
    try {
      at(36, 50);
      r = await bot.takeMissed("EURUSD", undefined, "", true);
    } finally {
      Date.now = realNow;
    }
    expect(r.error).toBe("");
    const t = r.taken!;
    expect(t).toMatchObject({ committed: true, result: "open", entry: 101.3, entryTime: ENTRY });
    const open = (await account()).positions();
    expect(open).toHaveLength(1);
    const p = open[0];
    expect(p).toMatchObject({ id: t.positionId, symbol: "EURUSD", isLong: true, entry: 101.3, openedAt: ENTRY, takeProfit: t.target, interval: "1m" });
    // The risk per trade (1 % of the account) is what the first stop loses.
    expect(t.riskAmount).toBeCloseTo(equity * 0.01, 6);
    expect((101.3 - t.stop) * p.quantity).toBeCloseTo(equity * 0.01, 6);
    expect(p.stop).toBe(t.stop);
    expect(t.stopNow).toBe(t.stop);
    const story = JSON.parse(p.setup) as Record<string, unknown>;
    expect(story).toMatchObject({ setupId: t.id, status: "entered", signalTime: ENTRY });
    expect(String(story.addedAfterwards)).toMatch(/^Taken afterwards, on /);
    expect(p.reasoning).toMatch(/^\[SBT Model 1\] .*Taken afterwards, on /);
    // The setup on the chart: traded now, and why.
    const v = await setupOf("EURUSD");
    expect(v?.traded).toBe(true);
    expect(v?.outcome).toMatch(/^Placed on the paper account afterwards /);
    // The alert carries the entry's time (the bridges do not place an old alert); the log says what was done.
    const alert = (await alerts.alertBox()).list.at(-1)!;
    expect(alert).toMatchObject({ type: "open", ref: p.id, symbol: "EURUSD", side: "buy", entry: 101.3, sl: t.stop, tp: t.target, time: ENTRY });
    const log = (await db.activity(20)).map((a) => a.text);
    expect(log.some((x) => x.startsWith("Opened long EUR/USD afterwards: SBT Model 1 BUY on EUR/USD 1m, an entry the bot saw too late")
      && x.includes("It reached neither its stop nor its target: it is open (last 102.9), and the bot follows it from here."))).toBe(true);
    // Where the bot goes on from: the newest minute read.
    expect(await db.getJson<Record<string, unknown>>("bot:checked", {})).toEqual({ [p.id]: { time: base + 36 * MIN, high: 102.9, low: 102.9 } });
  });

  it("is not taken a second time", async () => {
    let r: Awaited<ReturnType<typeof bot.takeMissed>>;
    try {
      at(36, 55);
      r = await bot.takeMissed("EURUSD", undefined, "", true);
    } finally {
      Date.now = realNow;
    }
    expect(r.taken).toBeNull();
    expect(r.error).toBe("No entry is on record as missed on EUR/USD 1m.");
    expect((await account()).positions()).toHaveLength(1);
  });

  it("is followed by the bot from there: closed at its target", async () => {
    const p = (await account()).positions()[0];
    try {
      feeds.EURUSD = chart(base, 36, 37, [bar(36, 102.9, 106.6, 102.8, 106.2), bar(37, 106.2, 106.3, 106.0, 106.1)]);
      at(37, 5);
      await bot.tick(true);
    } finally {
      Date.now = realNow;
    }
    const acc = await account();
    expect(acc.positions()).toEqual([]);
    const t = acc.trades().at(-1)!;
    expect(t).toMatchObject({ id: p.id, symbol: "EURUSD", entry: 101.3, openedAt: ENTRY, reason: "take_profit", exit: p.takeProfit });
    expect(t.pnl).toBeCloseTo((p.takeProfit - 101.3) * p.quantity, 6);
  });
});

describe("taken after the price had reached its target", () => {
  it("is closed there, at the minute it was reached, as the bot would have closed it", async () => {
    const live = (await account()).trades().at(-1)!; // the EUR/USD trade the bot itself followed to its target
    let r: Awaited<ReturnType<typeof bot.takeMissed>>;
    try {
      feeds.GBPUSD = chart(base, 37, 38, [bar(36, 102.9, 106.6, 102.8, 106.2), bar(37, 106.2, 106.3, 106.0, 106.1), bar(38, 106.1, 106.2, 106.0, 106.1)]);
      at(38, 20);
      r = await bot.takeMissed("GBPUSD", undefined, "", true);
    } finally {
      Date.now = realNow;
    }
    expect(r.error).toBe("");
    const t = r.taken!;
    expect(t).toMatchObject({ committed: true, result: "take_profit", entry: 101.3, entryTime: ENTRY, exit: live.exit, closedAt: base + 37 * MIN });
    const acc = await account();
    expect(acc.positions()).toEqual([]);
    const trade = acc.trades().at(-1)!;
    expect(trade).toMatchObject({ symbol: "GBPUSD", entry: 101.3, exit: live.exit, openedAt: ENTRY, closedAt: base + 37 * MIN, reason: "take_profit", stop: live.stop, takeProfit: live.takeProfit });
    expect(trade.pnl / trade.quantity).toBeCloseTo(live.pnl / live.quantity, 9);
    expect(t.pnl).toBe(trade.pnl);
    // Nothing is left for the bot to follow; the close has its alert and its line in the log.
    expect(await db.getJson<Record<string, unknown>>("bot:checked", {})).toEqual({});
    const last = (await alerts.alertBox()).list.slice(-2);
    expect(last[0]).toMatchObject({ type: "open", ref: trade.id, symbol: "GBPUSD", time: ENTRY });
    expect(last[1]).toMatchObject({ type: "close", ref: trade.id, symbol: "GBPUSD", reason: "take_profit", time: base + 37 * MIN });
    const log = (await db.activity(20)).map((a) => a.text);
    expect(log.some((x) => x.startsWith("Opened long GBP/USD afterwards:") && x.includes("It reached its target in the minute to"))).toBe(true);
    expect(log.some((x) => x.startsWith("Closed long GBP/USD at") && x.includes("(target reached)"))).toBe(true);
    expect((await setupOf("GBPUSD"))?.traded).toBe(true);
  });
});

describe("not taken", () => {
  const refused = async (minute: number, symbol: string, strategy?: string, id = "") => {
    try {
      at(minute, 30);
      return await bot.takeMissed(symbol, strategy, id, true);
    } finally {
      Date.now = realNow;
    }
  };
  const untouched = async () => {
    expect((await setupOf("PAXGUSD"))?.outcome).toMatch(/^Missed: /);
    expect((await account()).positions().filter((p) => p.symbol === "PAXGUSD")).toEqual([]);
    expect((await account()).trades().filter((t) => t.symbol === "PAXGUSD")).toEqual([]);
  };

  it("when the trading hours would have held it back at its entry", async () => {
    try {
      hours.setTestClock(() => Date.UTC(2026, 11, 17, 19, 30)); // 00:30 in Pakistan: no new trade on any market
      const r = await refused(38, "PAXGUSD");
      expect(r.taken).toBeNull();
      expect(r.error).toMatch(/^SBT Model 1 BUY on PAXG\/USD 1m, entry at .* UTC\. Not traded: no new trade on any market from /);
    } finally {
      hours.setTestClock(() => MIDDAY_PAKISTAN);
    }
    await untouched();
  });

  it("when it is not on record as missed, not on the watchlist, or of a timeframe the account does not trade", async () => {
    expect((await refused(38, "PAXGUSD", undefined, "no-such-setup")).error).toBe("No entry no-such-setup is on record as missed on PAXG/USD 1m.");
    expect((await refused(38, "XAUUSD")).error).toBe("XAU/USD is not on this account's watchlist.");
    expect((await refused(38, "PAXGUSD", "4h")).error).toBe("This account does not trade the 4h timeframe.");
    await untouched();
  });

  it("on a later day", async () => {
    try {
      Date.now = () => base + 26 * 60 * MIN;
      const r = await bot.takeMissed("PAXGUSD", undefined, "", true);
      expect(r.taken).toBeNull();
      expect(r.error).toMatch(/not today\. Only an entry of today \(UTC\) can be taken afterwards/);
    } finally {
      Date.now = realNow;
    }
    await untouched();
  });

  it("while the account is in a trade on its market, on any timeframe, or has traded it since the entry", async () => {
    const kept = await db.getJson<unknown>("account", null);
    const s = await settings.loadSettings();
    const acc = await bot.loadAccount(s);
    const opened = acc.account.open("PAXGUSD", true, 0.01, 102.9, 100, 110, base + 36 * MIN + 20_000);
    expect(opened.ok).toBe(true);
    acc.account.describe(opened.position.id, "1m", "");
    await bot.saveAccount(acc.account, acc.halted, acc.lastCurve);
    let r = await refused(38, "PAXGUSD");
    expect(r.taken).toBeNull();
    expect(r.error).toBe(`SBT Model 1 BUY on PAXG/USD 1m: the account is in a trade on PAXG/USD 1m (position ${opened.position.id}). One trade per chart.`);
    acc.account.describe(opened.position.id, "5m", ""); // one trade per chart: another timeframe's counts too
    await bot.saveAccount(acc.account, acc.halted, acc.lastCurve);
    expect((await refused(38, "PAXGUSD")).error).toMatch(/is in a trade on PAXG\/USD 5m \(position/);
    acc.account.describe(opened.position.id, "1m", "");
    expect(acc.account.close(opened.position.id, 103, base + 37 * MIN + 10_000, "manual")).not.toBeNull();
    await bot.saveAccount(acc.account, acc.halted, acc.lastCurve);
    r = await refused(38, "PAXGUSD");
    expect(r.taken).toBeNull();
    expect(r.error).toMatch(/^SBT Model 1 BUY on PAXG\/USD 1m: the account has traded PAXG\/USD 1m since this entry \(trade \d+, .* UTC to .* UTC\)\. One trade per chart\.$/);
    await db.setJson("account", kept); // as it was: the trade by hand never happened
    await untouched();
  });
});

describe("with break-even on", () => {
  it("the stop moves to the entry as it does live: halfway to the target in candle 36, back to the entry in candle 37", async () => {
    expect(await settings.changeSetting("risk", "breakeven_pct", 50)).toBe(""); // the 1:1 lock is still off here
    let r: Awaited<ReturnType<typeof bot.takeMissed>>;
    let missed: Awaited<ReturnType<typeof bot.missedEntries>>;
    let half = 0;
    try {
      at(38, 40);
      missed = await bot.missedEntries("PAXGUSD");
      expect(missed).toHaveLength(1);
      half = 101.3 + (missed[0].target - 101.3) / 2;
      expect(half).toBeGreaterThan(101.3);
      // Candle 36 goes past halfway; candle 37 opens above the entry and falls through it.
      feeds.PAXGUSD = chart(base, 37, 38, [bar(36, 102.9, half + 0.3, 102.8, half + 0.2), bar(37, half + 0.2, half + 0.25, 100.9, 101.0), bar(38, 101.0, 101.1, 100.9, 101.0)]);
      r = await bot.takeMissed("PAXGUSD", undefined, "", false); // a dry run: nothing is written
    } finally {
      Date.now = realNow;
    }
    expect(r.error).toBe("");
    const t = r.taken!;
    expect(t).toMatchObject({ result: "break_even", exit: 101.3, closedAt: base + 38 * MIN });
    expect(t.stopNow).toBe(101.3); // from its first stop to the entry
    expect(t.stop).toBeLessThan(101.3);
    expect(t.pnl).toBeLessThanOrEqual(0); // nothing lost but the costs, instead of the full risk
    expect(Math.abs(t.pnl)).toBeLessThan(t.riskAmount / 10);
    expect(t.log.some((x) => x.startsWith("Break-even: BUY 1 on PAXG/USD (taken afterwards) had gone 50% of the way to its target by ") && x.endsWith("its stop moved to the entry, 101.3."))).toBe(true);
    expect((await account()).trades().some((x) => x.symbol === "PAXGUSD")).toBe(false); // the dry run left the account alone
    expect(await settings.changeSetting("risk", "breakeven_pct", 0)).toBe("");
  });
});

describe("with the trailing stop on", () => {
  it("the stop moves as it does live: +1R locked in candle 35, and candle 36 opens there", async () => {
    expect(await settings.changeSetting("risk", "trail_r", 1)).toBe("");
    // The stop just beyond the zone, near enough for candle 35 to reach +1R (the
    // nearest structure, the base under the zone, would put it 0.5 lower).
    expect(await settings.changeSetting("sbt", "sl_nearest_pd", false)).toBe("");
    let r: Awaited<ReturnType<typeof bot.takeMissed>>;
    try {
      feeds.PAXGUSD = chart(base, 37, 38, [bar(36, 102.9, 106.6, 102.8, 106.2), bar(37, 106.2, 106.3, 106.0, 106.1), bar(38, 106.1, 106.2, 106.0, 106.1)]);
      at(38, 40);
      r = await bot.takeMissed("PAXGUSD", undefined, "", true);
    } finally {
      Date.now = realNow;
    }
    expect(r.error).toBe("");
    const t = r.taken!;
    const risk = 101.3 - t.stop;
    expect(risk).toBeGreaterThan(1.3);
    expect(risk).toBeLessThan(1.7); // candle 35 reached 103.0: more than 1R
    // The minute of 35 is checked against the first stop, then its high moves the stop to +1R;
    // candle 36 opens at 102.9, at or under it: closed at that open, the trailing stop.
    expect(t).toMatchObject({ result: "trailing_stop", exit: 102.9, closedAt: base + 37 * MIN });
    expect(t.stopNow).toBeCloseTo(101.3 + risk, 9);
    const trade = (await account()).trades().at(-1)!;
    expect(trade).toMatchObject({ symbol: "PAXGUSD", entry: 101.3, exit: 102.9, reason: "trailing_stop", openedAt: ENTRY, closedAt: base + 37 * MIN });
    expect(trade.stop).toBeCloseTo(101.3 + risk, 9);
    const story = JSON.parse(trade.setup) as { firstStop?: number; stopMoves?: { time: number; price: number; note: string }[] };
    expect(story.firstStop).toBe(t.stop);
    expect(story.stopMoves).toEqual([{ time: base + 36 * MIN, price: trade.stop, note: "Trailing stop: +1R locked" }]);
    const log = (await db.activity(20)).map((a) => a.text);
    expect(log.some((x) => x.startsWith("Trailing stop: BUY 1 on PAXG/USD (taken afterwards) had gone ") && x.includes("+1R locked"))).toBe(true);
    expect(log.some((x) => x.startsWith("Opened long PAXG/USD afterwards:") && x.includes("It reached its trailing stop in the minute to"))).toBe(true);
    expect(log.some((x) => x.startsWith("Closed long PAXG/USD at 102.9 (trailing stop reached)"))).toBe(true);
  });
});
