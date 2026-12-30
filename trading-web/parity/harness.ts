// SPDX-License-Identifier: GPL-3.0-or-later
//
// The SBT parity harness, shared by parity/run-parity.ts (against the C++
// driver, parity/sbt_driver.cpp) and tests/sbt.test.ts (against the C++
// output committed in tests/fixtures/sbt-parity.json):
// - a Scenario: settings and a list of engine operations;
// - scenarioText(): the scenario in the driver's input format;
// - runTs(): runs the TypeScript engine and returns exactly what the driver
//   prints (the same JSON shape, field for field);
// - compare(): the field-by-field comparison (numbers equal within 1e-9
//   relative, integers, strings and booleans exactly).

import {
  Engine, Status, directionName, makeSetup, statusName, type Event, type PdArray, type Point, type Settings, type Setup, type Validation,
  type WaveShift, type Waves,
} from "../lib/sbt";

// One engine operation:
//   ["c", time, open, high, low, close, volume]          Engine.close
//   ["f", time, open, high, low, close, volume, closed]  Engine.forming
//   ["live", 0|1] setLive, ["prefix", text] setIdPrefix, ["reset"] reset
//   ["release"] every setup entered now is released (Engine.release), at the
//   newest closed candle's time: the website's option nextAfterClose, as when
//   the account closes those trades early (not in the C++); ["release", 1]:
//   closed at the account's stop (stopEndsStructure: that ends the structure)
export type Op =
  | ["c", number, number, number, number, number, number]
  | ["f", number, number, number, number, number, number, 0 | 1]
  | ["live", 0 | 1]
  | ["prefix", string]
  | ["reset"]
  | ["release"]
  | ["release", 1];

export interface Scenario {
  name: string;
  settings: Partial<Settings>;
  digest?: boolean; // a state digest after every operation
  ops: Op[];
}

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

// ---- the driver's input format ----

function numText(x: number): string {
  return String(x); // the shortest text that reads back as the same double (strtod does too)
}

export function scenarioText(s: Scenario): string {
  const lines: string[] = [`scenario ${s.name}`];
  for (const [key, value] of Object.entries(s.settings)) {
    if (value === undefined) continue;
    lines.push(`set ${key} ${typeof value === "boolean" ? (value ? 1 : 0) : numText(value)}`);
  }
  lines.push(`digest ${s.digest ? 1 : 0}`);
  lines.push("start");
  for (const op of s.ops) {
    switch (op[0]) {
      case "c":
        lines.push(`close ${op.slice(1).map((x) => numText(x as number)).join(" ")}`);
        break;
      case "f":
        lines.push(`form ${op.slice(1, 7).map((x) => numText(x as number)).join(" ")} ${op[7]}`);
        break;
      case "live":
        lines.push(`live ${op[1]}`);
        break;
      case "prefix":
        if (/\s/.test(op[1])) throw new Error(`a prefix with white space: ${JSON.stringify(op[1])}`);
        lines.push(op[1] === "" ? "prefix" : `prefix ${op[1]}`);
        break;
      case "reset":
        lines.push("reset");
        break;
      case "release":
        lines.push(op[1] === 1 ? "releasestop" : "release");
        break;
    }
  }
  lines.push("end");
  return lines.join("\n") + "\n";
}

// ---- the TypeScript side, in the driver's JSON shape ----

function num(x: number): Json {
  if (Number.isNaN(x)) return "nan";
  if (!Number.isFinite(x)) return x > 0 ? "inf" : "-inf";
  return x;
}

function pointJson(p: Point): Json {
  return { time: p.time, price: num(p.price), index: p.index };
}

function pdJson(a: PdArray): Json {
  return {
    kind: a.kind, bullish: a.bullish, top: num(a.top), bottom: num(a.bottom), time: a.time, index: a.index,
    formed: a.formed, broken: a.broken, filled: a.filled, touched: a.touched,
  };
}

export function setupJson(s: Setup): Json {
  return {
    id: s.id,
    model: s.model,
    pullbackIndex: s.pullbackIndex,
    obCandidate: s.obCandidate,
    induced: s.induced,
    inducedByOb: s.inducedByOb,
    inducement: pointJson(s.inducement),
    inducementTop: num(s.inducementTop),
    inducementBottom: num(s.inducementBottom),
    pdTouched: s.pdTouched,
    closedOutside: s.closedOutside,
    testedOnce: s.testedOnce,
    ...(s.pdMitigated ? { pdMitigated: true } : {}), // the website's pdFirstTest: not in the C++, so only when set
    ...(s.waves ? { waves: true } : {}), // the website's fiveWaves: the same
    gapTop: num(s.gapTop),
    gapBottom: num(s.gapBottom),
    gapTime: s.gapTime,
    previousTop: num(s.previousTop),
    previousBottom: num(s.previousBottom),
    previousTime: s.previousTime,
    ...(s.previousKind ? { previousKind: s.previousKind } : {}), // the website's stopNearest: not in the C++, so only when set
    demand: pointJson(s.demand),
    demandLow: num(s.demandLow),
    demandHigh: num(s.demandHigh),
    direction: directionName(s.direction),
    level1: pointJson(s.level1),
    level2: pointJson(s.level2),
    bos: pointJson(s.bos),
    level3: pointJson(s.level3),
    level3Body: num(s.level3Body),
    level3Confirmed: s.level3Confirmed,
    zoneTop: num(s.zoneTop),
    zoneBottom: num(s.zoneBottom),
    zoneTime: s.zoneTime,
    status: statusName(s.status),
    note: s.note,
    retest: pointJson(s.retest),
    intrabar: s.intrabar,
    entry: num(s.entry),
    entryTime: s.entryTime,
    stop: num(s.stop),
    target: num(s.target),
    rewardRisk: num(s.rewardRisk),
    historical: s.historical,
    confirmations: s.confirmations.map(pdJson),
    updated: s.updated,
    outcomeTime: s.outcomeTime,
    standby: s.standby,
    leftFor: s.leftFor,
    shiftedFrom: s.shiftedFrom,
    shiftedOnStop: s.shiftedOnStop,
    handedTo: s.handedTo,
    mitigation: num(s.mitigation),
    swept: s.swept,
    sweepExtreme: num(s.sweepExtreme),
  };
}

function validationJson(v: Readonly<Validation>): Json {
  return {
    direction: directionName(v.direction), time: v.time, level1Time: v.level1Time, passed: v.passed, pattern: v.pattern,
    trend: v.trend, previousLevel2: num(v.previousLevel2), momentumShift: v.momentumShift, msHigh: num(v.msHigh),
    msLow: num(v.msLow), reason: v.reason,
  };
}

function wavesJson(w: Readonly<Waves>): Json {
  return {
    trend: w.trend, stage: w.stage, origin: pointJson(w.origin), wave1: pointJson(w.wave1), wave2: pointJson(w.wave2),
    wave3: pointJson(w.wave3), running: pointJson(w.running),
  };
}

function shiftJson(s: Readonly<WaveShift> | null): Json {
  if (!s) return null;
  return {
    direction: directionName(s.direction), origin: pointJson(s.origin), wave1: pointJson(s.wave1), wave2: pointJson(s.wave2),
    wave3: pointJson(s.wave3), wave4: pointJson(s.wave4), bos: pointJson(s.bos),
  };
}

function settingsJson(s: Readonly<Settings>): Json {
  const out: { [key: string]: Json } = {};
  for (const [key, value] of Object.entries(s)) out[key] = typeof value === "number" ? num(value) : value;
  return out;
}

function digestOf(e: Engine): Json {
  const d: Json[] = [e.closedCount(), num(e.atr()), e.lastTime()];
  for (const p of [e.candidate("bullish"), e.candidate("bearish"), e.leg("bullish"), e.leg("bearish")])
    d.push(p.time, num(p.price), p.index);
  d.push(e.setups().length, e.pdArrays().length, e.swings().length, e.validation().time);
  return d;
}

export interface EventJson {
  step: number;
  kind: string;
  live: boolean;
  setup: { [key: string]: Json };
}

export interface ScenarioOutput {
  name: string;
  events: EventJson[];
  digest: Json[];
  final: { [key: string]: Json };
}

export function runTs(s: Scenario): ScenarioOutput {
  const engine = new Engine(s.settings);
  const events: EventJson[] = [];
  const digest: Json[] = [];
  let step = 0;
  for (const op of s.ops) {
    let list: Event[] = [];
    switch (op[0]) {
      case "c":
        list = engine.close({ openTime: op[1], open: op[2], high: op[3], low: op[4], close: op[5], volume: op[6] });
        break;
      case "f":
        list = engine.forming({ openTime: op[1], open: op[2], high: op[3], low: op[4], close: op[5], volume: op[6], closed: op[7] === 1 });
        break;
      case "live":
        engine.setLive(op[1] === 1);
        break;
      case "prefix":
        engine.setIdPrefix(op[1]);
        break;
      case "reset":
        engine.reset();
        break;
      case "release":
        for (const x of engine.setups())
          if (x.status === Status.Entered) engine.release(x.id, engine.lastTime(), op[1] === 1);
        break;
    }
    for (const ev of list)
      events.push({ step, kind: ev.kind, live: ev.live, setup: setupJson(ev.setup) as { [key: string]: Json } });
    if (s.digest) digest.push(digestOf(engine));
    ++step;
  }
  return {
    name: s.name,
    events,
    digest,
    final: {
      setups: engine.setups().map(setupJson),
      pdArrays: engine.pdArrays().map(pdJson),
      swings: engine.swings().map((w) => ({ point: pointJson(w.point), high: w.high })),
      validation: validationJson(engine.validation()),
      candidateBullish: pointJson(engine.candidate("bullish")),
      candidateBearish: pointJson(engine.candidate("bearish")),
      legBullish: pointJson(engine.leg("bullish")),
      legBearish: pointJson(engine.leg("bearish")),
      atr: num(engine.atr()),
      lastTime: engine.lastTime(),
      closedCount: engine.closedCount(),
      live: engine.live(),
      // The website's fiveWaves: the count and the newest five-wave break, when the option is on.
      ...(engine.settings().fiveWaves === true ? { waves: wavesJson(engine.waves()), waveShift: shiftJson(engine.waveShift()) } : {}),
      settings: settingsJson(engine.settings()),
    },
  };
}

// ---- the committed fixture's compact form ----
// A setup keeps only the fields that differ from a new Setup's (the C++
// default member values); expandOutput() puts the others back.

const DEFAULT_SETUP = setupJson(makeSetup()) as { [key: string]: Json };

function sameJson(a: Json | undefined, b: Json | undefined): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function sparseSetup(s: { [key: string]: Json }): { [key: string]: Json } {
  const out: { [key: string]: Json } = {};
  for (const [key, value] of Object.entries(s)) if (!sameJson(value, DEFAULT_SETUP[key])) out[key] = value;
  return out;
}

function fullSetup(s: { [key: string]: Json }): { [key: string]: Json } {
  return { ...DEFAULT_SETUP, ...s };
}

export function sparseOutput(o: ScenarioOutput): ScenarioOutput {
  return {
    ...o,
    events: o.events.map((e) => ({ ...e, setup: sparseSetup(e.setup) })),
    final: { ...o.final, setups: (o.final.setups as { [key: string]: Json }[]).map(sparseSetup) },
  };
}

export function expandOutput(o: ScenarioOutput): ScenarioOutput {
  return {
    ...o,
    events: o.events.map((e) => ({ ...e, setup: fullSetup(e.setup) })),
    final: { ...o.final, setups: (o.final.setups as { [key: string]: Json }[]).map(fullSetup) },
  };
}

// ---- the comparison ----

export interface Comparison {
  values: number; // leaves compared
  numbers: number;
  exactNumbers: number; // bit-identical (or -0 / 0)
  mismatches: number;
  first: { path: string; expected: Json | undefined; actual: Json | undefined }[]; // the first few
}

export function newComparison(): Comparison {
  return { values: 0, numbers: 0, exactNumbers: 0, mismatches: 0, first: [] };
}

const REL = 1e-9;

function miss(c: Comparison, path: string, expected: Json | undefined, actual: Json | undefined): void {
  ++c.mismatches;
  if (c.first.length < 5) c.first.push({ path, expected, actual });
}

// 'expected' is the C++ output (parsed), 'actual' the TypeScript one.
export function compare(expected: Json | undefined, actual: Json | undefined, path = "", c: Comparison = newComparison()): Comparison {
  if (typeof expected === "number" && typeof actual === "number") {
    ++c.values;
    ++c.numbers;
    if (expected === actual) {
      ++c.exactNumbers;
      return c;
    }
    if (Number.isInteger(expected) && Number.isInteger(actual)) {
      miss(c, path, expected, actual);
      return c;
    }
    const scale = Math.max(Math.abs(expected), Math.abs(actual));
    if (!(Math.abs(expected - actual) <= REL * scale)) miss(c, path, expected, actual);
    return c;
  }
  if (Array.isArray(expected) && Array.isArray(actual)) {
    if (expected.length !== actual.length) miss(c, `${path}.length`, expected.length, actual.length);
    const n = Math.min(expected.length, actual.length);
    for (let i = 0; i < n; ++i) compare(expected[i], actual[i], `${path}[${i}]`, c);
    return c;
  }
  if (expected !== null && actual !== null && typeof expected === "object" && typeof actual === "object"
      && !Array.isArray(expected) && !Array.isArray(actual)) {
    const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
    for (const key of keys) {
      if (!(key in expected) || !(key in actual)) {
        miss(c, `${path}.${key}`, expected[key], actual[key]);
        continue;
      }
      compare(expected[key], actual[key], path ? `${path}.${key}` : key, c);
    }
    return c;
  }
  ++c.values;
  if (expected !== actual) miss(c, path, expected, actual);
  return c;
}
