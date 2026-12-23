// SPDX-License-Identifier: GPL-3.0-or-later
// A mitigated PD array is not traded again (Settings -> Strategy, the
// website's own, on by default; Settings.pdFirstTest in lib/sbt): Models 9
// and 10 wait for the price to test the previous PD array. A candle that
// reaches it while the leg after the BOS still makes a new extreme was its
// first test, with no entry (the engine does not enter on such a candle), so
// the PD array is mitigated and the price coming back to it is not the
// model's test. Model 9 ends there; Model 10 keeps only its sweep of the
// mitigation. Checked on the hand-drawn charts of the engine's own tests,
// both ways (the bearish chart is the bullish one upside down), and on the
// real GBP/USD 5m candles of the trade that showed the gap in the rule.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Engine, type Candle, type Event, type Settings } from "@/lib/sbt";
import { normalize, SBT_DEFAULTS, type SbtSettings } from "@/lib/settings";
import { sbtRules } from "@/lib/bot";
import { all, bar, mirror, model10Bullish, model10TouchedInLeg, model9Bullish, model9TouchedAfterLevel3, model9TouchedInLeg } from "./fixtures/sbt-charts";

const on = (): Settings => ({ ...all(), pdFirstTest: true });
const off = (): Settings => all();
const side = (bull: boolean) => (v: Candle[]) => (bull ? v : mirror(v));
const name = (bull: boolean) => (bull ? "bullish" : "bearish");
const note = (bull: boolean) => `the previous PD array was tested by a candle that made a new ${bull ? "high" : "low"}: it is mitigated`;

function edit(v: Candle[], i: number, o: number, h: number, l: number, c: number): Candle[] {
  v[i] = bar(i, o, h, l, c);
  return v;
}

function run(v: readonly Candle[], s: Partial<Settings>): Event[] {
  const engine = new Engine(s);
  engine.setLive(true);
  const events: Event[] = [];
  for (const c of v) events.push(...engine.close(c));
  return events;
}

const of = (events: Event[], kind: string, model: number) => events.find((e) => e.kind === kind && e.setup.model === model) ?? null;
// What happened, without the setups' inner flags: one line per event.
const story = (events: Event[], keep: (e: Event) => boolean = () => true) =>
  events.filter(keep).map((e) => `${e.kind} m${e.setup.model} ${e.setup.direction} @${e.setup.updated} stop ${e.setup.stop} target ${e.setup.target} ${e.setup.note}`);

// Model 9's chart: the BOS at 28, the previous PD array a gap at 101.4..102.8
// below the area of 1 (103.0..103.5), Level 3 at 30 (107.0), confirmed by 31;
// 34 wicks into the gap and closes within the area: the test. The charts with
// the gap reached earlier, by a candle that still makes a new high, are
// model9TouchedInLeg (candle 29, before Level 3) and model9TouchedAfterLevel3
// (candle 32, above the confirmed Level 3) of tests/fixtures/sbt-charts.ts.
const touchedInTheLeg = model9TouchedInLeg;
const touchedAfterLevel3 = model9TouchedAfterLevel3;
// The model's own second condition: 34 wicks into the gap and closes below
// the area of 1, 35 closes back in it. No new extreme anywhere.
const secondCondition = () => {
  const v = model9Bullish();
  edit(v, 34, 103.8, 103.9, 102.6, 102.9);
  edit(v, 35, 102.9, 103.4, 102.7, 103.2);
  edit(v, 36, 103.2, 104.8, 103.1, 104.7);
  edit(v, 37, 104.7, 107.2, 104.6, 107.1);
  return v;
};
// Model 10's chart: the area of 2 (102.6..103.4) tested before the BOS at 32
// (its mitigation: 103.0), the previous PD array a gap at 101.6..102.3; 39
// goes below the mitigation into the gap and closes in the area of 2. In
// model10TouchedInLeg candle 33 (a new high of the leg) reaches the gap first.
const tenTouchedInTheLeg = model10TouchedInLeg;

describe("a mitigated PD array is not traded again (Models 9 and 10)", () => {
  it("is on by default on the website, off in the engine's own (desktop) settings", () => {
    expect(SBT_DEFAULTS.pd_first_test).toBe(true);
    expect(sbtRules(normalize({})).pdFirstTest).toBe(true);
    expect(sbtRules(normalize({ sbt: { ...SBT_DEFAULTS, pd_first_test: false } })).pdFirstTest).toBe(false);
    // Settings saved before the option existed get it switched on.
    const { pd_first_test: _dropped, ...before } = SBT_DEFAULTS;
    expect(normalize({ sbt: before as SbtSettings }).sbt.pd_first_test).toBe(true);
    expect(all().pdFirstTest).toBeUndefined();
  });

  for (const bull of [true, false]) {
    const m = side(bull);

    it(`Model 9 (${name(bull)}): a wick into the PD array on a candle that carries the leg on ends it`, () => {
      const v = m(touchedInTheLeg());
      // Off (the desktop rule): that touch is not counted, and the later wick is the test.
      const before = run(v, off());
      expect(of(before, "triggered", 9)?.setup.retest.time).toBe(v[34].openTime);
      expect(of(before, "entered", 9)).not.toBeNull();
      // On: the model ends at the candle that mitigated the PD array.
      const after = run(v, on());
      const ended = of(after, "invalidated", 9);
      expect(ended?.setup.note).toBe(note(bull));
      expect(ended?.setup.outcomeTime).toBe(v[29].openTime);
      expect(of(after, "triggered", 9)).toBeNull();
      expect(of(after, "entered", 9)).toBeNull();
    });

    it(`Model 9 (${name(bull)}): the same after Level 3 was confirmed (a new extreme beyond it)`, () => {
      const v = m(touchedAfterLevel3());
      expect(of(run(v, off()), "triggered", 9)?.setup.retest.time).toBe(v[34].openTime);
      const after = run(v, on());
      const ended = of(after, "invalidated", 9);
      expect(ended?.setup.note).toBe(note(bull));
      expect(ended?.setup.outcomeTime).toBe(v[32].openTime);
      expect(ended?.setup.level3Confirmed).toBe(true);
      expect(of(after, "triggered", 9)).toBeNull();
    });

    it(`Model 9 (${name(bull)}): a touch without a new extreme is still the model's own test`, () => {
      // The first condition (the chart as drawn) and the second (a close
      // below the area, then back in it): the same trade with the option on.
      for (const chart of [model9Bullish, secondCondition]) {
        const v = m(chart());
        const after = run(v, on());
        expect(story(after)).toEqual(story(run(v, off())));
        expect(of(after, "entered", 9)).not.toBeNull();
        expect(of(after, "target", 9)).not.toBeNull();
      }
    });

    it(`Model 10 (${name(bull)}): its PD array mitigated, it still trades the sweep of the mitigation`, () => {
      const v = m(tenTouchedInTheLeg());
      const before = of(run(v, off()), "triggered", 10);
      const after = of(run(v, on()), "triggered", 10);
      expect(before?.setup.retest.time).toBe(v[39].openTime);
      expect(after?.setup.retest.time).toBe(v[39].openTime);
      // Off: the wick into the PD array is the test (the stop at the PD array).
      expect(before?.setup.pdTouched).toBe(true);
      // On: the PD array is gone, the sweep alone is the test, and the stop
      // sits beyond the sweep (39's extreme), further than the PD array's.
      expect(after?.setup.pdMitigated).toBe(true);
      expect(after?.setup.pdTouched).toBe(false);
      expect(after?.setup.swept).toBe(true);
      const extreme = bull ? v[39].low : v[39].high;
      expect(bull ? after!.setup.stop < extreme : after!.setup.stop > extreme).toBe(true);
      expect(bull ? after!.setup.stop < before!.setup.stop : after!.setup.stop > before!.setup.stop).toBe(true);
    });

    it(`the other models (${name(bull)}) are not changed by it`, () => {
      for (const chart of [touchedInTheLeg, touchedAfterLevel3, tenTouchedInTheLeg, model9Bullish, model10Bullish]) {
        const v = m(chart());
        const others = (e: Event) => e.setup.model !== 9 && e.setup.model !== 10;
        expect(story(run(v, on()), others)).toEqual(story(run(v, off()), others));
      }
    });
  }
});

// ---- the trade that showed it: GBP/USD 5m, 23 December 2026 ----
//
// The bot's own candles (OANDA mid prices), from far enough back for the
// engine to read the same structure the live bot traded: a bearish break at
// 05:50 UTC (Level 1 1.27600, Level 2 1.27661) that left a fair value gap at
// 1.27612..1.27627 above the area of 1 (1.27600..1.27606). The 06:00 candle
// wicked into the gap (1.27626) and made the leg's new low; the 06:25 candle
// wicked into it again (1.27616) and closed in the area of 1, and the bot
// sold at 06:30: a second test of a mitigated gap, stopped out at 07:00.

function gbpusd(): Candle[] {
  const file = path.join(__dirname, "fixtures/gbpusd-5m-2026-12-23.csv");
  return fs.readFileSync(file, "utf8").split("\n").map((l) => l.trim().split(",")).filter((f) => f.length >= 5 && /^\d+$/.test(f[0]))
    .map((f) => ({ openTime: +f[0], open: +f[1], high: +f[2], low: +f[3], close: +f[4], volume: 0, closed: true }));
}

// The rules of the account that took the trade (the website's defaults with
// the shared validation on and the strict impulse off), with the option off and on.
function account(pdFirstTest: boolean) {
  return sbtRules(normalize({ symbol: "GBPUSD", sbt: { ...SBT_DEFAULTS, validation: true, strict_impulse: false, pd_first_test: pdFirstTest } }));
}

describe("GBP/USD 5m, 23 December 2026: the second test of a mitigated fair value gap", () => {
  const at = (hhmm: string) => Date.parse(`2026-12-23T${hhmm}:00Z`);
  const candles = gbpusd();
  const nine = (events: Event[], kind: string) => events.find((e) => e.kind === kind && e.setup.model === 9 && e.setup.level1.time === at("04:50")) ?? null;

  it("off: the trade the bot took", () => {
    const events = run(candles, account(false));
    const t = nine(events, "triggered");
    expect(t?.setup.direction).toBe("bearish");
    expect(t?.setup.retest.time).toBe(at("06:25"));
    expect(t?.setup.gapBottom).toBeCloseTo(1.27612, 9);
    expect(t?.setup.gapTop).toBeCloseTo(1.27627, 9);
    expect(t?.setup.target).toBeCloseTo(1.2757, 9);
    expect(t?.setup.stop).toBeCloseTo(1.2763342827, 8); // the live trade's stop
    expect(nine(events, "entered")).not.toBeNull();
    expect(nine(events, "stopped")?.setup.outcomeTime).toBe(at("07:00"));
  });

  it("on: Model 9 ends at the candle that mitigated the gap, and does not sell", () => {
    const events = run(candles, account(true));
    const ended = nine(events, "invalidated");
    expect(ended?.setup.note).toBe(note(false));
    expect(ended?.setup.outcomeTime).toBe(at("06:00"));
    expect(nine(events, "triggered")).toBeNull();
    expect(nine(events, "entered")).toBeNull();
  });
});
