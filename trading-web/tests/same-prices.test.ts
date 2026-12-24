// SPDX-License-Identifier: GPL-3.0-or-later
// One signal, one result: every account of a run is weighed on the same prices
// (lib/sameprices.ts). The scripted price service moves the price at every
// request, as a fast market does between the first account and the last.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Candle, MarketSource } from "@/lib/market/types";
import { forgetShared, sameEntry, samePrices, sharedLately, withSharedPrices } from "@/lib/sameprices";
import { bullish } from "./fixtures/sbt-charts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-same-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
delete process.env.OANDA_TOKEN;
delete process.env.MARKET_SOURCE;
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const MIN = 60_000;
const USERS = ["one", "two", "three", "four", "five", "six", "seven"];
const feeds: Record<string, Candle[]> = {};
let drift = 0; // what the price moves by at every request
let calls = 0;
const source: MarketSource = {
  name: "kraken",
  label: "Scripted",
  markets: () => ["PAXGUSD", "EURUSD", "GBPUSD"],
  candles: async (symbol, interval, count) => {
    if (interval === "5m") return []; // a second timeframe, nothing on it
    const move = drift * ++calls;
    await new Promise((done) => setTimeout(done, 1));
    const v = (feeds[symbol] ?? []).slice(-count);
    const last = v.at(-1);
    if (!last || last.closed) return v;
    const close = last.close + move;
    return [...v.slice(0, -1), { ...last, close, high: Math.max(last.high, close), low: Math.min(last.low, close) }];
  },
  ticker: async (symbol) => ({ symbol, price: feeds[symbol]?.at(-1)?.close ?? 0, high: 0, low: 0, changePct: 0 }),
};

let bot: typeof import("@/lib/bot");
let db: typeof import("@/lib/db");
let settings: typeof import("@/lib/settings");

const at = (base: number, i: number, o: number, h: number, l: number, c: number, closed = true): Candle =>
  ({ openTime: base + i * MIN, open: o, high: h, low: l, close: c, volume: 100, closed });
const chart = (base: number, upTo: number): Candle[] =>
  bullish().slice(0, upTo + 1).map((c, i) => ({ ...c, volume: c.volume ?? 100, openTime: base + i * MIN, closed: true }));
async function clocked<T>(ms: number, work: () => Promise<T>): Promise<T> {
  const real = Date.now, began = real();
  Date.now = () => ms + (real() - began);
  try { return await work(); } finally { Date.now = real; }
}
const each = async <T>(work: (user: string) => Promise<T>): Promise<T[]> => {
  const out: T[] = [];
  for (const user of USERS) out.push(await db.asUser(user, () => work(user)));
  return out;
};
const accounts = () => each(async () => (await bot.loadAccount(await settings.loadSettings())).account);

beforeAll(async () => {
  (await import("@/lib/market")).setTestSource(source);
  [bot, db, settings] = await Promise.all([import("@/lib/bot"), import("@/lib/db"), import("@/lib/settings")]);
  for (const user of USERS) await db.accountCreate({ username: user, passwordHash: "x", createdAt: 1, lastLogin: 0 });
});

beforeEach(async () => {
  for (const symbol of Object.keys(feeds)) delete feeds[symbol];
  forgetShared();
  drift = 0;
  let i = 0;
  await each(async () => {
    expect(await settings.changeSetting("paper", "starting_balance", 1000 * ++i)).toBe(""); // sizes differ, prices must not
    expect(await settings.changeSetting("engine", "autoTrade", true)).toBe("");
    expect(await settings.changeSetting("risk", "trail_r", 1)).toBe("");
    expect(await settings.changeSetting("risk", "breakeven_pct", 0)).toBe("");
    expect(await settings.changeSetting("sbt", "touch_entry", false)).toBe("");
    for (const m of ["model2", "model3", "model4", "model5", "model7a", "model7b", "model8a", "model8b", "model9", "model10"])
      expect(await settings.changeSetting("sbt", m, false)).toBe("");
    await settings.saveSettings({ ...(await settings.loadSettings()), symbol: "EURUSD", interval: "1m", timeframes: ["1m"] });
    expect(await bot.resetAccount()).toBe("");
  });
});

describe("seven accounts on one signal in a market that moves at every request", () => {
  // The buy of candle 35 (stop under 100, target 106.5), then a rise past 1R and a fall.
  async function trade(symbol: string, first: () => Promise<unknown>) {
    const base = Math.floor(Date.now() / MIN) * MIN - 60 * MIN;
    feeds[symbol] = [...chart(base, 33), at(base, 34, 102.2, 102.2, 102.2, 102.2, false)];
    await clocked(base + 34 * MIN + 3_000, () => bot.tickScheduled()); // the first look: history
    drift = 0.02;
    feeds[symbol] = [...chart(base, 34), at(base, 35, 101.3, 101.3, 101.3, 101.3, false)];
    await clocked(base + 35 * MIN + 2_000, first);
    await clocked(base + 35 * MIN + 6_000, () => bot.tickScheduled());
    const opened = (await accounts()).map((a) => a.positions());
    // Up to 104.4 in 36: past +1R; falling through the locked stop in 37.
    drift = -0.02;
    feeds[symbol] = [...chart(base, 34), at(base, 35, 101.3, 102.5, 101.2, 102.4), at(base, 36, 102.4, 104.4, 102.3, 104.2, false)];
    await clocked(base + 36 * MIN + 40_000, () => bot.tickScheduled());
    feeds[symbol] = [...feeds[symbol].slice(0, -1), at(base, 36, 102.4, 104.4, 102.3, 104), at(base, 37, 104, 104, 101.5, 101.6, false)];
    await clocked(base + 37 * MIN + 30_000, () => bot.tickScheduled());
    return { opened, closed: (await accounts()).map((a) => a.trades()) };
  }
  // The same trade with the page of one account open all the time: it runs the
  // bot every few seconds, also at the moment the scheduler comes.
  async function watched(symbol: string) {
    const page = () => db.asUser("four", () => bot.tick(false, "1m"));
    const base = Math.floor(Date.now() / MIN) * MIN - 60 * MIN;
    const look = async (i: number, second: number, forming: Candle, run = false) => {
      feeds[symbol] = [...past, forming];
      await clocked<unknown>(base + i * MIN + second * 1000, () => (run ? Promise.all([page(), bot.tickScheduled()]) : page()));
    };
    let past = chart(base, 33);
    await look(34, 3, at(base, 34, 102.2, 102.2, 102.2, 102.2, false), true);
    drift = 0.002;
    past = chart(base, 34);
    await look(35, 1, at(base, 35, 101.3, 101.3, 101.3, 101.3, false));
    await look(35, 12, at(base, 35, 101.3, 101.4, 101.2, 101.4, false), true);
    const opened = (await accounts()).map((a) => a.positions());
    // Through the stop and back within the minute of the entry (seen by the page alone), then up.
    await look(35, 30, at(base, 35, 101.3, 101.5, 98, 98.5, false));
    past = [...past, at(base, 35, 101.3, 102.5, 98, 102.4)];
    await look(36, 3, at(base, 36, 102.4, 102.5, 102.4, 102.5, false), true);
    // Past +1R and back under it before the scheduler comes again.
    await look(36, 20, at(base, 36, 102.4, 104.4, 102.3, 104.2, false));
    await look(36, 30, at(base, 36, 102.4, 104.4, 102.3, 102.6, false));
    await look(36, 45, at(base, 36, 102.4, 104.4, 102.3, 102.5, false));
    past = [...past, at(base, 36, 102.4, 104.4, 102.3, 102.45)];
    await look(37, 3, at(base, 37, 102.45, 102.5, 102.4, 102.4, false), true);
    await look(37, 25, at(base, 37, 102.45, 102.5, 101.9, 102, false));
    past = [...past, at(base, 37, 102.45, 102.5, 101.9, 102)];
    await look(38, 3, at(base, 38, 102, 102.1, 102, 102.05, false), true);
    return { opened, closed: (await accounts()).map((a) => a.trades()) };
  }
  function allTheSame({ opened, closed }: Awaited<ReturnType<typeof trade>>) {
    expect(opened.map((p) => p.length)).toEqual(USERS.map(() => 1));
    expect(new Set(opened.map(([p]) => p.entry)).size).toBe(1);
    expect(opened[0][0].entry).toBeGreaterThan(101.3); // the price had moved: not the candle's open
    expect(closed.map((t) => t.length)).toEqual(USERS.map(() => 1));
    expect(new Set(closed.map(([t]) => `${t.entry} ${t.exit} ${t.reason}`)).size).toBe(1);
    expect(closed[0][0].reason).toBe("trailing_stop");
    const r = closed.map(([t]) => t.pnl / t.quantity);
    for (const x of r) expect(x).toBeCloseTo(r[0], 9);
    expect(closed[6][0].quantity).toBeGreaterThan(closed[0][0].quantity * 5); // each its own size
  }

  it("gives them one entry, one exit and one result", async () => {
    allTheSame(await trade("EURUSD", async () => undefined));
  });

  // (On another market: the setups of the first are traded already.)
  it("also when an open page ran one of them a moment before", async () => {
    allTheSame(await trade("GBPUSD", () => db.asUser("four", () => bot.tick(true, "1m"))));
  });

  it("also when the page of one stays open all the way, and another is on two timeframes", async () => {
    await db.asUser("five", async () => settings.saveSettings({ ...(await settings.loadSettings()), timeframes: ["1m", "5m"] }));
    allTheSame(await watched("PAXGUSD"));
  });

  it("asks the price service once for a market, not once for every account", async () => {
    const base = Math.floor(Date.now() / MIN) * MIN - 60 * MIN;
    feeds.EURUSD = [...chart(base, 33), at(base, 34, 102.2, 102.2, 102.2, 102.2, false)];
    await clocked(base + 34 * MIN + 3_000, () => bot.tickScheduled());
    const before = calls;
    await clocked(base + 34 * MIN + 50_000, () => bot.tickScheduled());
    const markets = bot.scanList(await db.asUser("one", () => settings.loadSettings())).length;
    expect(calls - before).toBeLessThanOrEqual(markets * 2); // its candles, and a market without any asked again
  });
});

describe("samePrices", () => {
  const candle = (i: number, close: number): Candle => at(0, i, 1, 9, 0, close);
  function service(older = true) {
    const asked: string[] = [];
    let fail = 0;
    const src: MarketSource = {
      name: "oanda", label: "S", markets: () => ["EURUSD"], older,
      candles: async (_s, _i, count, before) => {
        asked.push(`${count}${before ? ` before ${before / MIN}` : ""}`);
        await new Promise((done) => setTimeout(done, 1));
        if (fail-- > 0) throw new Error("down");
        const end = before ? before / MIN : 100;
        return Array.from({ length: Math.min(count, end) }, (_, k) => candle(end - Math.min(count, end) + k, asked.length));
      },
      ticker: async (symbol) => ({ symbol, price: 1, high: 0, low: 0, changePct: 0 }),
    };
    return { src, asked, failNext: (n: number) => { fail = n; } };
  }

  it("reads once for all who ask, also at the same moment", async () => {
    const { src, asked } = service();
    await withSharedPrices(async () => {
      const got = await Promise.all([2, 5, 3].map((n) => samePrices(src).candles("EURUSD", "1m", n)));
      expect(got.map((c) => c.length)).toEqual([2, 5, 3]);
      expect(new Set(got.map((c) => c.at(-1)!.close)).size).toBe(1);
      expect(samePrices(src).readAt("EURUSD", "1m")).toBeGreaterThan(0);
      expect(samePrices(src).readAt("EURUSD", "5m")).toBe(0);
    });
    expect(asked).toEqual(["10"]);
  });

  it("adds older candles for who needs more, and leaves the newest as they were", async () => {
    const { src, asked } = service();
    await withSharedPrices(async () => {
      const few = await samePrices(src).candles("EURUSD", "1m", 3);
      const more = await samePrices(src).candles("EURUSD", "1m", 40);
      expect(more).toHaveLength(40);
      expect(more.slice(-3)).toEqual(few);
      expect(more.map((c) => c.openTime / MIN)).toEqual(Array.from({ length: 40 }, (_, k) => 60 + k));
    });
    expect(asked).toEqual(["10", "30 before 90"]);
  });

  it("does not keep a failure, nor anything after the run", async () => {
    const { src, asked, failNext } = service();
    failNext(1);
    await withSharedPrices(async () => {
      await expect(samePrices(src).candles("EURUSD", "1m", 3)).rejects.toThrow("down");
      expect(await samePrices(src).candles("EURUSD", "1m", 3)).toHaveLength(3);
    });
    await withSharedPrices(() => samePrices(src).candles("EURUSD", "1m", 3));
    await samePrices(src).candles("EURUSD", "1m", 3); // outside a run: the service itself
    await samePrices(src).candles("EURUSD", "1m", 3);
    expect(asked).toEqual(["10", "10", "10", "3", "3"]);
  });
});

it("knows a scheduler by its last run", async () => {
  expect(sharedLately()).toBe(false); // none: a page weighs its account's trades itself
  await withSharedPrices(async () => expect(sharedLately()).toBe(true));
  expect(sharedLately()).toBe(true);
  expect(sharedLately(Date.now() + 200_000)).toBe(false);
});

describe("sameEntry", () => {
  const fits = (x: number) => x > 1 && x < 2;
  it("is the first account's price for a minute, where it can be this account's entry", () => {
    expect(sameEntry("a", 1.5, fits, 1_000)).toBe(1.5);
    expect(sameEntry("a", 1.6, fits, 8_000)).toBe(1.5);
    expect(sameEntry("b", 1.6, fits, 8_000)).toBe(1.6); // another entry
    expect(sameEntry("a", 1.7, (x) => x > 1.55, 9_000)).toBe(1.7); // its own stop is beyond that price
    expect(sameEntry("a", 1.8, fits, 62_000)).toBe(1.8); // too long after
    expect(sameEntry("c", 2.5, fits, 62_000)).toBe(2.5); // no entry at all: not kept for the others
    expect(sameEntry("c", 1.4, fits, 62_000)).toBe(1.4);
  });
});
