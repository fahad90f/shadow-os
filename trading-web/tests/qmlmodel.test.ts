// SPDX-License-Identifier: GPL-3.0-or-later
// The QML model (lib/qmlmodel.ts): the momentum structure shift, the breaker
// block / QML / double top aligned with the Fib golden zone, the correction
// candle that closes there, and the entry at the next candle.
import { describe, expect, it } from "vitest";
import type { Candle } from "@/lib/market/types";
import { atrSeries, externalSwings, findQmlSetups } from "@/lib/qmlmodel";
import { swings } from "@/lib/qml";

const STEP = 300_000;
// Candles that walk from point to point, about 'step' a candle: each opens at the last close.
function walk(points: number[], step = 2): Candle[] {
  const prices: number[] = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const from = points[i - 1], to = points[i];
    const k = Math.max(1, Math.round(Math.abs(to - from) / step));
    for (let j = 1; j <= k; j++) prices.push(from + ((to - from) * j) / k);
  }
  return prices.slice(1).map((close, i) => {
    const open = prices[i];
    return { openTime: i * STEP, open, close, high: Math.max(open, close), low: Math.min(open, close), volume: 1, closed: true };
  });
}

// Your XAU/GBP 5m chart, roughly: an up-trend, the left shoulder 2890.5, the
// higher low 2885.8, a double top 2892.7 / 2892.4, the shift (a close below
// 2885.8), the low 2881.5, the pullback to 2887.5, then down.
const SELL = [2866, 2878, 2872, 2890.5, 2885.8, 2892.7, 2891.5, 2889.9, 2891, 2892.4, 2884, 2881.5, 2887.5, 2879];
const opts = { k: 2, bufferAtr: 0.25, maxWait: 200, step: STEP };

describe("the QML model", () => {
  it("sells at the next open after a bearish close below the breaker inside the Fib zone", () => {
    const c = walk(SELL);
    const q = findQmlSetups(c, opts).find((s) => !s.bullish && s.status === "entered")!;
    expect(q).toBeTruthy();
    // 1–2: the up-trend (the shoulder 2890.5 closed above the swing high 2878), the MSS below the higher low 2885.8.
    expect(q.head).toBeCloseTo(2892.7, 6);
    expect(q.shiftLevel).toBeCloseTo(2885.8, 6);
    expect(q.qml).toBeCloseTo(2890.5, 6); // the Quasimodo level: the left shoulder
    // 3: the breaker (the last down candle at the higher low) inside the 50 – 61.8 % retracement of 2892.7 → 2881.5.
    expect(q.golden!.bottom).toBeCloseTo(2887.1, 6);
    expect(q.golden!.top).toBeCloseTo(2881.5 + 0.618 * 11.2, 6);
    const breaker = q.zones.find((z) => z.kind === "breaker")!;
    expect(breaker.bottom).toBeCloseTo(2885.8, 6);
    expect(q.aligned).toMatchObject({ kinds: ["breaker"], bottom: q.golden!.bottom, top: breaker.top });
    // 4: the pullback reached it (2887.5), then a bearish candle closed below it: the entry is the next open.
    expect(q.touched).toBe(true);
    const trigger = c.find((x) => x.openTime === q.triggerTime)!;
    expect(trigger.close).toBeLessThan(trigger.open);
    expect(trigger.close).toBeLessThan(q.aligned!.bottom);
    expect(trigger.close).toBeCloseTo(2885.375, 6);
    expect(q.entryTime).toBe(q.triggerTime + STEP);
    expect(q.entry).toBeCloseTo(2885.375, 6);
    // 5: the stop above the highest high (plus the buffer), the target the impulse low.
    expect(q.stop).toBeGreaterThan(2892.7);
    expect(q.stop).toBeLessThan(2894);
    expect(q.target).toBeCloseTo(2881.5, 6);
  });

  it("buys in the mirror image: stop below the lowest low, target the impulse high", () => {
    const c = walk(SELL.map((p) => 5000 - p));
    const q = findQmlSetups(c, opts).find((s) => s.bullish && s.status === "entered")!;
    expect(q).toBeTruthy();
    expect(q.head).toBeCloseTo(5000 - 2892.7, 6);
    expect(q.stop).toBeLessThan(q.head);
    expect(q.target).toBeCloseTo(5000 - 2881.5, 6);
    expect(c.find((x) => x.openTime === q.triggerTime)!.close).toBeGreaterThan(q.aligned!.top); // a bullish close above the zone
  });

  it("does not trade a pullback that does not reach the breaker / Fib zone", () => {
    const c = walk([2866, 2878, 2872, 2890.5, 2885.8, 2892.7, 2891.5, 2889.9, 2891, 2892.4, 2884, 2881.5, 2885, 2879]);
    expect(findQmlSetups(c, opts).filter((q) => !q.bullish && q.status === "entered")).toEqual([]);
  });

  it("does not sell while the pullback is still in the zone: it waits for the close below it", () => {
    const c = walk(SELL.slice(0, 13)); // ends at the touch, 2887.5 (a bullish candle)
    const q = findQmlSetups(c, opts).find((s) => !s.bullish && s.head > 2892)!;
    expect(q.status).toBe("waiting");
    expect(q.touched).toBe(true);
  });

  it("ends when a candle closes above the highest high", () => {
    // From the low, one candle straight up to a close above the top (2892.7).
    const c = walk(SELL.slice(0, 12));
    const last = c[c.length - 1];
    c.push({ openTime: last.openTime + STEP, open: last.close, close: 2894, high: 2894.5, low: last.close, volume: 1, closed: true });
    for (let i = 1; i <= 6; i++) c.push({ openTime: last.openTime + (i + 1) * STEP, open: 2894 - i, close: 2893 - i, high: 2894 - i, low: 2893 - i, volume: 1, closed: true });
    const sells = findQmlSetups(c, opts).filter((q) => !q.bullish && q.head > 2892);
    expect(sells.some((q) => q.status === "entered")).toBe(false);
    expect(sells.some((q) => q.status === "invalidated")).toBe(true);
  });

  it("decides nothing on the candle still forming", () => {
    const c = walk(SELL);
    const q = findQmlSetups(c, opts).find((s) => !s.bullish && s.status === "entered")!;
    const upTo = c.findIndex((x) => x.openTime === q.triggerTime);
    const forming = c.slice(0, upTo + 1).map((x, i) => (i === upTo ? { ...x, closed: false } : x));
    expect(findQmlSetups(forming, opts).some((s) => s.id === q.id && s.status === "entered")).toBe(false);
  });
});

describe("the external structure", () => {
  it("takes a leg's high only after a real pullback; a dip inside the leg is internal and not a point", () => {
    // Up 100 → 110, a shallow dip to 109.1 that never closes below the 110 candle's low (internal), on up to 119,
    // a real pullback to 113 (a close below the 119 candle's low, more than 1 ATR deep), then up again.
    const closes = [100, 102, 104, 106, 108, 110, 109.7, 109.4, 109.1, 111, 113, 115, 117, 119, 117, 115, 113, 115, 117, 119, 121, 123];
    const c: Candle[] = closes.slice(1).map((close, i) => {
      const open = closes[i];
      return { openTime: i * STEP, open, close, high: Math.max(open, close), low: Math.min(open, close), volume: 1, closed: true };
    });
    const ext = externalSwings(c, c.length, 1, atrSeries(c)).map((s) => `${s.high ? "H" : "L"}${s.price}`);
    expect(ext).toEqual(["L100", "H119", "L113"]);
    // The 2-candle swings (internal structure) would have taken the dip.
    const internal = swings(c, 2).map((s) => `${s.high ? "H" : "L"}${s.price}`);
    expect(internal).toContain("H110");
    expect(internal).toContain("L109.1");
  });
});
