// SPDX-License-Identifier: GPL-3.0-or-later
// The price history the strategy reads (lib/history.ts): at least 5,000
// candles where the price service has them, always from the same first candle
// (kept in the database), so that every run and every server instance finds
// the same structure; a server instance asks only for the newest candles.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Candle, MarketSource } from "@/lib/market/types";
import { longRun } from "./fixtures/sbt-charts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-history-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");

// One-minute candles; series[upTo] is the one forming now.
const series: Candle[] = longRun(20000).map((c) => ({ ...c, volume: 100, closed: true }));
let upTo = 0;
let asked: { count: number; before?: number }[] = [];
const clock = () => series[upTo].openTime + 5_000; // five seconds into the forming candle

function scripted(page: number | undefined, older: boolean): MarketSource {
  return {
    name: "demo", label: "Scripted", page, older,
    markets: () => ["XAUUSD"],
    candles: async (_symbol, _interval, count, beforeMs) => {
      if (!(count >= 1)) throw new Error(`asked for ${count} candles`);
      asked.push({ count, before: beforeMs });
      const f = series[upTo];
      const now = [...series.slice(0, upTo), { ...f, closed: false, high: f.open, low: f.open, close: f.open }];
      const have = beforeMs ? now.filter((c) => c.openTime < beforeMs) : now;
      return have.slice(-Math.min(count, page ?? count));
    },
    ticker: async (symbol) => ({ symbol, price: 0, high: 0, low: 0, changePct: 0 }),
  };
}

let h: typeof import("@/lib/history");
let db: typeof import("@/lib/db");

beforeAll(async () => {
  h = await import("@/lib/history");
  db = await import("@/lib/db");
});
beforeEach(() => {
  h.forgetHistory();
  asked = [];
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const at = (i: number) => series[i].openTime;

describe("the newest candles joined to those kept", () => {
  const old = series.slice(100, 110);
  it("continues what is kept", () => {
    const fresh = [...series.slice(108, 112), { ...series[112], closed: false }];
    const all = h.joinCandles(old, fresh)!;
    expect(all.map((c) => c.openTime)).toEqual(series.slice(100, 113).map((c) => c.openTime));
    expect(all[all.length - 1].closed).toBe(false);
    // Nothing new: the same candles.
    expect(h.joinCandles(old, series.slice(107, 110))!.length).toBe(10);
  });
  it("is refused when candles may be missing in between", () => {
    expect(h.joinCandles(old, series.slice(111, 114))).toBeNull();
    expect(h.joinCandles(old, [])).toBeNull();
    expect(h.joinCandles([], series.slice(100, 104))).toBeNull();
  });
  it("is refused when a closed candle is not as it was", () => {
    const fresh = series.slice(108, 112).map((c) => ({ ...c }));
    fresh[1].close += 0.01;
    expect(h.joinCandles(old, fresh)).toBeNull();
    // A candle the new ones leave out in the middle of what is kept.
    expect(h.joinCandles(old, [series[107], series[109], series[110]])).toBeNull();
  });
});

describe("the history the strategy reads", () => {
  it("is at least 5,000 candles from a start that stays, and a server instance asks only for the newest", async () => {
    const src = scripted(5000, true);
    upTo = 9000;
    const first = await h.history(src, "LONG", "1m", clock());
    expect(first.length).toBe(h.HISTORY_MIN);
    expect(first[0].openTime).toBe(at(4001));
    expect(first[first.length - 1]).toMatchObject({ openTime: at(9000), closed: false });
    expect(asked).toEqual([{ count: 5000, before: undefined }]);
    expect(await db.getJson("bot:start:demo:LONG:1m", null)).toEqual({ time: at(4001), open: series[4001].open });

    // A minute later: the candles kept, and only the newest few asked for.
    asked = [];
    upTo = 9001;
    const second = await h.history(src, "LONG", "1m", clock());
    expect(asked).toEqual([{ count: 4, before: undefined }]);
    expect(second[0].openTime).toBe(at(4001)); // the same first candle
    expect(second.length).toBe(5001);
    expect(second[second.length - 2]).toMatchObject({ openTime: at(9000), closed: true, close: series[9000].close });
    expect(second[second.length - 1]).toMatchObject({ openTime: at(9001), closed: false });

    // A new server instance reads the same history: from the start kept, with an older page.
    h.forgetHistory();
    asked = [];
    const fresh = await h.history(src, "LONG", "1m", clock());
    expect(fresh).toEqual(second);
    expect(asked.map((a) => a.count)).toEqual([5000, 2050]);
    expect(asked[1].before).toBe(at(4002));
  });

  it("moves the start forward only when more than 7,000 candles follow it", async () => {
    const src = scripted(5000, true);
    upTo = 9000;
    await h.history(src, "MOVE", "1m", clock()); // the start: candle 4001
    // 400 candles at a time: 7,000 candles from the start at 11,000.
    for (upTo = 9400; upTo <= 10600; upTo += 400) {
      const got = await h.history(src, "MOVE", "1m", clock());
      expect(got[0].openTime).toBe(at(4001));
      expect(got.length).toBe(upTo - 4001 + 1);
    }
    upTo = 11000;
    expect((await h.history(src, "MOVE", "1m", clock())).length).toBe(h.HISTORY_MAX);
    upTo = 11001;
    const moved = await h.history(src, "MOVE", "1m", clock());
    expect(moved.length).toBe(h.HISTORY_MIN);
    expect(moved[0].openTime).toBe(at(6002));
    expect(await db.getJson("bot:start:demo:MOVE:1m", null)).toEqual({ time: at(6002), open: series[6002].open });
    // Every run so far asked only for the newest candles (the first one aside).
    expect(asked.filter((a) => a.count > 500).length).toBe(1);
    // A new instance, and the instance that had more: both from the new start.
    h.forgetHistory();
    expect((await h.history(src, "MOVE", "1m", clock()))[0].openTime).toBe(at(6002));
    upTo = 11002;
    const next = await h.history(src, "MOVE", "1m", clock());
    expect([next[0].openTime, next.length]).toEqual([at(6002), 5001]);
  });

  it("reads the whole history again after a long time away, or when a closed candle changed", async () => {
    const src = scripted(5000, true);
    upTo = 9000;
    await h.history(src, "AWAY", "1m", clock());
    // 600 candles later: more than a run asks for at once.
    asked = [];
    upTo = 9600;
    const later = await h.history(src, "AWAY", "1m", clock());
    expect(asked.map((a) => a.count)).toEqual([5000, 2050]);
    expect([later[0].openTime, later.length]).toEqual([at(4001), 5600]);
    // A closed candle the service now gives differently: nothing kept is trusted.
    asked = [];
    upTo = 9601;
    const was = series[9599].close;
    series[9599] = { ...series[9599], close: was + 0.001, high: Math.max(series[9599].high, was + 0.001) };
    try {
      const again = await h.history(src, "AWAY", "1m", clock());
      expect(asked.map((a) => a.count)).toEqual([4, 5000, 2050]);
      expect(again.find((c) => c.openTime === at(9599))!.close).toBe(was + 0.001);
      expect(again[0].openTime).toBe(at(4001));
    } finally {
      series[9599] = { ...series[9599], close: was };
    }
  });

  it("starts again 5,000 candles back when the start kept is too far behind", async () => {
    const src = scripted(5000, true);
    upTo = 2000;
    const early = await h.history(src, "FAR", "1m", clock());
    expect([early[0].openTime, early.length]).toEqual([at(0), 2001]); // all there is
    // Nobody ran the bot for 12,000 candles.
    h.forgetHistory();
    asked = [];
    upTo = 14000;
    const now = await h.history(src, "FAR", "1m", clock());
    expect(asked.map((a) => a.count)).toEqual([5000, 2050]); // never more than the most it keeps
    expect(now.length).toBe(h.HISTORY_MIN);
    expect(now[0].openTime).toBe(at(14000 - 4999));
  });

  it("keeps what a service with 720 candles and no older ones gives (Kraken)", async () => {
    const src = scripted(720, false);
    upTo = 9000;
    const first = await h.history(src, "SHORT", "1m", clock());
    expect([first[0].openTime, first.length]).toEqual([at(8281), 720]);
    // The instance keeps the candles it has seen: the history grows past 720.
    asked = [];
    for (upTo = 9001; upTo <= 9010; upTo++) await h.history(src, "SHORT", "1m", clock());
    upTo = 9010;
    const grown = await h.history(src, "SHORT", "1m", clock());
    expect([grown[0].openTime, grown.length]).toEqual([at(8281), 730]);
    expect(asked.every((a) => a.count <= 4 && a.before === undefined)).toBe(true);
    // A new instance has only the newest 720: the start is where they begin.
    h.forgetHistory();
    const fresh = await h.history(src, "SHORT", "1m", clock());
    expect([fresh[0].openTime, fresh.length]).toEqual([at(8291), 720]);
  });

  it("gives what there is when the service has little, and nothing when it has nothing", async () => {
    const src = scripted(5000, true);
    upTo = 50;
    const few = await h.history(src, "FEW", "1m", clock());
    expect(few.length).toBe(51);
    const none: MarketSource = { ...scripted(5000, true), candles: async () => [] };
    expect(await h.history(none, "NONE", "1m", clock())).toEqual([]);
    expect(await db.getJson("bot:start:demo:NONE:1m", null)).toBeNull();
  });
});
