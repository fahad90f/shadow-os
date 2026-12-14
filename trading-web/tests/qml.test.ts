// SPDX-License-Identifier: GPL-3.0-or-later
// The Quasimodo level (lib/qml.ts) and the rule that an SBT setup is not traded
// when an opposite QML lies inside its zone.
import { describe, expect, it } from "vitest";
import type { Candle } from "@/lib/market/types";
import { blockingQml, findQmls, swings } from "@/lib/qml";

const STEP = 60_000;
// Candles that walk from point to point, 2 a candle: each opens at the last close.
function walk(points: number[], step = 2, t0 = 0): Candle[] {
  const prices: number[] = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const from = points[i - 1], to = points[i];
    const n = Math.max(1, Math.round(Math.abs(to - from) / step));
    for (let j = 1; j <= n; j++) prices.push(from + ((to - from) * j) / n);
  }
  const out: Candle[] = [];
  for (let i = 1; i < prices.length; i++) {
    const open = prices[i - 1], close = prices[i];
    out.push({ openTime: t0 + (i - 1) * STEP, open, close, high: Math.max(open, close), low: Math.min(open, close), volume: 1, closed: true });
  }
  return out;
}

// A bearish QM: high 110 (left shoulder), low 100, higher high 115 (head), lower low 95.
const bearish = () => walk([100, 110, 100, 115, 95, 104]);
// A bullish QM: low 100 (left shoulder), high 110, lower low 95 (head), higher high 115.
const bullish = () => walk([110, 100, 110, 95, 115, 106]);
const after = (c: Candle[]) => c[c.length - 1].openTime + STEP; // an entry on the next candle

describe("the QM pattern", () => {
  it("finds the swing highs and lows", () => {
    const s = swings(bearish(), 2).map((x) => [x.high ? "H" : "L", x.price]);
    expect(s).toEqual([["H", 110], ["L", 100], ["H", 115], ["L", 95]]);
  });
  it("finds a bearish QM, its QML at the left shoulder's high", () => {
    const [q] = findQmls(bearish(), 2);
    expect(q).toMatchObject({ bullish: false, level: 110, head: 115, ended: Infinity });
  });
  it("finds a bullish QM, its QML at the left shoulder's low", () => {
    const [q] = findQmls(bullish(), 2);
    expect(q).toMatchObject({ bullish: true, level: 100, head: 95, ended: Infinity });
  });
  it("is no QM without the higher high and the lower low", () => {
    expect(findQmls(walk([100, 110, 100, 108, 95, 104]), 2)).toEqual([]); // a lower high
    expect(findQmls(walk([100, 110, 100, 115, 102, 108]), 2)).toEqual([]); // a higher low
  });
});

describe("no trade at an opposite QML", () => {
  it("stops a BUY whose zone holds a bearish QML", () => {
    const c = bearish();
    const q = blockingQml(c, 2, { direction: "bullish", zoneTop: 111, zoneBottom: 109, entryTime: after(c) });
    expect(q?.level).toBe(110);
  });
  it("leaves a SELL alone at a bearish QML (the same side), and a BUY whose zone does not hold it", () => {
    const c = bearish();
    expect(blockingQml(c, 2, { direction: "bearish", zoneTop: 111, zoneBottom: 109, entryTime: after(c) })).toBeNull();
    expect(blockingQml(c, 2, { direction: "bullish", zoneTop: 105, zoneBottom: 101, entryTime: after(c) })).toBeNull();
  });
  it("stops a SELL whose zone holds a bullish QML", () => {
    const c = bullish();
    expect(blockingQml(c, 2, { direction: "bearish", zoneTop: 101, zoneBottom: 99, entryTime: after(c) })?.level).toBe(100);
    expect(blockingQml(c, 2, { direction: "bullish", zoneTop: 101, zoneBottom: 99, entryTime: after(c) })).toBeNull();
  });
  it("counts a QML only from when it is known, and until a close beyond its head", () => {
    const c = bearish();
    const [q] = findQmls(c, 2);
    // An entry before the lower low was known: no QML yet.
    expect(blockingQml(c, 2, { direction: "bullish", zoneTop: 111, zoneBottom: 109, entryTime: c[q.known].openTime })).toBeNull();
    // A close above the head (115) before the entry ends it.
    const ended = [...c, ...walk([104, 118, 110], 2, after(c)).slice(0)];
    expect(blockingQml(ended, 2, { direction: "bullish", zoneTop: 111, zoneBottom: 109, entryTime: after(ended) })).toBeNull();
  });
});

describe("the bot's check", () => {
  it("names the QML, and says nothing when the rule is off", async () => {
    const { qmlAgainst } = await import("@/lib/bot");
    const c = bearish();
    const setup = { direction: "bullish", zoneTop: 111, zoneBottom: 109, entryTime: after(c) } as Parameters<typeof qmlAgainst>[0];
    const on = { sbt: { qml_filter: true, swing_strength: 2 } } as Parameters<typeof qmlAgainst>[1];
    const off = { sbt: { qml_filter: false, swing_strength: 2 } } as Parameters<typeof qmlAgainst>[1];
    expect(qmlAgainst(setup, on, c)).toMatch(/^a bearish QML \(a sell level\) at 110 \(left shoulder .*, head 115\) lies inside the zone, against this buy$/);
    expect(qmlAgainst(setup, off, c)).toBe("");
  });
});
