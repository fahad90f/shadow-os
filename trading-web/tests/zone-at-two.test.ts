// SPDX-License-Identifier: GPL-3.0-or-later
// The area of 2 (Models 1, 7A, 7B and 10) is marked at point 2 (Settings →
// "Mark the area of 2 at point 2", the website's own, on by default; zoneAtTwo in
// lib/sbt): the last opposite candle at or before Level 2, and out to Level 2's
// own wick. The rule before it (off) took the lowest bearish (highest bullish)
// candle anywhere before the break, to that candle's own wick.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { sbtRules } from "@/lib/bot";
import { Engine, type Candle, type Event, type Setup } from "@/lib/sbt";
import { normalize, SBT_DEFAULTS, type SbtSettings } from "@/lib/settings";
import { all } from "./fixtures/sbt-charts";

const read = (file: string): Candle[] => fs.readFileSync(path.join(__dirname, file), "utf8").split("\n")
  .map((l) => l.trim().split(",")).filter((f) => f.length >= 5 && /^\d+$/.test(f[0]))
  .map((f) => ({ openTime: +f[0], open: +f[1], high: +f[2], low: +f[3], close: +f[4], volume: 1, closed: true }));
const flip = (v: Candle[], mid: number): Candle[] =>
  v.map((c) => ({ ...c, open: 2 * mid - c.open, high: 2 * mid - c.low, low: 2 * mid - c.high, close: 2 * mid - c.close }));
// With the MCOB as the last candle before the break (ob_extreme off), so that
// Model 1 has these structures: at the extreme candle they are Model 4's.
function run(symbol: string, v: readonly Candle[], o: Partial<SbtSettings> = {}): Event[] {
  const e = new Engine(sbtRules(normalize({ symbol, sbt: { ...SBT_DEFAULTS, ob_extreme: false, ...o } } as never)));
  e.setLive(true);
  return v.flatMap((c) => e.close(c).map((x) => ({ ...x, setup: { ...x.setup } })));
}
const day = (h: number, m: number) => Date.UTC(2026, 11, 31, h, m);
const of = (events: Event[], kind: string, model: number, two: number): Setup | undefined =>
  events.find((e) => e.kind === kind && e.setup.model === model && e.setup.level2.time === two)?.setup;
const box = (s: Setup | undefined) => s && [s.zoneBottom, s.zoneTop, new Date(s.zoneTime).toISOString().slice(11, 16)];
const AREA2 = [1, 71, 72, 10];

describe("the area of 2 at point 2", () => {
  it("is on in the website's settings, also for an account saved before it, and off in the engine alone", () => {
    expect(SBT_DEFAULTS.zone_at_two).toBe(true);
    expect(sbtRules(normalize({})).zoneAtTwo).toBe(true);
    expect(sbtRules(normalize({ sbt: { ...SBT_DEFAULTS, zone_at_two: false } })).zoneAtTwo).toBe(false);
    const { zone_at_two: _dropped, ...before } = SBT_DEFAULTS;
    expect(normalize({ sbt: before as SbtSettings }).sbt.zone_at_two).toBe(true);
    expect((all() as { zoneAtTwo?: boolean }).zoneAtTwo).toBeUndefined();
  });

  it("EUR/USD 3m of 31 December 2026: the candle before point 2 (03:09), not one seven candles after it; the trade is the same", () => {
    const v = read("fixtures/eurusd-3m-2026-12-31.csv"), two = day(3, 9);
    const was = run("EURUSD", v, { zone_at_two: false }), now = run("EURUSD", v);
    expect(box(of(was, "armed", 1, two))).toEqual([1.05972, 1.06003, "03:30"]);
    expect(box(of(now, "armed", 1, two))).toEqual([1.05966, 1.06007, "03:06"]);
    const a = of(was, "entered", 1, two)!, b = of(now, "entered", 1, two)!;
    expect([b.entryTime, b.entry, b.stop, b.target]).toEqual([a.entryTime, a.entry, a.stop, a.target]);
  });

  it("GBP/USD 15m of 31 December 2026: the candle that made point 2 (03:00), not the small one after it; its losing Model 7B sell is no setup", () => {
    const v = read("fixtures/gbpusd-15m-2026-12-31.csv"), two = day(3, 0);
    const was = run("GBPUSD", v, { zone_at_two: false }), now = run("GBPUSD", v);
    expect(box(of(was, "armed", 72, two))).toEqual([1.26979, 1.27014, "03:15"]);
    expect(of(was, "stopped", 72, two)).toBeDefined();
    expect(box(of(now, "armed", 10, two))).toEqual([1.26908, 1.2703, "02:45"]);
    expect(of(now, "armed", 72, two)).toBeUndefined();
  });

  it("EUR/USD 30m of 31 December 2026 (Model 10): out to point 2's wick; the supply that starts right there is still the previous PD array", () => {
    const v = read("fixtures/eurusd-30m-2026-12-31.csv"), two = day(3, 0);
    const a = of(run("EURUSD", v, { zone_at_two: false }), "entered", 10, two)!, b = of(run("EURUSD", v), "entered", 10, two)!;
    expect(box(a)).toEqual([1.05892, 1.06004, "02:30"]);
    expect(box(b)).toEqual([1.05892, 1.06007, "02:30"]);
    expect([b.gapBottom, b.gapTop]).toEqual([1.06007, 1.06109]);
    expect([b.entryTime, b.entry, b.stop, b.target]).toEqual([a.entryTime, a.entry, a.stop, a.target]);
  });

  it("does the mirror for a buy", () => {
    const s = of(run("EURUSD", flip(read("fixtures/eurusd-3m-2026-12-31.csv"), 1.06)), "armed", 1, day(3, 9))!;
    expect(s.direction).toBe("bullish");
    expect(s.zoneBottom).toBeCloseTo(2.12 - 1.06007, 9);
    expect(s.zoneTop).toBeCloseTo(2.12 - 1.05966, 9);
  });

  it("leaves every other model alone: Models 2 to 5, 8A, 8B and 9 have the same setups, areas and conditions with it on and off", () => {
    const files: [string, string][] = [["XAUUSD", "../parity/data/paxg-1h.csv"], ["EURUSD", "fixtures/eurusd-3m-2026-12-31.csv"], ["GBPUSD", "fixtures/gbpusd-15m-2026-12-31.csv"], ["EURUSD", "fixtures/eurusd-30m-2026-12-31.csv"]];
    let blocked = 0, armed = 0;
    for (const [symbol, file] of files) for (const o of [{}, { validation: true, strict_impulse: false }]) {
      const v = read(file), setups = (on: boolean) => {
        const first = new Map<string, unknown[]>();
        for (const { kind, setup: x } of run(symbol, v, { ...o, zone_at_two: on })) {
          const overlap = kind === "invalidated" && x.note.startsWith("the area of 2 overlaps");
          if (AREA2.includes(x.model) || !x.model || !(kind === "armed" || overlap) || first.has(x.id)) continue;
          first.set(x.id, [kind, x.zoneBottom, x.zoneTop, x.zoneTime, x.gapBottom, x.gapTop, x.previousBottom, x.previousTop, x.level3Body]);
          if (overlap) blocked++; else armed++;
        }
        return [...first];
      };
      expect(setups(true)).toEqual(setups(false));
    }
    expect(armed).toBeGreaterThan(200);
    expect(blocked).toBeGreaterThan(20);
  });

  it("on a year of real gold candles: every area of 2 reaches point 2, and its candle is the last opposite one there", () => {
    const v = read("../parity/data/paxg-1h.csv"), at = new Map(v.map((c, i) => [c.openTime, i]));
    const list = run("XAUUSD", v).filter((e) => e.kind === "armed" && AREA2.includes(e.setup.model)).map((e) => e.setup);
    expect(list.length).toBeGreaterThan(20);
    let later = 0;
    for (const s of list) {
      const bull = s.direction === "bullish", i = at.get(s.zoneTime)!, two = at.get(s.level2.time)!, one = at.get(s.level1.time)!, c = v[i];
      const opposite = (x: Candle) => (bull ? x.close < x.open : x.close > x.open);
      expect([s.id, bull ? s.zoneBottom : s.zoneTop]).toEqual([s.id, s.level2.price]);
      expect([s.id, bull ? s.zoneTop : s.zoneBottom]).toEqual([s.id, bull ? Math.max(c.open, c.close) : Math.min(c.open, c.close)]);
      expect(opposite(c)).toBe(true);
      if (i > two) {
        later++; // only when no such candle stands between Level 1 and Level 2
        expect(v.slice(one + 1, two + 1).some(opposite)).toBe(false);
      } else {
        expect(v.slice(i + 1, two + 1).some(opposite)).toBe(false);
      }
    }
    expect(later).toBeLessThan(list.length / 10);
  });
});
