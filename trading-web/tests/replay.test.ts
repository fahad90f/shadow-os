// SPDX-License-Identifier: GPL-3.0-or-later
// Bar replay. What the strategy saw at a past moment (lib/replay.ts,
// /api/replay) must be exactly what it would have seen then: nothing of the
// candles after it. And the page's session (components/replay.ts): the start,
// the steps, playing, several timeframes at one moment, the last session.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { candlesAfter, closedBy, firstCandles, joinTrades, pointAt, randomCandle, ReplaySession, setupsThen, speedText, tradesThen, type ReplayChart } from "@/components/replay";
import type { Candle, MarketSource } from "@/lib/market/types";
import type { PositionView, ReplayTrade, TradeView } from "@/lib/view";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-replay-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
delete process.env.OANDA_TOKEN;
process.env.MARKET_SOURCE = "demo";

const MIN = 60_000, STEP = 5 * MIN;
const NOW = Math.floor(Date.now() / STEP) * STEP + MIN;
// A market that swings on several scales, the same each time: it makes every kind of setup.
let seed = 7;
const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const COUNT = 3000;
const feed: Candle[] = [];
for (let i = 0, last = 4000; i < COUNT; i++) {
  const open = last, close = open + (random() - 0.5) * 6 + Math.sin(i / 9) * 1.2 + Math.sin(i / 47) * 0.8;
  feed.push({ openTime: NOW - MIN - (COUNT - 1 - i) * STEP, open, high: Math.max(open, close) + random() * 2, low: Math.min(open, close) - random() * 2, close, volume: 10, closed: i < COUNT - 1 });
  last = close;
}
let pages: number[] = [];
const source: MarketSource = {
  name: "demo", label: "Scripted", page: 1000, older: true, markets: () => ["XAUUSD", "EURUSD"],
  candles: async (_s, _i, count, before) => { pages.push(count); return feed.filter((c) => !before || c.openTime < before).slice(-Math.min(count, 1000)); },
  ticker: async (symbol) => ({ symbol, price: 4001, high: 4010, low: 3990, changePct: 0.2 }),
};

beforeAll(async () => {
  (await import("@/lib/market")).setTestSource(source);
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("what the strategy saw then", () => {
  const settings = async (strategy: "sbt" | "qml") => ({ ...(await (await import("@/lib/settings")).loadSettings()), symbol: "XAUUSD", interval: "5m", strategy });

  for (const strategy of ["sbt", "qml"] as const) {
    it(`${strategy}: at every candle, the same as when the later candles did not exist yet`, async () => {
      const { readReplay } = await import("@/lib/replay");
      const s = await settings(strategy);
      const closed = feed.filter((c) => c.closed);
      const at = closed[2400].openTime + STEP;
      const { points: whole, trades } = readReplay(s, closed, at);
      expect(whole.length).toBeGreaterThan(10);
      expect(whole[0].at).toBe(at);
      let drawn = 0;
      for (let i = 2400; i < closed.length; i += 23) {
        const then = closed[i].openTime + STEP;
        const run = readReplay(s, closed.slice(0, i + 1), then), alone = run.points; // the run that ended with this candle
        expect(alone.length).toBe(1);
        // The setups entered by then, as the chart draws them: none of what came of them later.
        const shown = closed.slice(1500, i + 1);
        expect(setupsThen(trades, shown, STEP)).toEqual(setupsThen(run.trades, shown, STEP));
        const seen = pointAt(whole, then)!;
        const plain = (p: typeof seen) => ({ sbt: p.sbt && { ...p.sbt, updated: 0 }, qml: p.qml, plan: p.plan });
        expect(plain(seen)).toEqual(plain(alone[0]));
        if (seen.sbt || seen.qml) drawn++;
        expect(seen.sbt?.entryTime ?? 0).toBeLessThanOrEqual(then);
      }
      expect(drawn).toBeGreaterThan(5);
    });

    it(`${strategy}: every setup that became a trade, with its entry, stop, target and end`, async () => {
      const { readReplay } = await import("@/lib/replay");
      const closed = feed.filter((c) => c.closed);
      const at = closed[2000].openTime + STEP;
      const { points, trades } = readReplay(await settings(strategy), closed, at);
      expect(trades.length).toBeGreaterThan(strategy === "qml" ? 3 : 20); // the QML model trades rarely
      expect(trades.some((t) => t.entryTime < at) && trades.some((t) => t.entryTime >= at)).toBe(true); // also those before the start
      expect(new Set(trades.map((t) => t.id)).size).toBe(trades.length);
      expect(new Set(trades.map((t) => t.result)).size).toBeGreaterThan(1);
      for (const t of trades) {
        const i = closed.findIndex((c) => c.openTime === t.entryTime);
        expect(i).toBeGreaterThanOrEqual(0);
        expect(t.entry).toBe(closed[i].open);
        expect(t.side === "buy" ? t.stop < t.entry && t.entry < t.target : t.target < t.entry && t.entry < t.stop).toBe(true);
        // The candle that ended it is the first that reached its stop or target.
        const hit = (c: Candle) => (t.side === "buy" ? c.low <= t.stop || c.high >= t.target : c.high >= t.stop || c.low <= t.target);
        const last = closed.slice(i).find(hit);
        if (t.result) expect(t.end).toBe(last!.openTime);
        else expect([last, t.end]).toEqual([undefined, closed.at(-1)!.openTime + STEP]);
      }
      // Every setup the chart showed as entered is one of them.
      for (const { sbt } of points) if (sbt?.status === "entered") expect(trades.some((t) => t.id === sbt.id && t.entry === sbt.entry && t.stop === sbt.stop)).toBe(true);
      // The planned stop stands beyond the planned entry while a setup waits, and is gone after it.
      const planned = points.filter((p) => p.plan);
      expect(planned.length).toBeGreaterThan(3);
      for (const p of planned) {
        expect(p.sbt ? p.sbt.direction === "bullish" : p.qml!.bullish).toBe(p.plan!.stop < p.plan!.entry);
        expect(["armed", "triggered", "waiting"]).toContain(p.sbt?.status ?? p.qml!.status);
      }
    });
  }

  it("the route: from the moment on, in steps the chart can go on from; refuses what is not offered or not past", async () => {
    const { GET } = await import("@/app/api/replay/route");
    const ask = async (query: string) => { const r = await GET(new Request(`http://x/trading/api/replay?${query}`)); return { status: r.status, body: await r.json() }; };
    const at = feed[COUNT - 900].openTime;
    pages = [];
    const one = await ask(`symbol=XAUUSD&interval=5m&at=${at}`);
    expect(one.status).toBe(200);
    expect(one.body.until).toBe(at + 500 * STEP);
    expect(one.body.points[0].at).toBe(at);
    expect(one.body.points.every((p: { at: number }) => p.at >= at && p.at <= one.body.until)).toBe(true);
    expect(pages.length).toBeGreaterThan(1); // thousands of candles before it, page by page
    const two = await ask(`symbol=XAUUSD&interval=5m&at=${one.body.until}`);
    expect(two.body.until).toBeLessThanOrEqual(Date.now());
    const plain = (p: { sbt: object | null; qml: unknown }) => ({ sbt: p.sbt && { ...p.sbt, updated: 0 }, qml: p.qml });
    expect(plain(two.body.points[0])).toEqual(plain(pointAt(one.body.points, one.body.until)!)); // the two answers join
    expect(one.body.trades.some((t: ReplayTrade) => t.entryTime < at)).toBe(true);
    const joined = joinTrades(one.body.trades, two.body.trades, one.body.until);
    expect(new Set(joined.map((t) => t.id)).size).toBe(joined.length);
    expect(joined.length).toBeGreaterThan(one.body.trades.length);
    const all = feed.filter((c) => c.closed).slice(-1500);
    expect(setupsThen(joined, all, STEP)).toEqual(setupsThen(two.body.trades, all, STEP)); // one still open at the seam ends as it did
    expect((await ask(`symbol=DOGEUSD&interval=5m&at=${at}`)).status).toBe(400);
    expect((await ask(`symbol=XAUUSD&interval=7m&at=${at}`)).status).toBe(400);
    expect((await ask(`symbol=XAUUSD&interval=5m&at=${Date.now() + 60 * MIN}`)).status).toBe(400);
    expect((await ask("symbol=XAUUSD&interval=5m")).status).toBe(400);
  });
});

describe("the candles of a replay", () => {
  const bar = (openTime: number, closed = true): Candle => ({ openTime, open: 1, high: 1, low: 1, close: 1, volume: 1, closed });

  it("shows those that had closed by then, never the one still forming", () => {
    const list = [bar(0), bar(STEP), bar(2 * STEP), bar(3 * STEP, false)];
    expect(closedBy(list, 0, STEP)).toEqual([]);
    expect(closedBy(list, STEP, STEP).length).toBe(1);
    expect(closedBy(list, 3 * STEP - 1, STEP).length).toBe(2);
    expect(closedBy(list, Infinity, STEP).length).toBe(3);
  });

  it("reads on past a weekend without a hole, and stops at now", async () => {
    const start = Date.UTC(2026, 9, 2, 20), monday = Date.UTC(2026, 9, 4, 21); // Friday evening, Sunday night
    const all = [...Array.from({ length: 12 }, (_, i) => bar(start + i * MIN)), ...Array.from({ length: 5000 }, (_, i) => bar(monday + i * MIN))];
    const read = vi.fn(async (count: number, before: number) => all.filter((c) => c.openTime < before).slice(-count));
    const fresh = await candlesAfter(read, all[11], MIN, monday + 5000 * MIN);
    expect(fresh[0].openTime).toBe(monday);
    expect(await candlesAfter(read, all[5], MIN, monday + 5000 * MIN).then((l) => l[0].openTime)).toBe(all[6].openTime);
    expect(await candlesAfter(read, all.at(-1)!, MIN, monday + 5000 * MIN)).toEqual([]);
  });

  it("finds the first day there is", async () => {
    const first = Date.UTC(2019, 4, 6, 10), hour = 60 * MIN;
    const read = async (count: number, before: number) => {
      const end = Math.floor((before - 1 - first) / hour); // the last candle opened before it
      return end < 0 ? [] : Array.from({ length: Math.min(count, end + 1) }, (_, i) => bar(first + (end - Math.min(count, end + 1) + 1 + i) * hour));
    };
    expect((await firstCandles(read, hour, Date.UTC(2026, 11, 28)))[0].openTime).toBe(first);
  });

  it("a random start leaves candles before it and after it", () => {
    const list = Array.from({ length: 1000 }, (_, i) => bar(i * STEP));
    for (const r of [0, 0.3, 0.999999]) {
      const i = randomCandle(list, r)!.openTime / STEP;
      expect(i).toBeGreaterThanOrEqual(200);
      expect(i).toBeLessThan(900);
    }
    expect(randomCandle([], 0.5)).toBeNull();
    expect(randomCandle([bar(0)], 0.9)!.openTime).toBe(0);
  });

  it("a setup shows from its entry candle on, and its end only once that candle is shown", () => {
    const hlc = (i: number, high: number, low: number): Candle => ({ openTime: i * STEP, open: 100, high, low, close: 100, volume: 1, closed: true });
    const list = [hlc(0, 101, 99), hlc(1, 101, 99), hlc(2, 104, 99), hlc(3, 111, 99), hlc(4, 101, 94)];
    const t: ReplayTrade = { id: "a", side: "buy", model: "1", entryTime: STEP, entry: 100, stop: 95, target: 110, result: "target", end: 3 * STEP };
    const at = (n: number, x: ReplayTrade = t) => setupsThen([x], list.slice(0, n), STEP)[0];
    expect(at(1)).toBeUndefined();
    expect(at(2)).toMatchObject({ result: "", end: 2 * STEP });
    expect(at(3)).toMatchObject({ result: "", end: 3 * STEP });
    expect(at(4)).toMatchObject({ result: "target", end: 3 * STEP });
    expect(setupsThen([t], list.slice(2), STEP)).toEqual([]); // its entry candle is not on the chart
    expect(setupsThen([t], [], STEP)).toEqual([]);
    // Still open when the answer ended: the candles after it say how it ended, the stop first.
    const open: ReplayTrade = { ...t, target: 120, result: "", end: 3 * STEP };
    expect(at(4, open)).toMatchObject({ result: "", end: 4 * STEP });
    expect(at(5, open)).toMatchObject({ result: "stopped", end: 4 * STEP });
    expect(setupsThen([{ ...open, side: "sell", stop: 104, target: 94, end: 2 * STEP }], list, STEP)[0]).toMatchObject({ result: "stopped", end: 2 * STEP });
  });

  it("trades as they stood then: closed, open at the first stop, or not there yet", () => {
    const t = (id: number, openedAt: number, closedAt: number) => ({ id, symbol: "XAUUSD", interval: "5m", side: "buy", entry: 100, exit: 110, stop: 104, firstStop: 98, takeProfit: 110, openedAt, closedAt, model: "2", qml: null }) as unknown as TradeView;
    const p = { ...t(9, 50, 0), stop: 100, locked: null, breakEven: { pct: 50, price: 105, reached: true }, trail: null } as unknown as PositionView;
    const then = tradesThen([t(1, 10, 20), t(2, 30, 60), t(3, 70, 80)], [p], 55);
    expect(then.trades.map((x) => x.id)).toEqual([1]);
    expect(then.positions.map((x) => [x.id, x.stop])).toEqual([[2, 98], [9, 98]]); // not the stop it reached later
    expect(then.positions.every((x) => x.breakEven === null && x.trail === null)).toBe(true);
    expect(tradesThen([], [p], 40).positions).toEqual([]);
  });
});

describe("the page's replay session", () => {
  const chart = (step: number, end = 1000 * MIN): ReplayChart => ({ symbol: "XAUUSD", step, next: (at) => { const next = (Math.floor(at / step) + 1) * step; return next > end ? "end" : next; } });
  const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } }; };

  it("opens to choose a start, steps by the smallest timeframe, and one chart can replay alone", () => {
    const s = new ReplaySession();
    s.join("5m", chart(5 * MIN));
    s.join("15m", chart(15 * MIN));
    s.open("15m");
    expect(s.get()).toMatchObject({ on: true, picking: true, at: 0 });
    expect(s.forward()).toBe(false); // nothing chosen yet
    s.play();
    expect(s.get().playing).toBe(false);
    s.start(30 * MIN);
    expect(s.get().picking).toBe(false);
    s.forward();
    expect(s.get().at).toBe(35 * MIN);
    s.setAll(false);
    expect([s.takesPart("15m"), s.takesPart("5m")]).toEqual([true, false]);
    s.forward();
    expect(s.get().at).toBe(45 * MIN);
    s.live();
    expect(s.get()).toMatchObject({ on: true, at: 0, picking: false });
    s.close();
    expect(s.get().on).toBe(false);
  });

  it("plays at the speed chosen, also when it is changed while playing, pauses, and stops at the newest candle", () => {
    vi.useFakeTimers();
    try {
      const s = new ReplaySession();
      s.join("5m", chart(5 * MIN, 100 * MIN));
      s.open("5m");
      s.start(5 * MIN);
      s.play();
      vi.advanceTimersByTime(3000);
      expect(s.get().at).toBe(20 * MIN);
      s.setSpeed(10);
      vi.advanceTimersByTime(500);
      expect(s.get().at).toBe(45 * MIN);
      s.play();
      vi.advanceTimersByTime(5000);
      expect(s.get()).toMatchObject({ playing: false, at: 45 * MIN });
      s.play();
      vi.advanceTimersByTime(5000);
      expect(s.get()).toMatchObject({ playing: false, at: 100 * MIN, note: "This is the newest closed candle." });
      s.pick(); // choosing again pauses it
      expect(s.get()).toMatchObject({ picking: true, at: 100 * MIN });
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits while candles are being read, goes on at another timeframe, and closes when the page is left", () => {
    vi.useFakeTimers();
    try {
      const s = new ReplaySession();
      let loading = true;
      const leave = s.join("5m", { ...chart(5 * MIN), next: (at) => (loading ? "loading" : at + 5 * MIN) });
      s.open("5m");
      s.start(5 * MIN);
      s.play();
      vi.advanceTimersByTime(3000);
      expect(s.get()).toMatchObject({ playing: true, at: 5 * MIN });
      loading = false;
      vi.advanceTimersByTime(1000);
      expect(s.get().at).toBe(10 * MIN);
      leave();
      const left = s.join("15m", chart(15 * MIN));
      vi.advanceTimersByTime(1000);
      expect(s.get()).toMatchObject({ on: true, at: 15 * MIN });
      expect(s.owner()).toBe("15m");
      left();
      vi.advanceTimersByTime(1500);
      expect(s.get()).toMatchObject({ on: false, playing: false, at: 0 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the last session of a market, and does not trip over a broken one", () => {
    const store = memory();
    const s = new ReplaySession(store);
    s.join("5m", chart(5 * MIN));
    s.open("5m");
    s.setSpeed(3);
    s.start(5 * MIN);
    s.forward();
    s.close();
    expect(new ReplaySession(store).saved("XAUUSD")).toEqual({ symbol: "XAUUSD", at: 10 * MIN, speed: 3, all: true });
    expect(new ReplaySession(store).saved("EURUSD")).toBeNull();
    store.setItem("st_replay", "{broken");
    expect(new ReplaySession(store).saved("XAUUSD")).toBeNull();
    store.setItem("st_replay", JSON.stringify({ symbol: "XAUUSD", at: "x", speed: 99 }));
    expect(new ReplaySession(store).saved("XAUUSD")).toBeNull();
    expect(new ReplaySession(null).saved("XAUUSD")).toBeNull();
  });

  it("says a speed in words", () => {
    expect([speedText(10), speedText(1), speedText(0.3)]).toEqual(["10 candles a second", "1 candle a second", "1 candle in 3 seconds"]);
  });
});
