// SPDX-License-Identifier: GPL-3.0-or-later
//
// The SBT engine port (lib/sbt): the C++ unit tests of
// applications/trading/tests/test_sbt.cpp, ported test for test on the same
// hand-drawn charts (tests/fixtures/sbt-charts.ts), and the parity fixture:
// the C++ engine's own output for 51 scenarios (tests/fixtures/
// sbt-parity.json.gz, written by parity/make-fixture.ts), which the port must
// reproduce field for field. The full differential test against g++ is
// parity/run-parity.ts.

import fs from "node:fs";
import zlib from "node:zlib";
import { describe, expect, it } from "vitest";

import {
  Engine, PdKind, Status, afterInvalidation, defaultSettings, finished, impulseCorrection, makeSetup, modelLabel, modelOfLabel, modelPlace, pdName,
  plannedStop, statusName, wasEntered, zoneName, type Candle, type Direction, type Event, type PdArray, type Settings,
  type Setup,
} from "@/lib/sbt";
import { compare, expandOutput, runTs, type Json, type Scenario, type ScenarioOutput } from "@/parity/harness";
import {
  all, bar, bullish, formingOf, handOverBullish, internalSwings, k, longRun, mirror, model10Bullish, model2Bullish, model3Bullish,
  model4Bullish, model5Bullish, model7aBullish, model7aEarlySupport, model7bBullish, model8aBullish, model8bBullish,
  model9Bullish, modelOne, only, ownerBullish, trended,
} from "./fixtures/sbt-charts";

// ---- helpers (the C++ test's Run, findModel, NEAR) ----

class Run {
  events: Event[] = [];
  engine: Engine;
  constructor(s: Partial<Settings> = modelOne()) {
    this.engine = new Engine(s);
    this.engine.setLive(true);
  }
  closeAll(v: readonly Candle[], upTo: number): void {
    for (let i = 0; i < upTo && i < v.length; ++i) this.events.push(...this.engine.close(v[i]));
  }
  form(c: Candle): void {
    this.events.push(...this.engine.forming(c));
  }
  find(kind: string): Event | null {
    return this.events.find((e) => e.kind === kind) ?? null;
  }
  count(kind: string): number {
    return this.events.filter((e) => e.kind === kind).length;
  }
}

function findModel(r: Run, kind: string, model: number): Event | null {
  return r.events.find((e) => e.kind === kind && e.setup.model === model) ?? null;
}

function invalidNote(r: Run, model: number): string {
  return findModel(r, "invalidated", model)?.setup.note ?? "";
}

function must<T>(x: T | null | undefined): T {
  expect(x).toBeTruthy();
  return x as T;
}

function near(a: number, b: number, eps = 1e-9): void {
  expect(Math.abs(a - b), `${a} vs ${b}`).toBeLessThanOrEqual(eps);
}

function hasKind(s: Setup, kind: PdKind): boolean {
  return s.confirmations.some((a) => a.kind === kind);
}

const M = (bull: boolean) => (v: Candle[]) => (bull ? v : mirror(v));
const P = (bull: boolean) => (p: number) => (bull ? p : 200 - p);
const sideName = (bull: boolean) => (bull ? "bullish:" : "bearish:");
const dir = (bull: boolean): Direction => (bull ? "bullish" : "bearish");

function edit(v: Candle[], i: number, o: number, h: number, l: number, c: number): Candle[] {
  if (i < v.length) v[i] = bar(i, o, h, l, c);
  else v.push(bar(i, o, h, l, c));
  return v;
}

// ---- the free functions ----

describe("SBT free functions", () => {
  it("names models, zones, statuses and PD arrays as the C++ does", () => {
    expect([71, 72, 81, 82, 9, 10, 1].map(modelLabel)).toEqual(["7A", "7B", "8A", "8B", "9", "10", "1"]);
    expect(modelOfLabel("8B")).toBe(82);
    expect(modelOfLabel("9")).toBe(9);
    expect(modelOfLabel("10")).toBe(10);
    expect(modelOfLabel("6")).toBe(0);
    const s = makeSetup();
    const zone = (model: number) => zoneName({ ...s, model });
    expect([1, 2, 3, 4, 5, 71, 72, 81, 82, 9, 10, 0].map(zone)).toEqual([
      "Level 2 zone", "area of 1", "area of 1", "MCOB zone", "SCOB zone", "area of 2", "area of 2", "area of 1", "area of 1",
      "area of 1", "area of 2", "area of 1",
    ]);
    expect(pdName(PdKind.Zone, false)).toBe("supply");
    expect(pdName(PdKind.Zone, true)).toBe("demand");
    expect(pdName(PdKind.FairValueGap, true)).toBe("fvg");
    expect(pdName(PdKind.OrderBlock, false)).toBe("order_block");
    expect(statusName(Status.Expired)).toBe("expired");
    expect([Status.Entered, Status.Target, Status.Stopped].every(wasEntered)).toBe(true);
    expect([Status.Armed, Status.Triggered, Status.Skipped].some(wasEntered)).toBe(false);
    expect([Status.Target, Status.Stopped, Status.Invalidated, Status.Skipped, Status.Expired].every(finished)).toBe(true);
    expect([Status.Armed, Status.Triggered, Status.Entered].some(finished)).toBe(false);
  });

  it("plans the stop at the previous PD array, else beyond each model's zone", () => {
    const s: Setup = { ...makeSetup(), zoneTop: 101.4, zoneBottom: 100.0, demandLow: 99.5, demandHigh: 102, gapTop: 99.8, gapBottom: 99.2 };
    s.level2 = { time: 0, price: 99.7, index: 3 };
    // No previous PD array: beyond the zone.
    near(plannedStop({ ...s, model: 1 }, 0.25), 99.45);
    near(plannedStop({ ...s, model: 2 }, 0.25), 99.25);
    near(plannedStop({ ...s, model: 3 }, 0.25), 98.95);
    near(plannedStop({ ...s, model: 5 }, 0.25), 99.75);
    near(plannedStop({ ...s, model: 10 }, 0.25), 99.45);
    near(plannedStop({ ...s, model: 2, direction: "bearish" }, 0.25), 102.25);
    near(plannedStop({ ...s, model: 72, direction: "bearish" }, 0.25), 101.65);
    // With one, every model: just below its top (bearish: just above its bottom).
    for (const model of [1, 2, 3, 4, 5, 71, 72, 81, 82, 9, 10]) {
      near(plannedStop({ ...s, model, previousTop: 99.6, previousBottom: 98.8 }, 0.25), 99.35);
      near(plannedStop({ ...s, model, direction: "bearish", previousTop: 103.2, previousBottom: 102.4 }, 0.25), 102.65);
    }
  });

  it("has the C++ defaults", () => {
    const d = defaultSettings();
    expect(d).toMatchObject({
      swingStrength: 2, zoneBody: false, stopBufferAtr: 0.25, conditions: true, validation: true, minCorrectionAtr: 1,
      strictImpulse: true, requirePdArray: false, pdDistanceAtr: 1.5, displacementAtr: 1.2, minGapAtr: 0.05,
      maxArmedCandles: 200, fixedStop: 0, fixedTarget: 0, keepFinished: 12,
    });
    expect(new Engine({ swingStrength: 50 }).settings().swingStrength).toBe(10); // clamped as in C++
    expect(new Engine({ swingStrength: 0 }).settings().swingStrength).toBe(1);
  });
});

// ---- Model 1 ----

describe("SBT Model 1", () => {
  it("bullish: armed, triggered at the retest, entered at the next open, target", () => {
    const v = bullish();
    const r = new Run();
    r.closeAll(v, 35);
    const s = must(r.find("armed")).setup;
    expect(s.direction).toBe("bullish");
    near(s.level1.price, 103.5);
    expect(s.level1.time).toBe(v[22].openTime);
    near(s.level2.price, 100.0);
    expect(s.level2.time).toBe(v[25].openTime);
    near(s.bos.price, 104.4);
    expect(s.bos.time).toBe(v[28].openTime);
    near(s.zoneBottom, 100.0);
    near(s.zoneTop, 101.4);
    expect(s.zoneTime).toBe(v[25].openTime);
    expect(s.id).toBe(`bullish:${v[22].openTime}`);
    const t = must(r.find("triggered")).setup;
    expect(t.retest.time).toBe(v[34].openTime);
    near(t.level3.price, 106.5);
    expect(t.level3.time).toBe(v[30].openTime);
    expect(t.level3Confirmed).toBe(true);
    // The target: Level 3's body (the candle at 30 opened 105.8 and closed
    // 105.2), not its wick (106.5).
    near(t.target, 105.8);
    near(t.target, level3BodyOf(v, t));
    expect(t.stop < 100.0 && t.stop > 99.0).toBe(true);
    expect(t.confirmations.length).toBeGreaterThan(0);
    expect(hasKind(t, PdKind.OrderBlock)).toBe(true);
    expect(hasKind(t, PdKind.Zone)).toBe(true);
    for (const a of t.confirmations) {
      expect(a.time).not.toBe(t.zoneTime);
      expect(a.bullish).toBe(true);
      expect(a.top).toBeLessThanOrEqual(t.zoneTop + 0.2);
    }
    expect(r.find("entered")).toBeNull();
    const forming = formingOf(v[35]);
    r.form(forming);
    const e = must(r.find("entered")).setup;
    near(e.entry, 101.3);
    expect(e.entryTime).toBe(v[35].openTime);
    expect(e.rewardRisk).toBeGreaterThan(1.5);
    near(e.rewardRisk, (105.8 - 101.3) / (101.3 - e.stop)); // to Level 3's body
    expect(e.historical).toBe(false);
    expect(must(r.find("entered")).live).toBe(true);
    r.form(forming);
    expect(r.count("entered")).toBe(1);
    r.closeAll(v, 37);
    expect(r.count("entered")).toBe(1);
    expect(must(r.find("target")).setup.outcomeTime).toBe(v[36].openTime);
    expect(r.find("stopped")).toBeNull();
    expect(r.engine.setups().length).toBe(1);
    expect(r.engine.setups()[0].status).toBe(Status.Target);
  });

  it("bearish: the same chart upside down", () => {
    const v = mirror(bullish());
    const r = new Run();
    r.closeAll(v, 35);
    r.form(formingOf(v[35]));
    r.closeAll(v, 37);
    const s = must(r.find("armed")).setup;
    expect(s.direction).toBe("bearish");
    near(s.level1.price, 200 - 103.5);
    near(s.level2.price, 200 - 100.0);
    near(s.zoneTop, 100.0);
    near(s.zoneBottom, 200 - 101.4);
    expect(s.id).toBe(`bearish:${v[22].openTime}`);
    const e = must(r.find("entered")).setup;
    near(e.entry, 200 - 101.3);
    near(e.target, 200 - 105.8);
    near(e.target, level3BodyOf(v, e));
    expect(e.stop > 100.0 && e.stop < 101.0).toBe(true);
    expect(hasKind(e, PdKind.OrderBlock)).toBe(true);
    expect(r.find("target")).not.toBeNull();
    expect(r.count("entered")).toBe(1);
    for (const x of r.engine.setups()) expect(x.direction).toBe("bearish");
  });

  it("a close through the zone invalidates it", () => {
    for (const bear of [false, true]) {
      const v = M(!bear)(edit(bullish(), 34, 102.2, 102.3, 99.5, 99.8));
      const r = new Run();
      r.closeAll(v, 36);
      expect(r.find("triggered")).toBeNull();
      expect(r.find("entered")).toBeNull();
      expect(must(r.find("invalidated")).setup.note).toBe(bear ? "a candle closed above the Level 2 zone" : "a candle closed below the Level 2 zone");
    }
  });

  it("a wick below the zone that closes inside it is the retest", () => {
    const r = new Run();
    r.closeAll(edit(bullish(), 34, 102.2, 102.3, 99.9, 100.5), 35);
    expect(r.find("triggered")).not.toBeNull();
    expect(r.find("invalidated")).toBeNull();
  });

  it("an early retest counts; a new high that reaches the zone moves Level 3", () => {
    const v = edit(bullish().slice(0, 29), 29, 104.4, 104.5, 101.3, 101.35);
    const r = new Run();
    r.closeAll(v, 30);
    const t = must(r.find("triggered")).setup;
    expect(t.level3Confirmed).toBe(true);
    near(t.level3.price, 104.6);
    expect(t.level3.time).toBe(v[28].openTime);
    const w = edit(bullish().slice(0, 29), 29, 104.4, 105.5, 101.3, 101.8);
    const q = new Run();
    q.closeAll(w, 30);
    expect(q.find("triggered")).toBeNull();
    const last = q.engine.setups()[q.engine.setups().length - 1];
    expect(last.status).toBe(Status.Armed);
    near(last.level3.price, 105.5);
  });

  it("puts the stop beyond Level 2", () => {
    const r = new Run();
    r.closeAll(edit(bullish(), 26, 100.3, 101.6, 99.7, 101.5), 35);
    const t = must(r.find("triggered")).setup;
    near(t.level2.price, 99.7);
    near(t.zoneBottom, 100.0);
    expect(t.stop).toBeLessThan(99.7);
  });

  it("puts the stop past the retest candle's own wick", () => {
    for (const bull of [true, false]) {
      const r = new Run();
      r.closeAll(M(bull)(edit(bullish(), 34, 102.2, 102.3, 99.5, 101.0)), 35);
      const t = must(r.find("triggered")).setup;
      const stop = bull ? t.stop : 200 - t.stop;
      expect(stop < 99.5 && stop > 98.5).toBe(true);
    }
  });

  it("carries the id prefix", () => {
    const e = new Engine(modelOne());
    e.setIdPrefix("BTCUSDT:15m:");
    e.setLive(true);
    for (const c of bullish()) e.close(c);
    expect(e.setups().length).toBeGreaterThan(0);
    expect(e.setups()[0].id.startsWith("BTCUSDT:15m:bullish:")).toBe(true);
  });

  it("never takes an outcome from a candle before the entry", () => {
    const v = bullish();
    const r = new Run();
    r.closeAll(v, 35);
    r.form(formingOf(v[35]));
    expect(r.find("entered")).not.toBeNull();
    const late = { ...v[34], openTime: v[34].openTime + 30000, low: 90 };
    r.closeAll([late], 1);
    expect(r.find("stopped")).toBeNull();
  });

  it("follows a new high before the retest; a confirmed Level 3 stays", () => {
    const v = bullish();
    const r = new Run();
    r.closeAll(v, 31);
    const s = must(r.engine.setups().find((x) => x.id === `bullish:${v[22].openTime}`));
    near(s.level3.price, 106.5);
    expect(s.level3.time).toBe(v[30].openTime);
    const w = edit(bullish().slice(0, 33), 33, 103.2, 107.5, 103.1, 107.2);
    const q = new Run();
    q.closeAll(w, 34);
    const t = must(q.engine.setups().find((x) => x.id === `bullish:${w[22].openTime}`));
    near(t.level3.price, 106.5);
    expect(t.level3.time).toBe(w[30].openTime);
    expect(t.level3Confirmed).toBe(true);
  });

  it("a newer BOS replaces the structure", () => {
    for (const bull of [true, false]) {
      const v = edit(bullish().slice(0, 33), 33, 103.2, 107.5, 103.1, 107.2);
      const r = new Run();
      r.closeAll(M(bull)(v), 34);
      const s = must(r.engine.setups().find((x) => x.id === sideName(bull) + v[22].openTime));
      expect(s.status).toBe(Status.Invalidated);
      expect(s.note).toBe("a newer break of structure replaced its structure");
    }
  });

  it("fixed exits: measured from the entry", () => {
    for (const bull of [true, false]) {
      const p = P(bull);
      const v = M(bull)(bullish());
      const r = new Run({ ...modelOne(), fixedStop: 1.0, fixedTarget: 2.0 });
      r.closeAll(v, 35);
      const t = must(r.find("triggered")).setup;
      near(t.stop, p(100.3));
      near(t.target, p(103.3));
      near(t.rewardRisk, 2.0);
      const forming = formingOf(v[35]);
      r.form(forming);
      const e = must(r.find("entered")).setup;
      near(e.entry, p(101.3));
      near(e.stop, p(100.3));
      near(e.target, p(103.3));
      near(e.rewardRisk, 2.0);
      r.closeAll(v, 37);
      expect(must(r.find("target")).setup.outcomeTime).toBe(v[36].openTime);
      expect(r.find("stopped")).toBeNull();
      const q = new Run({ ...modelOne(), fixedStop: 0.05, fixedTarget: 2.0 });
      q.closeAll(v, 35);
      q.form(forming);
      q.closeAll(v, 36);
      const stop = must(q.find("stopped")).setup;
      near(stop.stop, p(101.25));
      expect(stop.outcomeTime).toBe(v[35].openTime);
    }
  });

  it("the test candle must close inside the zone", () => {
    for (const bull of [true, false]) {
      const v = bullish().slice(0, 34);
      edit(v, 34, 102.2, 102.3, 101.2, 101.6); // touches, closes above the zone
      edit(v, 35, 101.6, 101.8, 101.0, 101.2); // closes inside it
      edit(v, 36, 101.2, 103.0, 101.1, 102.9); // entry at its open
      const w = M(bull)(v);
      const r = new Run();
      r.closeAll(w, 35);
      expect(r.find("triggered")).toBeNull();
      r.closeAll(w, 36);
      expect(must(r.find("triggered")).setup.retest.time).toBe(v[35].openTime);
      r.closeAll(w, 37);
      near(must(r.find("entered")).setup.entry, bull ? 101.2 : 200 - 101.2);
    }
  });

  it("no BOS without a close beyond Level 1", () => {
    const v = edit(bullish(), 28, 102.7, 104.6, 102.6, 103.4).slice(0, 29);
    const r = new Run();
    r.closeAll(v, 29);
    expect(r.find("armed")).toBeNull();
    expect(r.engine.candidate("bullish").index).toBeGreaterThanOrEqual(0);
  });

  it("enters whatever the reward/risk; the PD array filter skips", () => {
    const r = new Run({ ...modelOne(), stopBufferAtr: 2 });
    r.closeAll(bullish(), 36);
    expect(r.find("skipped")).toBeNull();
    const e = must(r.find("entered")).setup;
    expect(e.rewardRisk > 0 && e.rewardRisk < 1.5).toBe(true);
    near(e.entry, 101.3);
    const s: Settings = { ...modelOne(), displacementAtr: 50, minGapAtr: 50, requirePdArray: true };
    const q = new Run(s);
    q.closeAll(bullish(), 35);
    expect(must(q.find("skipped")).setup.note.startsWith("no PD array")).toBe(true);
    const free = new Run({ ...s, requirePdArray: false });
    free.closeAll(bullish(), 35);
    expect(free.find("triggered")).not.toBeNull();
  });

  it("history is not traded", () => {
    const v = bullish();
    const r = new Run();
    r.engine.setLive(false);
    r.closeAll(v, 36);
    const e = must(r.find("entered"));
    expect(e.setup.historical).toBe(true);
    expect(e.live).toBe(false);
    const live = new Run();
    live.engine.setLive(false);
    live.closeAll(v, 35);
    live.engine.setLive(true);
    live.form({ ...v[35], closed: false });
    const real = must(live.find("entered"));
    expect(real.setup.historical).toBe(false);
    expect(real.live).toBe(true);
  });

  it("expires without a retest", () => {
    const v = bullish().slice(0, 30);
    for (let i = 30; i < 36; ++i) v.push(bar(i, 105.8, 106.2 + i * 0.1, 105.5, 106.0 + i * 0.1));
    const r = new Run({ ...modelOne(), maxArmedCandles: 3 });
    r.closeAll(v, v.length);
    expect(must(r.find("expired")).setup.note).toBe("no retest within 3 candles");
  });

  it("no bearish candle at Level 2: invalidated", () => {
    const v = bullish();
    edit(v, 23, 101.9, 103.3, 101.8, 102.2);
    edit(v, 24, 100.9, 102.4, 100.8, 101.2);
    edit(v, 25, 100.0, 101.4, 99.9, 100.3);
    const r = new Run();
    r.closeAll(v, 30);
    expect(must(r.find("invalidated")).setup.note).toBe("no bearish candle at Level 2");
    expect(r.find("armed")).toBeNull();
  });

  it("ignores old and repeated candles", () => {
    const r = new Run();
    const v = bullish();
    r.closeAll(v, 30);
    const before = r.engine.setups().length;
    const count = r.engine.closedCount();
    expect(r.engine.close(v[29])).toEqual([]);
    expect(r.engine.close(v[10])).toEqual([]);
    expect(r.engine.closedCount()).toBe(count);
    expect(r.engine.setups().length).toBe(before);
  });

  it("the owner's charts, both ways", () => {
    for (const bull of [true, false]) {
      const v = M(bull)(ownerBullish());
      const top = bull ? 91 : 200 - 78, bottom = bull ? 78 : 200 - 91;
      const r = new Run();
      r.closeAll(v, 25);
      const s = must(r.find("armed")).setup;
      expect(s.direction).toBe(dir(bull));
      near(s.level1.price, bull ? 128 : 72);
      expect(s.level1.time).toBe(v[6].openTime);
      near(s.level2.price, bull ? 78 : 122);
      expect(s.bos.time).toBe(v[14].openTime);
      near(s.zoneTop, top);
      near(s.zoneBottom, bottom);
      expect(r.find("skipped")).toBeNull();
      expect(r.find("invalidated")).toBeNull();
      const t = must(r.find("triggered")).setup;
      expect(t.retest.time).toBe(v[24].openTime);
      near(t.target, bull ? 178 : 22); // Level 3's body: 17 opened 165 and closed 178 (its wick: 182)
      near(t.target, level3BodyOf(v, t));
      r.form(formingOf(v[25]));
      near(must(r.find("entered")).setup.entry, bull ? 88 : 112);
      r.closeAll(v, v.length);
      expect(r.count("entered")).toBe(1);
      expect(must(r.find("target")).setup.outcomeTime).toBe(v[28].openTime);
      const broken = M(bull)(edit(ownerBullish(), 24, 97, 98, 74, 76));
      const b = new Run();
      b.closeAll(broken, broken.length);
      expect(must(b.find("invalidated")).setup.note).toContain(bull ? "closed below" : "closed above");
      expect(b.find("entered")).toBeNull();
    }
  });

  it("external structure, not internal", () => {
    for (const bull of [true, false]) {
      const v = M(bull)(internalSwings());
      const r = new Run();
      r.closeAll(v, 32);
      expect(r.count("armed")).toBe(1);
      const s = must(r.find("armed")).setup;
      expect(s.level1.time).toBe(v[6].openTime);
      expect(s.bos.time).toBe(v[19].openTime);
      expect(s.level2.time).toBe(v[14].openTime);
      expect(r.engine.swings().some((w) => w.point.time === v[10].openTime || w.point.time === v[20].openTime)).toBe(true);
      const t = must(r.find("triggered")).setup;
      expect(t.retest.time).toBe(v[31].openTime);
      expect(t.level3.time).toBe(v[24].openTime);
      expect(r.engine.candidate(dir(bull)).time).toBe(v[24].openTime);
      expect(r.engine.candidate(dir(!bull)).time).toBe(v[14].openTime);
      r.form(formingOf(v[32]));
      near(must(r.find("entered")).setup.entry, bull ? 87 : 113);
      r.closeAll(v, v.length);
      expect(r.count("entered")).toBe(1);
      expect(r.find("target")).not.toBeNull();
    }
  });

  it("PD arrays: a gap, its fill and break; a supply zone and order block", () => {
    const e = new Engine();
    const v: Candle[] = [];
    for (let i = 0; i < 10; ++i) v.push(bar(i, 100.0, 100.6, 99.6, i % 2 ? 100.0 : 100.3));
    v.push(bar(10, 100.3, 101.0, 100.2, 100.9), bar(11, 100.9, 103.0, 100.8, 102.8), bar(12, 102.8, 103.5, 102.0, 103.3));
    for (const c of v) e.close(c);
    const gap = (): PdArray | undefined => e.pdArrays().find((a) => a.kind === PdKind.FairValueGap && a.bullish && a.time === v[11].openTime);
    near(must(gap()).bottom, 101.0);
    near(must(gap()).top, 102.0);
    expect(gap()!.filled || gap()!.broken).toBe(false);
    e.close(bar(13, 103.3, 103.4, 100.9, 101.2));
    expect(gap()!.filled && gap()!.touched && !gap()!.broken).toBe(true);
    e.close(bar(14, 101.2, 101.3, 100.0, 100.5));
    expect(gap()!.broken).toBe(true);
    const s = new Engine();
    for (let i = 0; i < 10; ++i) s.close(bar(i, 100.0, 100.6, 99.6, i % 2 ? 100.0 : 100.3));
    s.close(bar(10, 100.2, 100.9, 100.0, 100.3));
    s.close(bar(11, 100.3, 100.4, 97.8, 98.0));
    expect(s.pdArrays().some((a) => a.kind === PdKind.Zone && !a.bullish)).toBe(true);
    expect(s.pdArrays().some((a) => a.kind === PdKind.OrderBlock && !a.bullish)).toBe(true);
  });

  it("a long random walk: bounded memory, well-formed entries, no id twice", () => {
    const e = new Engine();
    e.setLive(true);
    const ids = new Set<string>();
    let entered = 0;
    for (const c of longRun()) {
      for (const ev of e.close(c)) {
        if (ev.kind !== "entered") continue;
        ++entered;
        expect(ids.has(ev.setup.id)).toBe(false);
        ids.add(ev.setup.id);
        const s = ev.setup;
        expect(s.direction === "bullish" ? s.stop < s.entry && s.entry < s.target : s.target < s.entry && s.entry < s.stop).toBe(true);
        expect(s.rewardRisk).toBeGreaterThan(0);
      }
      expect(e.setups().length).toBeLessThanOrEqual(40);
      expect(e.pdArrays().length).toBeLessThanOrEqual(80);
    }
    expect(entered).toBeGreaterThan(0);
  });
});

// ---- Models 2 to 10 ----

// Runs a chart and checks the model's trade from the test to the target.
// The target: the body of the candle that made Level 3 (bullish: the higher
// of its open and close; bearish: the lower), read from the chart itself.
function level3BodyOf(v: readonly Candle[], s: Setup): number {
  const c = must(v.find((x) => x.openTime === s.level3.time) ?? null);
  return s.direction === "bullish" ? Math.max(c.open, c.close) : Math.min(c.open, c.close);
}

function tradeOf(v: Candle[], bull: boolean, model: number, test: number, entry: number, target: number, stopAbove: number, stopBelow: number, r: Run): void {
  const p = P(bull);
  r.closeAll(v, test + 1);
  const t = must(findModel(r, "triggered", model)).setup;
  expect(t.retest.time).toBe(v[test].openTime);
  near(t.target, p(target));
  near(t.target, level3BodyOf(v, t));
  expect(bull ? t.stop < stopBelow && t.stop > stopAbove : t.stop > 200 - stopBelow && t.stop < 200 - stopAbove).toBe(true);
  r.form(formingOf(v[test + 1]));
  const e = must(findModel(r, "entered", model)).setup;
  near(e.entry, p(entry));
  expect(e.rewardRisk).toBeGreaterThanOrEqual(1.5);
  r.closeAll(v, v.length);
  expect(findModel(r, "target", model)).not.toBeNull();
  expect(findModel(r, "stopped", model)).toBeNull();
}

describe("SBT Models 2 to 5", () => {
  for (const bull of [true, false]) {
    const p = P(bull);
    it(`Model 2 (${dir(bull)}): the area of 1 with a demand candle`, () => {
      const v = M(bull)(model2Bullish());
      const r = new Run(all());
      r.closeAll(v, 37);
      const s = must(findModel(r, "armed", 2)).setup;
      expect(s.id).toBe(`m2:${sideName(bull)}${v[22].openTime}`);
      near(bull ? s.zoneTop : s.zoneBottom, p(103.5));
      near(bull ? s.zoneBottom : s.zoneTop, p(103.0));
      expect(s.demand.time).toBe(v[29].openTime);
      expect(zoneName(s)).toBe("area of 1");
      const t = must(findModel(r, "triggered", 2)).setup;
      expect(t.retest.time).toBe(v[36].openTime);
      near(t.target, p(106.8));
      near(t.target, level3BodyOf(v, t));
      r.form(formingOf(v[37]));
      near(must(findModel(r, "entered", 2)).setup.entry, p(103.4));
      r.closeAll(v, v.length);
      expect(findModel(r, "target", 2)).not.toBeNull();
      near(bull ? must(findModel(r, "armed", 1)).setup.zoneBottom : must(findModel(r, "armed", 1)).setup.zoneTop, p(100.0));
      expect(findModel(r, "entered", 1)).toBeNull();
      const through = new Run(all());
      through.closeAll(M(bull)(edit(model2Bullish(), 36, 104.0, 104.1, 102.7, 102.8)), 40);
      expect(invalidNote(through, 2)).toBe(bull ? "a candle closed below the area of 1" : "a candle closed above the area of 1");
      const off = new Run({ ...all(), model2: false });
      off.closeAll(v, 39);
      expect(findModel(off, "armed", 2)).toBeNull();
      expect(findModel(off, "armed", 1)).not.toBeNull();
    });

    it(`Model 3 (${dir(bull)}): the area of 1 with the BOS candle's own gap`, () => {
      const v = M(bull)(model3Bullish());
      const r = new Run(all());
      r.closeAll(v, 29);
      expect(findModel(r, "armed", 3)).toBeNull();
      r.closeAll(v, 30);
      const s = must(findModel(r, "armed", 3)).setup;
      expect(s.id).toBe(`m3:${sideName(bull)}${v[22].openTime}`);
      near(bull ? s.gapBottom : s.gapTop, p(102.8));
      near(bull ? s.gapTop : s.gapBottom, p(103.2));
      expect(s.gapTime).toBe(v[28].openTime);
      near(s.level3.price, p(105.4));
      r.closeAll(v, 35);
      const t = must(findModel(r, "triggered", 3)).setup;
      expect(t.retest.time).toBe(v[34].openTime);
      expect(bull ? t.stop < 102.8 && t.stop > 102.0 : t.stop > 200 - 102.8 && t.stop < 200 - 102.0).toBe(true);
      r.form(formingOf(v[35]));
      near(must(findModel(r, "entered", 3)).setup.entry, p(103.4));
      r.closeAll(v, v.length);
      expect(findModel(r, "target", 3)).not.toBeNull();
      // Tested before Level 3 formed.
      const early = model3Bullish().slice(0, 29);
      edit(early, 29, 104.4, 104.5, 103.2, 104.3);
      edit(early, 30, 104.3, 104.4, 103.1, 103.4);
      edit(early, 31, 103.4, 105.0, 103.3, 104.9);
      const q = new Run(all());
      q.closeAll(M(bull)(early), early.length);
      expect(findModel(q, "armed", 3)).not.toBeNull();
      expect(invalidNote(q, 3)).toBe("the area of 1 was tested before Level 3 formed (no leg after the BOS)");
    });

    it(`Model 4 (${dir(bull)}): the MCOB with a gap after it; Model 1 leaves it`, () => {
      const v = M(bull)(model4Bullish());
      const r = new Run(all());
      r.closeAll(v, 29);
      const s = must(findModel(r, "armed", 4)).setup;
      expect(s.id).toBe(`m4:${sideName(bull)}${v[22].openTime}`);
      expect(s.demand.time).toBe(v[25].openTime);
      near(bull ? s.gapBottom : s.gapTop, p(101.4));
      near(bull ? s.gapTop : s.gapBottom, p(101.6));
      expect(zoneName(s)).toBe("MCOB zone");
      r.closeAll(v, 35);
      const t = must(findModel(r, "triggered", 4)).setup;
      expect(t.retest.time).toBe(v[34].openTime);
      expect(bull ? t.stop < 100.0 && t.stop > 99.0 : t.stop > 100.0 && t.stop < 101.0).toBe(true);
      r.form(formingOf(v[35]));
      near(must(findModel(r, "entered", 4)).setup.entry, p(101.3));
      r.closeAll(v, v.length);
      expect(findModel(r, "target", 4)).not.toBeNull();
      // On Model 1's chart Model 4 takes the structure.
      const one = new Run(all());
      one.closeAll(M(bull)(bullish()), 37);
      expect(findModel(one, "armed", 1)).toBeNull();
      expect(invalidNote(one, 1)).toBe("Model 4's structure: a fair value gap followed the MCOB");
      expect(findModel(one, "entered", 4)).not.toBeNull();
      // The BOS candle's own gap: Model 1 armed, then left when it completes.
      const own = M(bull)(edit(bullish(), 28, 102.7, 104.6, 101.5, 104.4));
      const q = new Run(all());
      q.closeAll(own, 29);
      expect(findModel(q, "armed", 1)).not.toBeNull();
      expect(findModel(q, "armed", 4)).toBeNull();
      q.closeAll(own, 30);
      expect(findModel(q, "armed", 4)).not.toBeNull();
      expect(invalidNote(q, 1)).toBe("Model 4's structure: a fair value gap followed the MCOB");
    });

    it(`Model 5 (${dir(bull)}): the SCOB on the area of 1`, () => {
      const v = M(bull)(model5Bullish());
      const r = new Run(all());
      r.closeAll(v, 31);
      expect(findModel(r, "armed", 5)).toBeNull();
      r.closeAll(v, 32);
      const s = must(findModel(r, "armed", 5)).setup;
      expect(s.id).toBe(`m5:${sideName(bull)}${v[22].openTime}`);
      expect(s.demand.time).toBe(v[29].openTime);
      near(bull ? s.zoneTop : s.zoneBottom, p(103.3));
      near(bull ? s.gapTop : s.gapBottom, p(104.4));
      expect(zoneName(s)).toBe("SCOB zone");
      expect(findModel(r, "armed", 4)).toBeNull();
      r.closeAll(v, 37);
      expect(must(findModel(r, "triggered", 5)).setup.retest.time).toBe(v[36].openTime);
      r.form(formingOf(v[37]));
      near(must(findModel(r, "entered", 5)).setup.entry, p(103.6));
      r.closeAll(v, v.length);
      expect(findModel(r, "target", 5)).not.toBeNull();
    });
  }
});

// The hand-over: a setup of Models 2 to 5 invalidated leaves its structure
// to Model 1 (held back behind Model 4, or armed beside Models 2, 3 and 5).
describe("SBT hand-over to Model 1", () => {
  const oneAndFour = (): Settings => ({ ...modelOne(), model4: true });
  const lastModel = (r: Run, kind: string, model: number): Event | null =>
    [...r.events].reverse().find((e) => e.kind === kind && e.setup.model === model) ?? null;
  const countModel = (r: Run, kind: string, model: number) => r.events.filter((e) => e.kind === kind && e.setup.model === model).length;
  const setupOf = (r: Run, id: string): Setup | null => r.engine.setups().find((s) => s.id === id) ?? null;
  const plus = (v: Candle[], rows: [number, number, number, number, number][]) => {
    for (const [i, o, h, l, c] of rows) edit(v, i, o, h, l, c);
    return v;
  };

  for (const bull of [true, false]) {
    const p = P(bull);
    const oneId = `${sideName(bull)}${bullish()[22].openTime}`;

    it(`Model 1 is held back while Model 4 has the structure (${dir(bull)})`, () => {
      const r = new Run(oneAndFour());
      r.closeAll(M(bull)(handOverBullish()), 30);
      expect(findModel(r, "armed", 1)).not.toBeNull();
      expect(findModel(r, "armed", 4)).not.toBeNull();
      expect(invalidNote(r, 1)).toBe("Model 4's structure: a fair value gap followed the MCOB");
      const one = must(setupOf(r, oneId));
      expect(one.status).toBe(Status.Invalidated);
      expect(one.standby).toBe(true);
    });

    it(`Model 4 invalidated: the structure carries on as Model 1, armed (${dir(bull)})`, () => {
      const v = M(bull)(plus(handOverBullish(), [
        [33, 103.2, 103.4, 101.5, 101.6], [34, 101.6, 101.7, 101.2, 101.3], [35, 101.3, 103.0, 101.2, 102.9], [36, 102.9, 106.6, 102.8, 106.2],
      ]));
      const r = new Run(oneAndFour());
      r.closeAll(v, 34);
      const four = must(lastModel(r, "invalidated", 4));
      expect(four.setup.handedTo).toBe(1);
      expect(four.setup.note).toBe(bull ? "a candle closed below the MCOB zone" : "a candle closed above the MCOB zone");
      const taken = must(lastModel(r, "armed", 1));
      expect(taken.setup.shiftedFrom).toBe(4);
      expect(taken.setup.id).toBe(oneId);
      expect(taken.setup.note).toBe("");
      expect(taken.setup.level3Confirmed).toBe(true);
      near(taken.setup.level3.price, p(106.5));
      expect(taken.setup.updated).toBe(v[33].openTime);
      expect(countModel(r, "armed", 1)).toBe(2);
      const one = must(setupOf(r, oneId));
      expect(one.status).toBe(Status.Armed);
      expect(one.standby).toBe(false);
      r.closeAll(v, 35);
      expect(must(findModel(r, "triggered", 1)).setup.retest.time).toBe(v[34].openTime);
      r.closeAll(v, v.length);
      const entry = must(findModel(r, "entered", 1));
      expect(entry.setup.shiftedFrom).toBe(4);
      near(entry.setup.entry, p(101.3));
      expect(findModel(r, "target", 1)).not.toBeNull();
      expect(findModel(r, "entered", 4)).toBeNull();
    });

    it(`the candle that invalidates Model 4 retests the Level 2 zone: Model 1 triggers at once (${dir(bull)})`, () => {
      const v = M(bull)(plus(handOverBullish(), [
        [33, 103.2, 103.4, 101.0, 101.2], [34, 101.2, 103.0, 101.1, 102.9], [35, 102.9, 106.6, 102.8, 106.2],
      ]));
      const r = new Run(oneAndFour());
      r.closeAll(v, 34);
      expect(must(lastModel(r, "invalidated", 4)).setup.handedTo).toBe(1);
      expect(countModel(r, "armed", 1)).toBe(1);
      const trig = must(findModel(r, "triggered", 1)).setup;
      expect(trig.shiftedFrom).toBe(4);
      expect(trig.retest.time).toBe(v[33].openTime);
      near(trig.target, p(105.8));
      near(trig.target, level3BodyOf(v, trig));
      expect(bull ? trig.stop < 100.0 : trig.stop > 100.0).toBe(true);
      r.closeAll(v, v.length);
      near(must(findModel(r, "entered", 1)).setup.entry, p(101.2));
      expect(findModel(r, "target", 1)).not.toBeNull();
    });

    it(`Model 4 trades the structure: Model 1 never takes it (${dir(bull)})`, () => {
      const v = M(bull)(plus(handOverBullish(), [[33, 103.2, 103.4, 101.3, 102.0], [34, 102.0, 102.1, 101.0, 101.2]]));
      const r = new Run(oneAndFour());
      r.closeAll(v, v.length);
      expect(findModel(r, "triggered", 4)).not.toBeNull();
      expect(findModel(r, "entered", 4)).not.toBeNull();
      expect(countModel(r, "armed", 1)).toBe(1);
      expect(findModel(r, "triggered", 1)).toBeNull();
      const one = must(setupOf(r, oneId));
      expect(one.status).toBe(Status.Invalidated);
      expect(one.standby).toBe(false);
    });

    it(`a close through the Level 2 zone too: the structure is closed (${dir(bull)})`, () => {
      const r = new Run(oneAndFour());
      r.closeAll(M(bull)(plus(handOverBullish(), [[33, 103.2, 103.4, 99.7, 99.8]])), 40);
      expect(must(lastModel(r, "invalidated", 4)).setup.handedTo).toBe(0);
      expect(countModel(r, "armed", 1)).toBe(1);
      const one = must(setupOf(r, oneId));
      expect(one.status).toBe(Status.Invalidated);
      expect(one.standby).toBe(false);
    });

    it(`held back from the BOS when the gap after the MCOB is complete there (${dir(bull)})`, () => {
      const v = M(bull)(plus(handOverBullish().slice(0, 28), [
        [28, 101.9, 103.4, 101.8, 103.3], [29, 103.3, 105.0, 102.9, 104.8], [30, 104.8, 106.5, 104.6, 105.2],
        [31, 105.2, 105.6, 104.0, 104.2], [32, 104.2, 104.4, 103.0, 103.2], [33, 103.2, 103.4, 101.5, 101.6],
      ]));
      const r = new Run(oneAndFour());
      r.closeAll(v, 30);
      expect(findModel(r, "armed", 4)).not.toBeNull();
      expect(findModel(r, "armed", 1)).toBeNull();
      expect(must(findModel(r, "invalidated", 1)).setup.standby).toBe(true);
      r.closeAll(v, v.length);
      expect(must(lastModel(r, "armed", 1)).setup.shiftedFrom).toBe(4);
      expect(must(lastModel(r, "invalidated", 4)).setup.handedTo).toBe(1);
    });

    it(`a newer break of structure: never handed on (${dir(bull)})`, () => {
      const r = new Run(oneAndFour());
      r.closeAll(M(bull)(plus(handOverBullish(), [[33, 103.2, 107.2, 103.1, 107.0], [34, 107.0, 107.1, 101.5, 101.6]])), 40);
      const four = must(findModel(r, "invalidated", 4)).setup;
      expect(four.note).toBe("a newer break of structure replaced its structure");
      expect(four.handedTo).toBe(0);
      expect(r.events.some((e) => e.kind === "armed" && e.setup.id === oneId && e.setup.shiftedFrom === 4)).toBe(false);
    });

    it(`Model 3 invalidated beside an armed Model 1: carried on as Model 1 (${dir(bull)})`, () => {
      const v = M(bull)(plus(model3Bullish().slice(0, 34), [
        [34, 103.8, 103.9, 102.6, 102.7], [35, 102.7, 102.8, 101.2, 101.3], [36, 101.3, 103.0, 101.2, 102.9],
      ]));
      const r = new Run({ ...modelOne(), model3: true });
      r.closeAll(v, 35);
      expect(must(findModel(r, "invalidated", 3)).setup.handedTo).toBe(1);
      const one = must(setupOf(r, oneId));
      expect(one.status).toBe(Status.Armed);
      expect(one.shiftedFrom).toBe(3);
      r.closeAll(v, v.length);
      expect(must(findModel(r, "entered", 1)).setup.shiftedFrom).toBe(3);
    });

    it(`Model 1 off: nothing carries the structure on (${dir(bull)})`, () => {
      const r = new Run({ ...modelOne(), model1: false, model3: true });
      r.closeAll(M(bull)(plus(model3Bullish().slice(0, 34), [[34, 103.8, 103.9, 102.6, 102.7]])), 40);
      expect(must(findModel(r, "invalidated", 3)).setup.handedTo).toBe(0);
    });

    it(`only Models 2 to 5 are handed on, and only to Model 1 (${dir(bull)})`, () => {
      const r = new Run(all());
      r.closeAll(M(bull)(handOverBullish()), 33);
      r.closeAll(M(bull)(bullish()), 37);
      for (const e of r.events) {
        if (e.setup.handedTo) expect(e.kind === "invalidated" && e.setup.model >= 2 && e.setup.model <= 5).toBe(true);
        if (e.setup.shiftedFrom) expect(e.setup.model).toBe(1);
      }
    });
  }
});

describe("SBT Models 7 to 10", () => {
  for (const bull of [true, false]) {
    const p = P(bull);
    it(`7A (${dir(bull)}): the area of 2 after a support`, () => {
      const v = M(bull)(model7aBullish());
      const r = new Run({ ...all(), model4: false });
      r.closeAll(v, 31);
      const a = must(findModel(r, "armed", 71)).setup;
      expect(a.id).toBe(`m7a:${sideName(bull)}${v[22].openTime}`);
      expect(zoneName(a)).toBe("area of 2");
      expect(findModel(r, "armed", 72)).toBeNull();
      tradeOf(v, bull, 71, 38, 101.3, 105.8, 99.0, 100.0, r);
      const t = must(findModel(r, "triggered", 71)).setup;
      expect(t.induced && !t.inducedByOb).toBe(true);
      expect(t.inducement.time).toBe(v[34].openTime);
      near(t.inducement.price, p(103.0));
      // A straight pullback, no support: the test ends it.
      const straight = model7aBullish();
      edit(straight, 35, 103.2, 103.3, 102.4, 102.6);
      edit(straight, 36, 102.6, 102.7, 101.9, 102.0);
      edit(straight, 37, 102.0, 102.1, 101.6, 101.8);
      const q = new Run(all());
      q.closeAll(M(bull)(straight), straight.length);
      expect(invalidNote(q, 71)).toBe(bull ? "the area of 2 was tested before a support formed above it"
                                           : "the area of 2 was tested before a resistance formed above it");
      // A support made before the final Level 3 does not count.
      const early = new Run(all());
      early.closeAll(M(bull)(model7aEarlySupport()), 40);
      expect(findModel(early, "triggered", 71)).toBeNull();
    });

    it(`7B (${dir(bull)}): the area of 2 after an IDM order block`, () => {
      const v = M(bull)(model7bBullish());
      const r = new Run(all());
      r.closeAll(v, 33);
      const a = must(findModel(r, "armed", 72)).setup;
      expect(a.id).toBe(`m7b:${sideName(bull)}${v[22].openTime}`);
      expect(a.induced && a.inducedByOb).toBe(true);
      expect(a.inducement.time).toBe(v[30].openTime);
      near(bull ? a.inducementBottom : a.inducementTop, p(101.9));
      near(bull ? a.inducementTop : a.inducementBottom, p(102.6));
      tradeOf(v, bull, 72, 38, 101.3, 105.8, 99.0, 100.0, r);
      expect(findModel(r, "entered", 71)).toBeNull();
    });

    it(`8A (${dir(bull)}): the area of 1 after a support`, () => {
      const v = M(bull)(model8aBullish());
      const r = new Run(all());
      r.closeAll(v, 29);
      const a = must(findModel(r, "armed", 81)).setup;
      expect(a.id).toBe(`m8a:${sideName(bull)}${v[22].openTime}`);
      near(bull ? a.zoneBottom : a.zoneTop, p(103.0));
      near(bull ? a.zoneTop : a.zoneBottom, p(103.5));
      tradeOf(v, bull, 81, 36, 103.4, 106.2, 102.0, 103.0, r);
      expect(must(findModel(r, "triggered", 81)).setup.inducement.time).toBe(v[32].openTime);
      expect(invalidNote(r, 82)).toBe("the area of 1 was tested before an order block formed above it");
      expect(invalidNote(r, 9)).toBe(bull ? "a support formed above the area of 1: an inducement (Model 8)"
                                          : "a resistance formed below the area of 1: an inducement (Model 8)");
      // A PD array on the area of 1 (Model 5's SCOB): none of 8A, 8B, 9.
      const pd = new Run(all());
      pd.closeAll(M(bull)(model5Bullish()), 39);
      for (const m of [81, 82, 9]) expect(findModel(pd, "armed", m)).toBeNull();
      // The BOS candle's own gap on the area of 1 ends them.
      const gap = new Run(all());
      gap.closeAll(M(bull)(model3Bullish()), 30);
      expect(findModel(gap, "armed", 81)).not.toBeNull();
      expect(invalidNote(gap, 81)).toBe("a fair value gap is on the area of 1");
    });

    it(`8B (${dir(bull)}): the area of 1 after an IDM order block`, () => {
      const v = M(bull)(model8bBullish());
      const r = new Run(all());
      r.closeAll(v, 31);
      expect(must(findModel(r, "armed", 82)).setup.induced).toBe(false);
      tradeOf(v, bull, 82, 35, 103.4, 106.4, 102.0, 103.0, r);
      const t = must(findModel(r, "triggered", 82)).setup;
      expect(t.induced && t.inducedByOb).toBe(true);
      expect(t.inducement.time).toBe(v[30].openTime);
      near(bull ? t.inducementBottom : t.inducementTop, p(104.6));
      expect(findModel(r, "entered", 81)).toBeNull();
      expect(invalidNote(r, 9)).toBe(bull ? "an order block formed above the area of 1: an inducement (Model 8)"
                                          : "an order block formed below the area of 1: an inducement (Model 8)");
    });

    it(`9 (${dir(bull)}): the previous PD array, both conditions`, () => {
      const v = M(bull)(model9Bullish());
      const r = new Run(all());
      r.closeAll(v, 29);
      const a = must(findModel(r, "armed", 9)).setup;
      expect(a.id).toBe(`m9:${sideName(bull)}${v[22].openTime}`);
      near(bull ? a.gapBottom : a.gapTop, p(101.4));
      near(bull ? a.gapTop : a.gapBottom, p(102.8));
      // Just below the PD array's top (102.8) by the buffer, inside it.
      tradeOf(v, bull, 9, 34, 103.2, 106.6, 101.4, 102.8, r);
      expect(findModel(r, "entered", 81)).toBeNull();
      // The 2nd condition: closes below the area of 1, then back in it.
      const second = model9Bullish();
      edit(second, 34, 103.8, 103.9, 102.6, 102.9);
      edit(second, 35, 102.9, 103.4, 102.7, 103.2);
      edit(second, 36, 103.2, 104.8, 103.1, 104.7);
      edit(second, 37, 104.7, 107.2, 104.6, 107.1);
      const w = M(bull)(second);
      const wait = new Run(all());
      wait.closeAll(w, 35);
      expect(findModel(wait, "triggered", 9)).toBeNull();
      tradeOf(w, bull, 9, 35, 103.2, 106.6, 101.4, 102.8, new Run(all()));
      // Closing beyond the area's far edge is not within it.
      const beyond = new Run(all());
      beyond.closeAll(M(bull)(edit(model9Bullish(), 34, 103.8, 103.9, 102.6, 103.7)), 35);
      expect(findModel(beyond, "triggered", 9)).toBeNull();
      // A close below the PD array ends it.
      const below = new Run(all());
      below.closeAll(M(bull)(edit(model9Bullish(), 34, 103.8, 103.9, 101.2, 101.3)), 37);
      expect(invalidNote(below, 9)).toBe(bull ? "a candle closed below the previous PD array" : "a candle closed above the previous PD array");
    });

    it(`10 (${dir(bull)}): the area of 2's previous PD array`, () => {
      const v = M(bull)(model10Bullish());
      const r = new Run(all());
      r.closeAll(v, 33);
      const a = must(findModel(r, "armed", 10)).setup;
      expect(a.id).toBe(`m10:${sideName(bull)}${v[24].openTime}`);
      expect(zoneName(a)).toBe("area of 2");
      expect(a.zoneTime).toBe(v[27].openTime);
      near(bull ? a.gapBottom : a.gapTop, p(101.6));
      near(bull ? a.gapTop : a.gapBottom, p(102.3));
      // Just below the PD array's top (102.3) by the buffer, inside it.
      tradeOf(v, bull, 10, 39, 103.0, 107.2, 101.6, 102.3, r);
      expect(findModel(r, "entered", 71)).toBeNull();
      const induced = model10Bullish();
      edit(induced, 37, 105.2, 106.8, 105.1, 106.6);
      edit(induced, 38, 106.6, 106.7, 103.6, 103.7);
      const q = new Run(all());
      q.closeAll(M(bull)(induced), induced.length);
      expect(invalidNote(q, 10)).toBe(bull ? "a support formed above the area of 2: an inducement (Model 7)"
                                           : "a resistance formed below the area of 2: an inducement (Model 7)");
      const off = new Run({ ...all(), model10: false });
      off.closeAll(v, 42);
      expect(findModel(off, "armed", 10)).toBeNull();
    });

    it(`10 (${dir(bull)}): a sweep of the mitigation, then a close in the area of 2`, () => {
      // The mitigation: the test of the area of 2 before the BOS (30, its low
      // 103.0). After Level 3, 39 sweeps below it (102.9; not down to the PD
      // array at 102.3) and closes in the area of 2 (103.2): Model 10 trades,
      // the stop beyond the sweep, the area of 2 and Level 2 (102.6).
      const swept = model10Bullish();
      edit(swept, 39, 103.7, 103.8, 102.9, 103.2);
      edit(swept, 40, 103.2, 104.6, 103.1, 104.5);
      const w = M(bull)(swept);
      const r = new Run(all());
      r.closeAll(w, 33);
      near(must(findModel(r, "armed", 10)).setup.mitigation, p(103.0));
      r.closeAll(w, 40);
      const t = must(findModel(r, "triggered", 10)).setup;
      expect(t.swept && !t.pdTouched).toBe(true);
      near(t.sweepExtreme, p(102.9));
      expect(t.retest.time).toBe(w[39].openTime);
      near(t.target, p(107.2));
      near(t.target, level3BodyOf(w, t));
      if (bull) expect(t.stop < 102.6 && t.stop > 101.9).toBe(true);
      else expect(t.stop > 200 - 102.6 && t.stop < 200 - 101.9).toBe(true);
      r.closeAll(w, w.length);
      near(must(findModel(r, "entered", 10)).setup.entry, p(103.2));
      expect(findModel(r, "target", 10)).not.toBeNull();
      // No sweep: 39 stays above the mitigation (103.1): it waits.
      const held = model10Bullish();
      edit(held, 39, 103.7, 103.8, 103.1, 103.2);
      edit(held, 40, 103.2, 104.6, 103.1, 104.5);
      const q = new Run(all());
      q.closeAll(M(bull)(held), 41);
      expect(findModel(q, "triggered", 10)).toBeNull();
    });
  }

  it("each of 7A to 10 can be switched off", () => {
    const off: Settings = { ...all(), model7a: false, model7b: false, model8a: false, model8b: false, model9: false, model10: false };
    for (const bull of [true, false]) {
      for (const v of [model7aBullish(), model7bBullish(), model8aBullish(), model8bBullish(), model9Bullish()]) {
        const r = new Run(off);
        r.closeAll(M(bull)(v), v.length);
        for (const m of [71, 72, 81, 82, 9]) expect(findModel(r, "armed", m)).toBeNull();
      }
    }
  });
});

// ---- the trader's conditions and the shared validation ----

describe("SBT conditions and shared validation", () => {
  it("the trader's conditions when Models 1 to 5 do not apply", () => {
    for (const bull of [true, false]) {
      const noteOf = (r: Run, model: number, kind: string) => findModel(r, kind, model)?.setup.note ?? "(none)";
      const off: Settings = { ...all(), conditions: false };
      const r = new Run(all());
      r.closeAll(M(bull)(model7aBullish()), 40);
      expect(findModel(r, "armed", 1)).toBeNull();
      expect(noteOf(r, 1, "invalidated")).toBe("the Level 2 zone was already tested before the BOS (mitigated)");
      const m4 = model4Bullish().slice(0, 28);
      edit(m4, 28, 102.7, 103.0, 101.3, 102.9);
      edit(m4, 29, 102.9, 104.6, 102.8, 104.4);
      edit(m4, 30, 104.4, 106.0, 104.2, 105.8);
      const q = new Run(all());
      q.closeAll(M(bull)(m4), m4.length);
      expect(noteOf(q, 4, "invalidated")).toBe("the MCOB zone was already tested before the BOS (mitigated)");
      const q2 = new Run(off);
      q2.closeAll(M(bull)(m4), m4.length);
      expect(findModel(q2, "armed", 4)).not.toBeNull();
      const second = M(bull)(edit(bullish(), 29, 104.4, 106.0, 101.3, 105.8));
      const t = new Run(modelOne());
      t.closeAll(second, second.length);
      expect(noteOf(t, 1, "invalidated")).toBe("the market came back to the Level 2 zone a second time");
      const t2 = new Run({ ...modelOne(), conditions: false });
      t2.closeAll(second, second.length);
      expect(findModel(t2, "triggered", 1)).not.toBeNull();
      const old = bullish().slice(0, 32);
      edit(old, 32, 104.2, 104.4, 103.4, 103.6);
      edit(old, 33, 103.6, 103.8, 103.1, 103.3);
      edit(old, 34, 103.3, 104.8, 103.2, 104.6);
      edit(old, 35, 104.6, 106.0, 104.5, 105.8);
      edit(old, 36, 105.8, 107.4, 105.7, 107.2);
      const u = new Run(modelOne());
      u.closeAll(M(bull)(old), old.length);
      const id = sideName(bull) + old[30].openTime;
      const ev = must(u.events.find((e) => e.setup.model === 1 && e.setup.id === id));
      expect(ev.kind).toBe("invalidated");
      expect(ev.setup.note).toBe("the area of 2 overlaps the previous structure's area of 1");
    }
  });

  it("a pullback must reach minCorrectionAtr before its high is a Level 1", () => {
    for (const bull of [true, false]) {
      const d = dir(bull);
      const v = bullish().slice(0, 30);
      edit(v, 30, 105.8, 106.5, 105.7, 106.3);
      edit(v, 31, 106.3, 106.4, 105.6, 105.65);
      edit(v, 32, 105.65, 107.5, 105.6, 107.3);
      edit(v, 33, 107.3, 107.4, 105.0, 105.2);
      const w = M(bull)(v);
      const r = new Run(all());
      r.closeAll(w, 32);
      expect(r.engine.atr()).toBeGreaterThan(0.9);
      expect(r.engine.leg(d).index).toBeGreaterThanOrEqual(0);
      near(r.engine.leg(d).price, P(bull)(106.5));
      r.closeAll(w, 33);
      near(r.engine.leg(d).price, P(bull)(107.5));
      const q = new Run(all());
      q.closeAll(w, 34);
      expect(q.engine.leg(d).index).toBeLessThan(0);
      near(q.engine.candidate(d).price, P(bull)(107.5));
      const any = new Run({ ...all(), minCorrectionAtr: 0 });
      any.closeAll(w, 32);
      expect(any.engine.leg(d).index).toBeLessThan(0);
      near(any.engine.candidate(d).price, P(bull)(106.5));
    }
  });

  it("the three impulse-correction patterns", () => {
    for (const bull of [true, false]) {
      const m = M(bull);
      expect(impulseCorrection(m([k(10, 10.5, 9, 9.2), k(9.2, 10.8, 9.1, 10.7)]), 0, 1, bull)).toBe(1);
      expect(impulseCorrection(m([k(10, 10.5, 9, 9.2), k(9.2, 10.4, 9.1, 10.3)]), 0, 1, bull)).toBe(0);
      const longer = m([k(9.5, 10.5, 9.4, 10.4), k(10.4, 10.5, 9.0, 9.2), k(9.2, 9.9, 9.1, 9.8), k(9.8, 10.4, 9.7, 10.3), k(10.3, 10.9, 10.2, 10.8)]);
      expect(impulseCorrection(longer, 1, 4, bull)).toBe(3); // the inside bar rule
      expect(impulseCorrection(longer, 1, 4, bull, false)).toBe(1); // a longer impulse
      expect(impulseCorrection(longer, 1, 3, bull, false)).toBe(0);
      const hammer = m([k(9.5, 10.5, 9.4, 10.4), k(10.4, 10.5, 9.4, 9.5), k(9.5, 9.9, 9.0, 9.8), k(9.8, 10.7, 9.7, 10.6)]);
      expect(impulseCorrection(hammer, 2, 3, bull)).toBe(0);
      expect(impulseCorrection(hammer, 2, 3, bull, false)).toBe(1);
      const two = m([k(9.6, 10.4, 9.4, 10.3), k(10.3, 10.5, 9.5, 9.6), k(9.6, 9.8, 9.0, 9.1), k(9.1, 9.7, 9.05, 9.6), k(9.6, 10.7, 9.5, 10.6)]);
      expect(impulseCorrection(two, 2, 4, bull)).toBe(2);
      expect(impulseCorrection(two, 2, 3, bull)).toBe(0);
      const notBeyond = m([k(9.6, 10.4, 9.4, 10.3), k(10.3, 10.5, 9.5, 9.6), k(9.6, 9.8, 9.0, 9.1), k(9.1, 9.85, 9.05, 9.7), k(9.7, 10.4, 9.5, 10.3)]);
      expect(impulseCorrection(notBeyond, 2, 4, bull)).toBe(0);
      const three = m([k(10.4, 11.0, 10.3, 10.9), k(10.9, 11.0, 10.0, 10.2), k(10.2, 10.3, 9.5, 9.6), k(9.6, 9.8, 9.0, 9.1), k(9.1, 11.5, 9.05, 11.4)]);
      expect(impulseCorrection(three, 3, 4, bull)).toBe(0);
      const inside = m([k(10.4, 11.0, 10.3, 10.9), k(10.9, 11.0, 10.0, 10.2), k(10.2, 10.3, 9.0, 9.2), k(9.8, 10.0, 9.1, 9.3), k(9.3, 11.5, 9.2, 11.4)]);
      expect(impulseCorrection(inside, 2, 4, bull)).toBe(3);
      const notInside = m([k(10.4, 11.0, 10.3, 10.9), k(10.9, 11.0, 10.0, 10.2), k(10.2, 10.3, 9.0, 9.2), k(9.8, 10.0, 8.9, 9.3), k(9.3, 11.5, 9.2, 11.4)]);
      expect(impulseCorrection(notInside, 3, 4, bull)).toBe(0);
      expect(impulseCorrection(m([k(9, 9.6, 8.9, 9.5), k(9.5, 10.0, 9.4, 9.9), k(9.9, 10.5, 9.8, 10.4)]), 0, 2, bull)).toBe(0);
    }
  });

  const shiftUp = "WAIT: momentum shift: the bearish trend is broken (a close above its last lower high); not traded, the next bullish BOS is";
  const shiftDown = "WAIT: momentum shift: the bullish trend is broken (a close below its last higher low); not traded, the next bearish BOS is";
  const charts: [number, () => Candle[]][] = [
    [1, bullish], [2, model2Bullish], [3, model3Bullish], [4, model4Bullish], [5, model5Bullish], [71, model7aBullish],
    [72, model7bBullish], [81, model8aBullish], [82, model8bBullish], [9, model9Bullish], [10, model10Bullish],
  ];
  for (const [model, chart] of charts) {
    it(`Model ${modelLabel(model)}: the momentum shift waits, the next BOS is traded as the model's own`, () => {
      for (const bull of [true, false]) {
        const slow = model === 71 || model === 72 || model === 10;
        const r = new Run({ ...only(model), strictImpulse: !slow });
        const v = M(bull)(trended(chart()));
        r.closeAll(v, v.length);
        expect(must(r.find("wait")).setup.note).toBe(bull ? shiftUp : shiftDown);
        const e = must(findModel(r, "entered", model)).setup;
        expect(findModel(r, "target", model)).not.toBeNull();
        const plain = new Run({ ...only(model), validation: false });
        const u = M(bull)(chart());
        plain.closeAll(u, u.length);
        const own = must(findModel(plain, "entered", model)).setup;
        near(e.entry, own.entry);
        near(e.target, own.target);
        // The same stop (the ATR of the longer chart differs a little), unless
        // the earlier structure in front left a previous PD array beyond the
        // zone where the chart alone has none (the models of the area of 2
        // without their own: 1, 4, 7A and 7B, its PD array 98.6..99.4): then
        // just below that one's top (bearish: above its bottom).
        const same = e.previousTop === own.previousTop && e.previousBottom === own.previousBottom;
        const areaOf2 = model === 1 || model === 4 || model === 71 || model === 72;
        expect(same).toBe(!areaOf2);
        if (areaOf2)
          near(bull ? e.previousTop : 200 - e.previousBottom, 99.4);
        if (same)
          near(e.stop, own.stop, 0.05);
        else
          expect(bull ? e.stop < e.previousTop && e.stop > e.previousTop - 1
                      : e.stop > e.previousBottom && e.stop < e.previousBottom + 1).toBe(true);
        expect(e.zoneTop === own.zoneTop && e.zoneBottom === own.zoneBottom).toBe(true);
        if (slow) {
          const strict = new Run(only(model));
          strict.closeAll(v, v.length);
          expect(findModel(strict, "entered", model)).toBeNull();
        }
        const shift = new Run(only(model));
        shift.closeAll(u, u.length);
        const wait = must(shift.find("wait"));
        expect(wait.setup.note).toBe(bull ? shiftUp : shiftDown);
        expect(shift.events.some((x) => x.kind === "armed" && x.setup.bos.time === wait.setup.bos.time)).toBe(false);
      }
    });
  }

  it("the validation's result: momentum shift, HH/HL, invalid formation, switched off", () => {
    for (const bull of [true, false]) {
      const r = new Run(defaultSettings());
      r.closeAll(M(bull)(bullish()), 29);
      expect(r.count("wait")).toBe(1);
      const check = r.engine.validation();
      expect(!check.passed && check.momentumShift).toBe(true);
      expect(check.reason).toBe((bull ? shiftUp : shiftDown).slice(6));
      near(check.msHigh, P(bull)(103.5));
      near(check.msLow, P(bull)(100.0));
      expect(check.pattern).toBe(3);
      const t = new Run(defaultSettings());
      t.closeAll(M(bull)(trended(bullish())), 15 + 29);
      const c2 = t.engine.validation();
      expect(c2.passed && c2.trend && c2.pattern === 3 && !c2.momentumShift).toBe(true);
      near(c2.previousLevel2, P(bull)(96.2));
      near(c2.msLow, P(bull)(96.2));
      near(c2.msHigh, P(bull)(98.0));
      expect(t.events.filter((e) => e.kind === "armed" && e.setup.bos.time === c2.time).length).toBeGreaterThanOrEqual(2);
      const bad = bullish();
      edit(bad, 26, 100.3, 101.3, 100.2, 101.2);
      edit(bad, 27, 101.2, 101.5, 100.8, 100.9);
      edit(bad, 28, 100.9, 104.6, 100.8, 104.4);
      const q = new Run(only(1));
      q.closeAll(M(bull)(trended(bad)), 15 + 29);
      expect(q.engine.validation().pattern).toBe(0);
      expect(q.engine.validation().reason).toBe("no valid impulse-correction at Level 2 (none of the three patterns)");
      expect(findModel(q, "armed", 1)).toBeNull();
      edit(bad, 27, 101.2, 101.6, 101.1, 101.5);
      const q2 = new Run(only(1));
      q2.closeAll(M(bull)(trended(bad)), 15 + 29);
      expect(q2.engine.validation().passed).toBe(true);
      expect(q2.engine.validation().pattern).toBe(3);
      expect(findModel(q2, "armed", 1)).not.toBeNull();
      const low = trended(bullish()).slice(0, 15 + 37);
      for (const [i, o, h, l, c] of [
        [37, 106.2, 106.3, 104.5, 104.7], [38, 104.7, 105.0, 104.0, 104.9], [39, 104.9, 105.0, 101.0, 101.2], [40, 101.2, 101.3, 99.5, 100.4],
        [41, 100.4, 103.0, 100.3, 102.9], [42, 102.9, 105.2, 102.8, 105.1], [43, 105.1, 106.8, 105.0, 106.7],
      ]) low.push(bar(15 + i, o, h, l, c));
      const w = M(bull)(low);
      const n = new Run(defaultSettings());
      n.closeAll(w, w.length);
      const c3 = n.engine.validation();
      expect(c3.time).toBe(w[w.length - 1].openTime);
      expect(!c3.momentumShift && !c3.passed && c3.pattern !== 0 && !c3.trend).toBe(true);
      expect(c3.reason).toBe(bull ? "Level 2 is not a higher low" : "Level 2 is not a lower high");
      const off = new Run({ ...defaultSettings(), validation: false, modelOrder: false }); // each model's own rules
      off.closeAll(M(bull)(bullish()), 37);
      expect(off.count("wait")).toBe(0);
      expect(findModel(off, "armed", 4)).not.toBeNull();
    }
  });
});

// ---- the parity fixture: the C++ engine's own output ----

// The order of the models: one trade at a time on a structure, the models
// read in line (1, 2, 3, 4, 5, 7A, 7B, 8A, 8B, 9, 10): the first one whose
// entry comes takes it; a stop hands it on to the next one at once, a target
// closes it (the C++ testModelOrder()).
// THE STOP OF EVERY MODEL: just below the previous PD array's top (bearish:
// just above its bottom), the nearest unbroken one of the setup's side beyond
// its zone; without one, beyond the zone as before.
describe("SBT stop at the previous PD array", () => {
  // Each model's own chart, alone: the previous PD array below its zone
  // (bullish; 0 0: none) and the stop just below its top by the buffer (a
  // quarter ATR, about 0.3 here). Models 1, 4, 7A and 7B find none below the
  // area of 2 on their charts: their stop stays beyond the zone and Level 2.
  const charts: [number, () => Candle[], number, number][] = [
    [2, model2Bullish, 102.8, 102.9], [3, model3Bullish, 101.6, 102.6], [5, model5Bullish, 101.6, 102.6],
    [81, model8aBullish, 101.4, 102.8], [82, model8bBullish, 101.4, 102.8], [9, model9Bullish, 101.4, 102.8],
    [10, model10Bullish, 101.6, 102.3], [1, bullish, 0, 0], [4, model4Bullish, 0, 0], [71, model7aBullish, 0, 0],
    [72, model7bBullish, 0, 0],
  ];
  for (const [model, chart, bottom, top] of charts) {
    it(`Model ${modelLabel(model)}`, () => {
      for (const bull of [true, false]) {
        const p = P(bull);
        const r = new Run({ ...only(model), validation: false }); // the chart alone
        const v = M(bull)(chart());
        r.closeAll(v, v.length);
        const s = must(findModel(r, "entered", model)).setup;
        if (top === 0) {
          expect(s.previousTop === 0 && s.previousBottom === 0).toBe(true);
          expect(bull ? s.stop < 100.0 && s.stop > 99.5 : s.stop > 100.0 && s.stop < 100.5).toBe(true);
          continue;
        }
        near(bull ? s.previousBottom : s.previousTop, p(bottom));
        near(bull ? s.previousTop : s.previousBottom, p(top));
        expect(bull ? s.previousTop < s.zoneBottom : s.previousBottom > s.zoneTop).toBe(true); // beyond the zone
        expect(bull ? s.stop < top && s.stop > top - 0.5 : s.stop > 200 - top && s.stop < 200 - top + 0.5).toBe(true);
        if (model === 9 || model === 10) // the PD array they wait for
          expect(s.previousTop === s.gapTop && s.previousBottom === s.gapBottom && s.previousTime === s.gapTime).toBe(true);
      }
    });
  }
  it("a fixed stop in pips still wins over it", () => {
    const r = new Run({ ...only(2), validation: false, fixedStop: 1.0 });
    const v = model2Bullish();
    r.closeAll(v, v.length);
    const s = must(findModel(r, "entered", 2)).setup;
    near(s.stop, s.entry - 1.0);
  });
});

describe("SBT order of the models", () => {
  const on: Settings = { ...all(), modelOrder: true };
  const trading = " is trading the structure (if its stop is hit, this model carries on)";
  const tested = "its zone was tested while SBT Model 2 was trading the structure (only the first test counts)";
  const modelSetup = (r: Run, model: number): Setup | null => r.engine.setups().find((s) => s.model === model) ?? null;
  // The model's event carried on from another model (its last one of that kind).
  const carried = (r: Run, kind: string, model: number) =>
    [...r.events].reverse().find((e) => e.kind === kind && e.setup.model === model && e.setup.shiftedFrom !== 0) ?? null;
  const M = (bull: boolean) => (v: Candle[]) => (bull ? v : mirror(v));

  it("reads the models in line, 1 to 10, and is on by default", () => {
    expect([1, 2, 3, 4, 5, 71, 72, 81, 82, 9, 10].map(modelPlace)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(modelPlace(6)).toBe(11);
    expect(defaultSettings().modelOrder).toBe(true);
  });

  for (const bull of [true, false]) {
    const side = bull ? "bullish" : "bearish";

    it(`${side}: Model 2, first in line on the test, takes the structure; its target closes the others`, () => {
      const v = M(bull)(model2Bullish());
      const r = new Run(on);
      r.closeAll(v, 36);
      for (const m of [1, 2, 3, 5]) expect(findModel(r, "armed", m)).not.toBeNull(); // side by side while only armed
      r.closeAll(v, 37);
      expect(findModel(r, "triggered", 2)).not.toBeNull();
      expect(findModel(r, "triggered", 3) ?? findModel(r, "triggered", 5)).toBeNull();
      const one = must(modelSetup(r, 1));
      expect(one.standby && one.leftFor === 2).toBe(true);
      expect(one.note).toBe("SBT Model 2" + trading);
      expect(afterInvalidation(one)).toBe(
        "Held back while SBT Model 2 trades the structure: if its stop is hit, it carries on as SBT Model 1; at its target, it is closed.");
      // 3 and 5 were tested on that candle too: their first test is gone with Model 2's trade.
      for (const m of [3, 5]) {
        const held = must(modelSetup(r, m));
        expect(!held.standby && held.leftFor === 2).toBe(true);
        expect(held.note).toBe(tested);
      }
      r.closeAll(v, v.length);
      expect(findModel(r, "target", 2)).not.toBeNull();
      expect(r.count("entered")).toBe(1);
      expect(must(modelSetup(r, 1)).standby).toBe(false);
      expect(must(modelSetup(r, 1)).note).toBe("SBT Model 2 traded the structure first");
      expect(afterInvalidation(must(modelSetup(r, 1)))).toBe("Closed: the bot waits for the market to make a new structure.");
      // Without the order, Model 3 takes the retest too, beside Model 2: the
      // same zone and the same stop (at the same previous PD array) make it
      // the same trade, not taken twice.
      const off = new Run(all());
      off.closeAll(v, v.length);
      expect(findModel(off, "entered", 2)).not.toBeNull();
      expect(findModel(off, "triggered", 3)).not.toBeNull();
      expect(must(findModel(off, "skipped", 3)).setup.note).toBe("the same trade as SBT Model 2 (one trade per structure)");
    });

    it(`${side}: Model 3 stopped out hands the structure to Model 4 at once, which reaches Level 3`, () => {
      const v = M(bull)(model4Bullish());
      const r = new Run(on);
      r.closeAll(v, 33);
      const four = must(modelSetup(r, 4));
      expect(four.standby && four.leftFor === 3).toBe(true);
      expect(four.note).toBe("SBT Model 3" + trading);
      r.closeAll(v, 34);
      expect(must(findModel(r, "stopped", 3)).setup.handedTo).toBe(4);
      const armed = must(carried(r, "armed", 4)).setup;
      expect(armed.shiftedFrom === 3 && armed.shiftedOnStop).toBe(true);
      expect(armed.leftFor === 0 && !armed.standby && armed.note === "").toBe(true);
      expect(armed.updated).toBe(v[33].openTime);
      r.closeAll(v, v.length);
      const trig = must(findModel(r, "triggered", 4)).setup;
      expect(trig.retest.time).toBe(v[34].openTime);
      expect(trig.shiftedOnStop).toBe(true);
      expect(findModel(r, "target", 4)).not.toBeNull();
      expect(r.count("entered")).toBe(2);
    });

    it(`${side}: Model 10's chart: 3 stopped out, then 4 stopped out, then Model 10 reaches Level 3`, () => {
      const v = M(bull)(model10Bullish());
      const r = new Run(on);
      r.closeAll(v, v.length);
      const four = must(carried(r, "triggered", 4)).setup;
      expect(four.shiftedFrom === 3 && four.shiftedOnStop).toBe(true);
      expect(four.retest.time).toBe(v[37].openTime);
      const ten = must(carried(r, "triggered", 10)).setup;
      expect(ten.shiftedFrom === 4 && ten.shiftedOnStop).toBe(true);
      expect(ten.retest.time).toBe(v[39].openTime);
      expect(must(findModel(r, "stopped", 3)).setup.handedTo).toBe(4);
      expect(must(findModel(r, "stopped", 4)).setup.handedTo).toBe(10);
      expect(findModel(r, "target", 10)).not.toBeNull();
      expect(r.count("entered")).toBe(3);
      // 7A, held back too, was ended by its own rules meanwhile: its card says so.
      const sevenA = must(modelSetup(r, 71));
      expect(sevenA.standby).toBe(false);
      expect(sevenA.note).toBe(`the area of 2 was tested before ${bull ? "a support" : "a resistance"} formed above it`);
    });

    it(`${side}: live, the first touch: Model 2 opens the trade, 3 and 5 (the same touch) do not`, () => {
      const v = M(bull)(model2Bullish());
      const r = new Run({ ...on, touchEntry: true });
      r.closeAll(v, 36);
      r.form({ ...v[36], closed: false });
      expect(findModel(r, "entered", 2)).not.toBeNull();
      expect(findModel(r, "entered", 3) ?? findModel(r, "entered", 5)).toBeNull();
      r.closeAll(v, v.length);
      expect(r.count("entered")).toBe(1);
      expect(findModel(r, "target", 2)).not.toBeNull();
    });
  }
});

describe("SBT parity with the C++ engine (committed fixture)", () => {
  const file = new URL("./fixtures/sbt-parity.json.gz", import.meta.url);
  const fixture = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString("utf8")) as {
    cases: { scenario: Scenario; expected: ScenarioOutput }[];
  };

  it("holds about 50 varied scenarios, among them 2,000 gold candles", () => {
    expect(fixture.cases.length).toBeGreaterThanOrEqual(45);
    const gold = must(fixture.cases.find((c) => c.scenario.name === "fixture/gold-2000"));
    expect(gold.scenario.ops.filter((op) => op[0] === "c").length).toBe(2000);
  });

  for (const { scenario, expected } of fixture.cases) {
    it(scenario.name, () => {
      const c = compare(expandOutput(expected) as unknown as Json, runTs(scenario) as unknown as Json);
      expect(c.first).toEqual([]);
      expect(c.mismatches).toBe(0);
      expect(c.values).toBeGreaterThan(0);
    });
  }
});
