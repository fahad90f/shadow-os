// SPDX-License-Identifier: GPL-3.0-or-later
// The stop loss just beyond the nearest structure (Settings → "Stop loss at the
// nearest PD array, order block, gap or low", the website's own, on by default;
// Settings.stopNearest in lib/sbt): the closest order block, demand (supply),
// unfilled fair value gap or swing low (high) that reaches past the zone, also
// one that overlaps it. The rule before it (off) took only a PD array lying
// wholly beyond the zone, often much further away.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { sbtRules } from "@/lib/bot";
import { explainSetup } from "@/lib/explain";
import { Engine, type Candle, type Event, type Settings, type Setup } from "@/lib/sbt";
import { normalize, SBT_DEFAULTS, type SbtSettings } from "@/lib/settings";
import { setupView } from "@/lib/bot";
import { all, MODEL_CHARTS, side } from "./fixtures/sbt-charts";

const load = (name: string): Candle[] => fs.readFileSync(path.join(__dirname, "fixtures", name), "utf8").split("\n")
  .filter((l) => l && !l.startsWith("#"))
  .map((l): Candle => {
    const [openTime, open, high, low, close] = l.split(",").map(Number);
    return { openTime, open, high, low, close, volume: 1, closed: true };
  });
// The same chart upside down around 'mid'.
const flip = (v: Candle[], mid: number): Candle[] =>
  v.map((c) => ({ ...c, open: 2 * mid - c.open, high: 2 * mid - c.low, low: 2 * mid - c.high, close: 2 * mid - c.close }));
function run(v: readonly Candle[], s: Partial<Settings>): { events: Event[]; atr: Map<number, number> } {
  const e = new Engine(s as Settings), events: Event[] = [], atr = new Map<number, number>();
  e.setLive(true);
  for (const c of v) {
    events.push(...e.close(c));
    atr.set(c.openTime, e.atr());
  }
  return { events, atr };
}
const of = (events: Event[], kind: string, model: number): Setup | undefined => events.find((e) => e.kind === kind && e.setup.model === model)?.setup;
const rules = (symbol: string, o: Partial<SbtSettings> = {}): Partial<Settings> => sbtRules(normalize({ symbol, sbt: { ...SBT_DEFAULTS, ...o } } as never));
const time = (t: number) => new Date(t).toISOString().slice(11, 16);

describe("the stop loss just beyond the nearest structure", () => {
  it("is on in the website's settings, also for an account saved before it, and off in the engine alone", () => {
    expect(SBT_DEFAULTS.sl_nearest_pd).toBe(true);
    expect(sbtRules(normalize({})).stopNearest).toBe(true);
    expect(sbtRules(normalize({ sbt: { ...SBT_DEFAULTS, sl_nearest_pd: false } })).stopNearest).toBe(false);
    const { sl_nearest_pd: _dropped, ...before } = SBT_DEFAULTS;
    expect(normalize({ sbt: before as SbtSettings }).sbt.sl_nearest_pd).toBe(true);
    expect(all().stopNearest).toBeUndefined();
  });

  it("NAS100 3m of 30 December 2026 (Model 2 buy): under the 12:36 order block, not the 11:54 gap", () => {
    const v = load("nas100-3m-2026-12-30.csv");
    const was = run(v, rules("NAS100", { sl_nearest_pd: false })), now = run(v, rules("NAS100"));
    const a = of(was.events, "entered", 2)!, b = of(now.events, "entered", 2)!;
    expect([time(b.entryTime), b.entry, b.target]).toEqual([time(a.entryTime), a.entry, a.target]);
    expect([time(a.previousTime), a.previousBottom, a.previousTop, a.previousKind]).toEqual(["11:54", 27890.6, 27911.1, ""]);
    expect([time(b.previousTime), b.previousBottom, b.previousTop, b.previousKind]).toEqual(["12:36", 27918.6, 27927.3, "order_block"]);
    const buffer = 0.25 * now.atr.get(b.retest.time)!;
    expect(a.stop).toBeCloseTo(27890.6 - buffer, 6); // 27,887.8
    expect(b.stop).toBeCloseTo(27918.6 - buffer, 6); // 27,915.8: a few points under the order block
    expect(buffer).toBeGreaterThan(2);
    expect(buffer).toBeLessThan(4);
    const text = explainSetup(setupView(b, { placed: [], outcomes: {} } as never), { sbt: SBT_DEFAULTS, validation: null }).find((s) => s.title === "Stop loss")!.text;
    expect(text).toContain("just below the order block");
  });

  it("does the mirror for a sell", () => {
    const v = flip(load("nas100-3m-2026-12-30.csv"), 27900);
    const s = of(run(v, rules("NAS100")).events, "entered", 2)!;
    expect(s.direction).toBe("bearish");
    expect([time(s.previousTime), s.previousKind]).toEqual(["12:36", "order_block"]);
    expect(s.previousTop).toBeCloseTo(2 * 27900 - 27918.6, 6);
    expect(s.stop).toBeGreaterThan(s.previousTop);
    expect(s.stop - s.previousTop).toBeLessThan(4);
  });

  it("is always beyond the zone and that structure, which the price has not traded through", () => {
    let nearer = 0;
    for (const [, chart] of MODEL_CHARTS) {
      for (const bull of [true, false]) {
        const v = side(chart(), bull);
        const far = run(v, { ...all(), stopFarEdge: true }), near = run(v, { ...all(), stopFarEdge: true, stopNearest: true });
        for (const e of near.events.filter((x) => x.kind === "entered")) {
          const s = e.setup, sign = bull ? 1 : -1;
          const zone = bull ? s.zoneBottom : s.zoneTop, edge = bull ? s.previousBottom : s.previousTop;
          expect(sign * (zone - s.stop)).toBeGreaterThan(0);
          if (s.previousKind) {
            expect(sign * (edge - s.stop)).toBeGreaterThan(0);
            for (const c of v.filter((x) => x.openTime > s.previousTime && x.openTime <= s.retest.time))
              expect(sign * ((bull ? c.low : c.high) - edge)).toBeGreaterThanOrEqual(0);
          }
          // Nearer than a PD array lying wholly beyond the zone, or that one itself.
          const old = far.events.find((x) => x.kind === "entered" && x.setup.id === s.id && x.setup.model === s.model)?.setup;
          if (old && old.previousTop > old.previousBottom) {
            expect(sign * (s.stop - old.stop)).toBeGreaterThanOrEqual(-1e-9);
            if (sign * (s.stop - old.stop) > 1e-9) nearer++;
          }
        }
      }
    }
    expect(nearer).toBeGreaterThan(0);
  });

  it("needs the far-edge rule: with that off, the desktop's stop stays", () => {
    for (const [, chart] of MODEL_CHARTS) {
      const v = chart(), stops = (s: Partial<Settings>) => run(v, s).events.filter((e) => e.kind === "entered").map((e) => e.setup.stop);
      expect(stops({ ...all(), stopNearest: true })).toEqual(stops(all()));
    }
  });
});
