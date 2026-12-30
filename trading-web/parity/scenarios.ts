// SPDX-License-Identifier: GPL-3.0-or-later
//
// The SBT parity scenarios: the real gold candles (parity/data/paxg-1h.csv)
// whole and in windows, the hand-drawn charts of test_sbt.cpp
// (tests/fixtures/sbt-charts.ts) under many settings, and thousands of
// seeded random markets (random walks, swing structures, perturbed model
// charts) on several price scales, fed with forming updates, live switches,
// id prefixes, old and repeated candles, time gaps and resets.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { type Candle, type Settings } from "../lib/sbt";
import { all, bar, fiveWavesCharts, formingOf, level3BodyCharts, level3FollowsCharts, longBase, longRun, modelOne, namedCharts, only, pdFirstTestCharts, side, MODEL_CHARTS } from "../tests/fixtures/sbt-charts";
import { type Op, type Scenario } from "./harness";

const PARITY = path.dirname(fileURLToPath(import.meta.url));

// ---- a seeded generator (mulberry32) ----

export class Rng {
  private s: number;
  constructor(seed: number) {
    this.s = seed >>> 0;
  }
  next(): number {
    let t = (this.s = (this.s + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(lo: number, hi: number): number {
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
  pick<T>(list: readonly T[]): T {
    return list[Math.floor(this.next() * list.length)];
  }
  normal(): number {
    const u = 1 - this.next(), v = this.next();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
}

// ---- feeding candles to the engine ----

export interface Feed {
  formingRate: number; // a candle is preceded by forming updates
  formingClosedRate: number; // a forming update says closed (C++'s default)
  testForming: boolean; // every candle preceded by a forming one at its open (as the C++ tests do)
  liveFrom: number; // setLive(true) before this candle (-1: never; 0: from the start)
  liveToggleRate: number;
  prefixRate: number;
  oldRate: number; // a repeated or older candle (ignored)
  lateRate: number; // a candle between the last closed one and the forming one
  resetRate: number;
  prefix: string; // set before the first candle ("": none)
}

export const PLAIN: Feed = {
  formingRate: 0, formingClosedRate: 0, testForming: false, liveFrom: 0, liveToggleRate: 0, prefixRate: 0,
  oldRate: 0, lateRate: 0, resetRate: 0, prefix: "",
};

const PREFIXES = ["", "X:", "BTCUSDT:15m:", "PAXGUSD:1h:", 'q"b\\s:'];

function closeOp(c: Candle): Op {
  return ["c", c.openTime, c.open, c.high, c.low, c.close, c.volume ?? 0];
}

function formOp(c: Candle, closed: 0 | 1): Op {
  return ["f", c.openTime, c.open, c.high, c.low, c.close, c.volume ?? 0, closed];
}

export function feed(candles: readonly Candle[], f: Feed, r: Rng = new Rng(1)): Op[] {
  const ops: Op[] = [];
  if (f.prefix) ops.push(["prefix", f.prefix]);
  if (f.liveFrom === 0) ops.push(["live", 1]);
  if (candles.length > 0 && f.formingRate > 0 && r.chance(0.1)) ops.push(formOp(candles[0], 0)); // before any close: ignored
  let last: Candle | null = null;
  for (let i = 0; i < candles.length; ++i) {
    const c = candles[i];
    if (f.liveFrom > 0 && i === f.liveFrom) ops.push(["live", 1]);
    if (f.liveToggleRate > 0 && r.chance(f.liveToggleRate)) ops.push(["live", r.chance(0.5) ? 1 : 0]);
    if (f.prefixRate > 0 && r.chance(f.prefixRate)) ops.push(["prefix", r.pick(PREFIXES)]);
    if (f.resetRate > 0 && r.chance(f.resetRate)) ops.push(["reset"]);
    if (f.testForming) ops.push(formOp(formingOf(c), 0));
    if (f.formingRate > 0 && r.chance(f.formingRate)) {
      const updates = r.int(1, 3);
      for (let j = 1; j <= updates; ++j) {
        const full = j === updates && r.chance(0.5);
        const hi = full ? c.high : c.open + (c.high - c.open) * r.next();
        const lo = full ? c.low : c.open - (c.open - c.low) * r.next();
        const cl = full ? c.close : lo + (hi - lo) * r.next();
        ops.push(formOp({ ...c, high: hi, low: lo, close: cl }, r.chance(f.formingClosedRate) ? 1 : 0));
      }
      if (last && f.lateRate > 0 && r.chance(f.lateRate) && c.openTime - last.openTime >= 2) {
        // A candle between the last closed one and the forming one (accepted: it is newer).
        const t = last.openTime + Math.floor((c.openTime - last.openTime) / 2);
        ops.push(closeOp({ ...last, openTime: t }));
      }
    }
    if (last && f.oldRate > 0 && r.chance(f.oldRate)) {
      ops.push(closeOp(r.chance(0.5) ? last : { ...c, openTime: last.openTime - 60000 * r.int(0, 5) }));
      if (r.chance(0.3)) ops.push(formOp({ ...c, openTime: last.openTime }, 0)); // a forming candle not newer: ignored
    }
    ops.push(closeOp(c));
    last = c;
  }
  return ops;
}

function randomFeed(r: Rng, n: number): Feed {
  return {
    formingRate: r.pick([0, 0, 0.2, 0.6, 1]),
    formingClosedRate: r.pick([0, 0, 0.05, 0.3]),
    testForming: r.chance(0.15),
    liveFrom: r.pick([-1, 0, Math.floor(n / 2), Math.floor((n * 4) / 5)]),
    liveToggleRate: r.pick([0, 0, 0.01, 0.05]),
    prefixRate: r.pick([0, 0, 0, 0.01]),
    oldRate: r.pick([0, 0, 0.01, 0.05]),
    lateRate: r.pick([0, 0, 0.05, 0.2]),
    resetRate: r.pick([0, 0, 0, 0, 0.002]),
    prefix: r.pick(PREFIXES),
  };
}

// ---- settings ----

const MODELS = [1, 2, 3, 4, 5, 71, 72, 81, 82, 9, 10];
const MODEL_KEY: Record<number, keyof Settings> = {
  1: "model1", 2: "model2", 3: "model3", 4: "model4", 5: "model5", 71: "model7a", 72: "model7b", 81: "model8a",
  82: "model8b", 9: "model9", 10: "model10",
};

function randomSettings(r: Rng, unit: number): Partial<Settings> {
  const s: Partial<Settings> = {};
  if (r.chance(0.6)) s.validation = false;
  if (r.chance(0.35)) s.strictImpulse = false;
  if (r.chance(0.25)) s.conditions = false;
  if (r.chance(0.3)) s.modelOrder = false;
  if (r.chance(0.12)) s.requirePdArray = true;
  if (r.chance(0.2)) s.zoneBody = true;
  if (r.chance(0.3)) s.stopBufferAtr = r.pick([0, 0.1, 0.5, 1, 2, -0.1]);
  if (r.chance(0.3)) s.minCorrectionAtr = r.pick([0, 0.25, 0.5, 1.5, 2, 3, -1]);
  if (r.chance(0.35)) s.maxArmedCandles = r.pick([0, 1, 2, 3, 5, 8, 12, 20, 50]);
  if (r.chance(0.25)) s.swingStrength = r.pick([0, 1, 3, 4, 5, 10, 12, -2]);
  if (r.chance(0.2)) s.pdDistanceAtr = r.pick([0, 0.5, 3, 10]);
  if (r.chance(0.25)) s.displacementAtr = r.pick([0.3, 0.6, 0.8, 2, 50]);
  if (r.chance(0.25)) s.minGapAtr = r.pick([0, 0.01, 0.2, 0.5, 50, -1]);
  if (r.chance(0.25)) s.keepFinished = r.pick([0, 1, 3, 50, 1000, -1]);
  if (r.chance(0.2)) {
    if (r.chance(0.8)) s.fixedStop = unit * r.pick([0.5, 1, 2, 4]);
    if (r.chance(0.8)) s.fixedTarget = unit * r.pick([0.5, 1, 3, 6, 12]);
  }
  if (r.chance(0.3)) {
    for (const m of MODELS) if (r.chance(0.4)) (s as Record<string, unknown>)[MODEL_KEY[m]] = false;
  } else if (r.chance(0.15)) {
    const keep = r.pick(MODELS);
    for (const m of MODELS) (s as Record<string, unknown>)[MODEL_KEY[m]] = m === keep;
  }
  return s;
}

// ---- markets ----

const SCALES: { base: number; tick: number }[] = [
  { base: 3000, tick: 0.01 }, // gold
  { base: 1.1, tick: 0.00001 }, // EURUSD
  { base: 100, tick: 0.01 },
  { base: 100, tick: 0 }, // no tick: any double
  { base: 50000, tick: 0.5 },
  { base: 0.5, tick: 0.0001 },
];

// Prices on a tick, written as a feed writes them (2754.12, not
// 2754.1200000000003); tick 0: any double.
function quantize(tick: number): (x: number) => number {
  if (!(tick > 0)) return (x: number) => x;
  const decimals = Math.max(0, Math.ceil(-Math.log10(tick) - 1e-9));
  return (x: number) => Number((Math.round(x / tick) * tick).toFixed(decimals));
}

function candle(t: number, o: number, h: number, l: number, c: number, q: (x: number) => number, volume: number): Candle {
  const qo = q(o), qc = q(c);
  const qh = Math.max(q(h), qo, qc), ql = Math.min(q(l), qo, qc);
  return { openTime: t, open: qo, high: qh, low: ql, close: qc, volume };
}

// A random walk with trend and volatility regimes, gaps, spikes and dojis.
export function randomWalk(r: Rng, n: number, base: number, tick: number, interval: number, start: number): Candle[] {
  const q = quantize(tick);
  const vol = base * r.pick([0.0005, 0.001, 0.002, 0.004]);
  let price = base;
  let t = start;
  let drift = 0, volMul = 1, regime = 0;
  const out: Candle[] = [];
  for (let i = 0; i < n; ++i) {
    if (regime-- <= 0) {
      regime = r.int(3, 40);
      drift = r.pick([-1, -0.6, -0.3, 0, 0, 0.3, 0.6, 1]) * vol;
      volMul = r.pick([0.3, 0.6, 1, 1, 1.5, 2.5]);
    }
    let open = price;
    if (r.chance(0.04)) open = price + r.normal() * vol * 3; // a gap
    let close = open + drift + r.normal() * vol * volMul;
    if (r.chance(0.03)) close = open; // a doji
    let high = Math.max(open, close) + Math.abs(r.normal()) * vol * 0.6 * volMul;
    let low = Math.min(open, close) - Math.abs(r.normal()) * vol * 0.6 * volMul;
    if (r.chance(0.02)) high += vol * r.int(3, 8); // a spike
    if (r.chance(0.02)) low -= vol * r.int(3, 8);
    if (r.chance(0.03)) high = Math.max(open, close); // no wick
    if (r.chance(0.03)) low = Math.min(open, close);
    const k = candle(t, open, high, low, close, q, r.int(0, 1000));
    out.push(k);
    price = k.close;
    t += interval;
    if (r.chance(0.01)) t += interval * r.int(1, 48); // a gap in time
  }
  return out;
}

// Impulse legs and corrections: proper 1-2-3 structures, breaks either way,
// inside bars and displacements.
export function swingWalk(r: Rng, n: number, base: number, tick: number, interval: number, start: number): Candle[] {
  const q = quantize(tick);
  const unit = base * r.pick([0.001, 0.002, 0.004]);
  let price = base;
  let t = start;
  let dir = r.chance(0.5) ? 1 : -1;
  const out: Candle[] = [];
  const push = (target: number, count: number, withMove: boolean) => {
    for (let i = 0; i < count && out.length < n; ++i) {
      const prev = out.length > 0 ? out[out.length - 1] : null;
      if (prev && r.chance(0.08)) {
        // An inside bar.
        const h = prev.low + (prev.high - prev.low) * (0.6 + 0.4 * r.next());
        const l = prev.low + (prev.high - prev.low) * 0.4 * r.next();
        const o = l + (h - l) * r.next(), c = l + (h - l) * r.next();
        out.push(candle(t, o, h, l, c, q, r.int(0, 1000)));
      } else {
        const remaining = count - i;
        let open = price;
        if (r.chance(0.03)) open += r.normal() * unit;
        let step = (target - open) / remaining;
        if (r.chance(0.1)) step *= r.pick([2.5, 3, 4]); // a displacement
        let close = open + step + r.normal() * unit * 0.4;
        // Mostly candles the way of the move; some against it.
        if (withMove !== (close > open) && r.chance(0.6)) close = open + (close - open) * -0.5;
        if (r.chance(0.04)) close = open;
        const high = Math.max(open, close) + Math.abs(r.normal()) * unit * 0.5;
        const low = Math.min(open, close) - Math.abs(r.normal()) * unit * 0.5;
        out.push(candle(t, open, high, low, close, q, r.int(0, 1000)));
      }
      price = out[out.length - 1].close;
      t += interval;
      if (r.chance(0.005)) t += interval * r.int(1, 24);
    }
  };
  while (out.length < n) {
    const size = unit * r.int(3, 15);
    push(price + dir * size, r.int(2, 8), dir > 0);
    const f = r.pick([0.2, 0.35, 0.5, 0.618, 0.8, 1.0, 1.2, 1.6, 2.2]);
    push(price - dir * size * f, r.int(1, 7), dir < 0);
    if (r.chance(0.25)) dir = -dir;
  }
  return out;
}

// A choppy range on a coarse tick: many displacements, order blocks, zones
// and gaps on the same few prices (with a small 'displacementAtr' and a
// large 'pdDistanceAtr', a retest can have many tied confirmations: the
// engine's std::sort order then matters).
export function chopWalk(r: Rng, n: number, base: number, interval: number, start: number): Candle[] {
  const tick = base * 0.001;
  const q = quantize(tick);
  let price = base;
  let t = start;
  const out: Candle[] = [];
  for (let i = 0; i < n; ++i) {
    const centre = base + Math.sin(i / r.pick([6, 9, 14])) * tick * 12;
    const open = r.chance(0.2) ? price + tick * r.int(-3, 3) : price;
    let close = open + (centre - open) * 0.5 + tick * r.int(-6, 6);
    if (r.chance(0.25)) close = open + tick * r.pick([-12, -9, 9, 12]); // a displacement
    const high = Math.max(open, close) + tick * r.int(0, 2);
    const low = Math.min(open, close) - tick * r.int(0, 2);
    const k = candle(t, open, high, low, close, q, 1);
    out.push(k);
    price = k.close;
    t += interval;
  }
  return out;
}

// A model chart moved to another price scale, with a few candles nudged,
// a random market in front of it and after it.
export function perturbedChart(r: Rng, chart: readonly Candle[], bull: boolean): Candle[] {
  const scale = r.pick([1, 1, 1, 0.011, 30, 0.37]);
  const tick = 0.05 * scale;
  const q = quantize(r.chance(0.5) ? tick / 5 : 0);
  let v = side(chart, bull).map((c) => ({ ...c, open: c.open * scale, high: c.high * scale, low: c.low * scale, close: c.close * scale }));
  v = v.map((c) => {
    if (!r.chance(0.12)) return candle(c.openTime, c.open, c.high, c.low, c.close, q, 100);
    const nudge = () => tick * r.pick([-3, -2, -1, 1, 2, 3]) * (r.chance(0.5) ? 1 : 0.5);
    return candle(c.openTime, c.open + nudge(), c.high + nudge(), c.low + nudge(), c.close + nudge(), q, 100);
  });
  for (let gaps = r.chance(0.4) ? r.int(1, 3) : 0; gaps > 0; --gaps) {
    // An opening gap (the entry candle opening beyond the stop or the target).
    const i = r.int(1, v.length - 1);
    const c = v[i];
    const open = c.open + tick * r.pick([-40, -25, -12, -6, 6, 12, 25, 40]);
    v[i] = candle(c.openTime, open, Math.max(c.high, open), Math.min(c.low, open), c.close, q, 100);
  }
  if (r.chance(0.3)) v = v.slice(0, r.int(Math.floor(v.length / 2), v.length));
  let out = v;
  if (r.chance(0.35)) {
    const m = r.int(5, 60);
    const before = randomWalk(r, m, v[0].open, 0, 60000, v[0].openTime - m * 60000);
    const shift = v[0].open - before[before.length - 1].close;
    out = [...before.map((c) => ({ ...c, open: c.open + shift, high: c.high + shift, low: c.low + shift, close: c.close + shift })), ...v];
  }
  if (r.chance(0.7)) {
    const last = out[out.length - 1];
    const after = randomWalk(r, r.int(1, 120), last.close, 0, 60000, last.openTime + 60000);
    out = [...out, ...after.map((c) => candle(c.openTime, c.open, c.high, c.low, c.close, q, 100))];
  }
  return out;
}

// ---- the scenario sets ----

export function loadGold(): Candle[] {
  const text = fs.readFileSync(path.join(PARITY, "data/paxg-1h.csv"), "utf8");
  const out: Candle[] = [];
  for (const line of text.split("\n")) {
    const f = line.trim().split(",");
    if (f.length < 5 || !/^\d+$/.test(f[0])) continue;
    out.push({ openTime: Number(f[0]), open: Number(f[1]), high: Number(f[2]), low: Number(f[3]), close: Number(f[4]), volume: 0 });
  }
  return out;
}

function rescale(v: readonly Candle[], factor: number, tick: number): Candle[] {
  const q = quantize(tick);
  return v.map((c) => candle(c.openTime, c.open * factor, c.high * factor, c.low * factor, c.close * factor, q, c.volume ?? 0));
}

export function goldScenarios(): Scenario[] {
  const gold = loadGold();
  const n = gold.length;
  const r = new Rng(2024);
  const tail = { ...PLAIN, liveFrom: n - 300, formingRate: 0 };
  const list: Scenario[] = [
    { name: "gold/all/default", settings: {}, digest: true, ops: feed(gold, tail) },
    {
      name: "gold/all/default-forming",
      settings: {},
      digest: true,
      ops: feed(gold, { ...PLAIN, liveFrom: n - 2000, formingRate: 1, formingClosedRate: 0, prefix: "PAXGUSD:1h:" }, new Rng(7)),
    },
    { name: "gold/all/no-validation", settings: { validation: false }, digest: true, ops: feed(gold, tail) },
    {
      name: "gold/all/loose",
      settings: { validation: false, strictImpulse: false, conditions: false, minCorrectionAtr: 0.5 },
      digest: true,
      ops: feed(gold, tail),
    },
    {
      name: "gold/all/fixed-exits-pd",
      settings: { validation: false, fixedStop: 6, fixedTarget: 12, requirePdArray: true, zoneBody: true },
      digest: true,
      ops: feed(gold, tail),
    },
    {
      name: "gold/all/strict-flexible",
      settings: { strictImpulse: false, keepFinished: 200, maxArmedCandles: 60, swingStrength: 3 },
      digest: true,
      ops: feed(gold, tail),
    },
    { name: "gold/eurusd-scale", settings: { validation: false }, digest: true, ops: feed(rescale(gold, 1.1 / 2700, 0.00001), tail) },
    { name: "gold/100-scale", settings: { validation: false, strictImpulse: false }, digest: true, ops: feed(rescale(gold, 1 / 27, 0.001), tail) },
  ];
  const windows = [0, 1500, 4000, 6000, 8000, 10500, 13000, 15760];
  windows.forEach((from, i) => {
    const w = gold.slice(from, from + 2500);
    const settings: Partial<Settings>[] = [
      {}, { validation: false }, { validation: false, minCorrectionAtr: 0 }, { strictImpulse: false, conditions: false },
      { validation: false, maxArmedCandles: 20, keepFinished: 0 }, { validation: false, swingStrength: 1, displacementAtr: 0.8 },
      { model1: false, model4: false, validation: false }, { validation: false, stopBufferAtr: 1, pdDistanceAtr: 3 },
    ];
    list.push({
      name: `gold/window-${from}`,
      settings: settings[i % settings.length],
      digest: true,
      ops: feed(w, { ...randomFeed(r, w.length), resetRate: 0 }, new Rng(100 + i)),
    });
  });
  return list;
}

export const CHART_SETTINGS: [string, Partial<Settings>][] = [
  ["all", all()],
  ["one", modelOne()],
  ["touch", { ...all(), touchEntry: true }],
  ["one-touch", { ...modelOne(), touchEntry: true }],
  ["four-touch", { ...modelOne(), model4: true, touchEntry: true }],
  ["one-four", { ...modelOne(), model4: true }],
  ["one-three", { ...modelOne(), model3: true }],
  ["default", {}],
  ["loose", { ...all(), strictImpulse: false, conditions: false }],
  ["no-conditions", { ...all(), conditions: false }],
  ["order", { ...all(), modelOrder: true }],
  ["order-touch", { ...all(), modelOrder: true, touchEntry: true }],
  ["order-no-nine", { ...all(), modelOrder: true, model9: false }],
  ["fixed", { ...all(), fixedStop: 1, fixedTarget: 2 }],
  ["fixed-tight", { ...modelOne(), fixedStop: 0.05, fixedTarget: 2 }],
  ["pd", { ...all(), requirePdArray: true }],
  ["pd-none", { ...modelOne(), displacementAtr: 50, minGapAtr: 50, requirePdArray: true }],
  ["body", { ...all(), zoneBody: true }],
  ["expire3", { ...all(), maxArmedCandles: 3 }],
  ["min-correction-0", { ...all(), minCorrectionAtr: 0 }],
  ["wide-stop", { ...modelOne(), stopBufferAtr: 2 }],
  ["keep0", { ...all(), keepFinished: 0 }],
  ["displacement-0.2", { ...modelOne(), displacementAtr: 0.2 }],
  ["displacement-0.25-all", { ...all(), displacementAtr: 0.25, pdDistanceAtr: 3 }],
];

export function chartScenarios(): Scenario[] {
  const list: Scenario[] = [];
  const settings: [string, Partial<Settings>][] = [...CHART_SETTINGS];
  for (const m of MODELS) {
    settings.push([`only${m}`, only(m)]);
    settings.push([`only${m}-flexible`, { ...only(m), strictImpulse: false }]);
  }
  let i = 0;
  for (const chart of namedCharts()) {
    for (const bull of [true, false]) {
      const candles = side(chart.candles, bull);
      for (const [name, s] of settings) {
        const style = i++ % 3;
        const f: Feed = style === 0 ? PLAIN : style === 1 ? { ...PLAIN, testForming: true } : { ...PLAIN, liveFrom: -1, testForming: true };
        list.push({ name: `chart/${chart.name}/${bull ? "bull" : "bear"}/${name}/${style}`, settings: s, ops: feed(candles, f) });
      }
    }
  }
  // The website's pdFirstTest: the previous PD array of Models 9 and 10 reached
  // by a candle of the leg (the option itself is set by run-parity-mql.ts).
  for (const chart of pdFirstTestCharts()) {
    for (const bull of [true, false]) {
      const candles = side(chart.candles, bull);
      for (const [name, s] of [["all", all()], ["only9", only(9)], ["only10", only(10)], ["only10-flexible", { ...only(10), strictImpulse: false }]] as [string, Partial<Settings>][])
        list.push({ name: `chart/${chart.name}/${bull ? "bull" : "bear"}/${name}`, settings: s, ops: feed(candles, PLAIN) });
    }
  }
  // The website's level3Follows: a new extreme after Level 3 was confirmed, and
  // the leg's furthest body on another candle than Level 3's (the option itself
  // is set by run-parity-mql.ts).
  for (const chart of [...level3FollowsCharts(), ...level3BodyCharts()]) {
    for (const bull of [true, false]) {
      const candles = side(chart.candles, bull);
      for (const [name, s] of [["all", all()], ["own", only(chart.model)], ["default", {}]] as [string, Partial<Settings>][])
        list.push({ name: `chart/${chart.name}/${bull ? "bull" : "bear"}/${name}`, settings: s, ops: feed(candles, { ...PLAIN, testForming: true }) });
    }
  }
  // The website's fiveWaves: five waves against the trend, each way, the models' own
  // rules and the shared validation (the option itself is set by run-parity-mql.ts).
  for (const chart of fiveWavesCharts()) {
    for (const bull of [true, false]) {
      const candles = side(chart.candles, bull);
      for (const [name, s] of [["all", all()], ["default", {}], ["flexible", { strictImpulse: false }]] as [string, Partial<Settings>][])
        list.push({ name: `chart/${chart.name}/${bull ? "bull" : "bear"}/${name}`, settings: s, ops: feed(candles, { ...PLAIN, testForming: true }) });
    }
  }
  list.push({ name: "chart/longRun/default", settings: {}, ops: feed(longRun(), PLAIN) });
  list.push({ name: "chart/longRun/all", settings: all(), ops: feed(longRun(), { ...PLAIN, formingRate: 0.5 }, new Rng(5)) });
  // The pattern tests' charts are short: the engine sees them too.
  list.push({ name: "chart/pd-arrays", settings: {}, ops: feed(pdArraysChart(), PLAIN) });
  return list;
}

// testPdArrays: a gap, its fill and break; a supply zone.
function pdArraysChart(): Candle[] {
  const v: Candle[] = [];
  for (let i = 0; i < 10; ++i) v.push(bar(i, 100.0, 100.6, 99.6, i % 2 ? 100.0 : 100.3));
  v.push(bar(10, 100.3, 101.0, 100.2, 100.9));
  v.push(bar(11, 100.9, 103.0, 100.8, 102.8));
  v.push(bar(12, 102.8, 103.5, 102.0, 103.3));
  v.push(bar(13, 103.3, 103.4, 100.9, 101.2));
  v.push(bar(14, 101.2, 101.3, 100.0, 100.5));
  v.push(bar(15, 100.2, 100.9, 100.0, 100.3));
  v.push(bar(16, 100.3, 100.4, 97.8, 98.0));
  return v;
}

// The scenarios whose C++ output is committed (tests/fixtures/sbt-parity.json)
// so the vitest run checks the port without a compiler: a 2,000-candle
// window of the gold candles, every model chart both ways, the shared
// validation, a few variants, and short random markets.
export function fixtureScenarios(): Scenario[] {
  const list: Scenario[] = [];
  const gold = loadGold().slice(6000, 8000);
  list.push({
    name: "fixture/gold-2000",
    settings: { keepFinished: 6 },
    ops: [
      ...feed(gold.slice(0, 1800), { ...PLAIN, liveFrom: -1, prefix: "PAXGUSD:1h:" }),
      ["live", 1],
      ...feed(gold.slice(1800), { ...PLAIN, liveFrom: -1, testForming: true }),
    ],
  });
  for (const [model, chart] of MODEL_CHARTS) {
    for (const bull of [true, false]) {
      list.push({ name: `fixture/model${model}/${bull ? "bull" : "bear"}`, settings: all(), ops: feed(side(chart(), bull), { ...PLAIN, testForming: true }) });
    }
  }
  for (const model of [1, 4, 71, 9, 10])
    list.push({ name: `fixture/trended${model}`, settings: { ...only(model), strictImpulse: ![71, 72, 10].includes(model) }, ops: feed(namedCharts().find((c) => c.name === `trended/${model}`)!.candles, PLAIN) });
  const named = namedCharts();
  for (const [name, settings, bull] of [
    ["bullish/longBase", { ...modelOne(), displacementAtr: 0.2 }, true],
    ["bullish/longBase", { ...modelOne(), displacementAtr: 0.2 }, false],
    ["trended/notHigherLow", {}, true],
    ["bullish/oldAreaOf1", modelOne(), false],
    ["model3/testedBeforeLevel3", all(), true],
    ["gap/model9-stop", all(), true],
    ["gap/model10-target", all(), false],
    ["bullish/secondTest", modelOne(), true],
    ["model10/secondCondition", all(), false],
    ["owner", modelOne(), true],
    ["internalSwings", modelOne(), false],
    ["bullish/closeThrough", { ...modelOne(), fixedStop: 1, fixedTarget: 2 }, false],
    ["model4/mitigated", all(), true],
  ] as [string, Partial<Settings>, boolean][]) {
    const chart = named.find((c) => c.name === name)!;
    list.push({ name: `fixture/${name}/${bull ? "bull" : "bear"}`, settings, ops: feed(side(chart.candles, bull), PLAIN) });
  }
  for (let i = 0; i < 10; ++i) {
    const r = new Rng(777 + i * 31);
    const scale = SCALES[i % SCALES.length];
    const start = 1_650_000_000_000;
    const candles = i % 2 === 0 ? swingWalk(r, 160, scale.base, scale.tick, 900000, start) : randomWalk(r, 160, scale.base, scale.tick, 900000, start);
    // Forming candles at their open only (short numbers), live switches,
    // old, repeated and late candles, prefixes.
    const f: Feed = { ...randomFeed(r, candles.length), formingRate: 0, testForming: i % 2 === 1 };
    list.push({ name: `fixture/random-${i}`, settings: randomSettings(r, scale.base * 0.002), ops: feed(candles, f, r) });
  }
  return list;
}

export function randomScenarios(count: number, seed: number): Scenario[] {
  const list: Scenario[] = [];
  const charts = namedCharts();
  for (let i = 0; i < count; ++i) {
    const r = new Rng(seed + i * 7919);
    const kind = r.next();
    const scale = r.pick(SCALES);
    const interval = r.pick([60000, 900000, 3600000]);
    const start = 1_600_000_000_000 + r.int(0, 100000) * interval;
    let candles: Candle[];
    let unit = scale.base * 0.002;
    let label: string;
    let settings: Partial<Settings> | null = null;
    if (kind < 0.08) {
      candles = chopWalk(r, r.int(150, 600), scale.base, interval, start);
      label = "chop";
      settings = {
        validation: false, strictImpulse: false, conditions: r.chance(0.3), minCorrectionAtr: r.pick([0, 0.5]),
        displacementAtr: r.pick([0.2, 0.3, 0.5]), minGapAtr: 0, pdDistanceAtr: r.pick([5, 20, 100]),
        maxArmedCandles: r.pick([30, 200]), requirePdArray: r.chance(0.3),
      };
    } else if (kind < 0.4) {
      candles = randomWalk(r, r.int(80, 600), scale.base, scale.tick, interval, start);
      label = "walk";
    } else if (kind < 0.8) {
      candles = swingWalk(r, r.int(80, 600), scale.base, scale.tick, interval, start);
      label = "swing";
    } else {
      let chart = r.chance(0.5) ? r.pick(MODEL_CHARTS)[1]() : r.pick(charts).candles;
      const based = r.chance(0.25);
      if (based) chart = longBase(chart, r.int(20, 120)); // many tied PD arrays under the zone
      candles = perturbedChart(r, chart, r.chance(0.5));
      unit = Math.abs(candles[0].close) * 0.01;
      label = "chart";
      if (based) settings = { ...randomSettings(r, unit), displacementAtr: r.pick([0.2, 0.25, 0.3]) };
    }
    list.push({
      name: `random/${label}/${i}`,
      settings: settings ?? randomSettings(r, unit),
      digest: r.chance(0.5),
      ops: feed(candles, randomFeed(r, candles.length), r),
    });
  }
  return list;
}
