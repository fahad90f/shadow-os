// SPDX-License-Identifier: GPL-3.0-or-later
//
// The SBT differential test: the C++ engine (applications/trading/core/
// sbt.cpp, through parity/sbt_driver.cpp) against its TypeScript port
// (lib/sbt) on the same scenarios, compared field by field: every event (its
// kind, live flag and the whole setup), a state digest after every step for
// most scenarios, and the final setups, PD arrays, swings, validation,
// candidates, legs, ATR and times.
//
//   npx tsx parity/run-parity.ts [--random N] [--seed S] [--quick]
//
// Exit status 0 when nothing differs, 1 otherwise.

import { performance } from "node:perf_hooks";

import { modelLabel, impulseCorrection, type Candle } from "../lib/sbt";
import { stdSort } from "../lib/sbt/stdsort";
import { buildDriver, cppImpulseCorrection, cppSort, CXXFLAGS, runCpp, type IcCase } from "./cpp";
import { compare, newComparison, runTs, type Comparison, type Json, type Scenario, type ScenarioOutput } from "./harness";
import { chartScenarios, goldScenarios, randomScenarios, Rng } from "./scenarios";

const args = process.argv.slice(2);
const argValue = (name: string, fallback: number): number => {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? Number(args[i + 1]) : fallback;
};
const quick = args.includes("--quick");
const RANDOM = argValue("--random", quick ? 300 : 3000);
const SEED = argValue("--seed", 20261202);

let failed = false;
const t0 = performance.now();

console.log("SBT parity: C++ engine (applications/trading/core/sbt.cpp) vs TypeScript port (lib/sbt)");
console.log(`  g++ ${CXXFLAGS.filter((f) => !f.startsWith("-I")).join(" ")}`);
buildDriver();

// ---- 1. std::sort, as the engine sorts its confirmations ----
{
  const r = new Rng(SEED ^ 0x5eed);
  const lists: number[][] = [];
  for (let i = 0; i < 3000; ++i) {
    const n = r.int(0, i < 2500 ? 100 : 1200);
    const pool = r.int(1, 15);
    lists.push(Array.from({ length: n }, () => (r.chance(0.5) ? -1 : 1) * r.int(0, pool) * r.pick([1, 0.5, 0.1, 7.25])));
  }
  for (const n of [17, 33, 64, 100, 257, 1000, 3000]) {
    lists.push(Array.from({ length: n }, (_, i) => i)); // sorted
    lists.push(Array.from({ length: n }, (_, i) => n - i)); // reversed
    lists.push(Array.from({ length: n }, (_, i) => Math.min(i, n - i))); // organ pipe
    lists.push(Array.from({ length: n }, (_, i) => i % 7)); // sawtooth
    lists.push(killer(n)); // McIlroy's adversary: past the depth limit, into the heap sort
  }
  const expected = cppSort(lists);
  let bad = 0, elements = 0;
  lists.forEach((keys, i) => {
    const order = keys.map((k, index) => ({ k, index }));
    stdSort(order, (x, y) => Math.abs(x.k) < Math.abs(y.k));
    elements += keys.length;
    if (order.map((x) => x.index).join() !== expected[i].join()) {
      if (bad++ < 3) console.log(`  std::sort MISMATCH on list ${i} (${keys.length} keys)`);
    }
  });
  console.log(`std::sort port:      ${lists.length} arrays, ${elements} elements, ${bad} mismatches`);
  failed ||= bad > 0;
}

// ---- 2. impulseCorrection(), the public function ----
{
  const r = new Rng(SEED ^ 0x1c);
  const cases: IcCase[] = [];
  for (let i = 0; i < 6000; ++i) {
    const n = r.int(1, 14);
    const grid = r.pick([0.5, 1, 0.1]);
    let p = 10;
    const candles: [number, number, number, number][] = [];
    for (let j = 0; j < n; ++j) {
      const o = p + r.int(-2, 2) * grid, c = o + r.int(-4, 4) * grid;
      const h = Math.max(o, c) + r.int(0, 2) * grid, l = Math.min(o, c) - r.int(0, 2) * grid;
      candles.push([o, h, l, c]);
      p = c;
    }
    cases.push({ candles, turn: r.int(-1, n), last: r.int(0, n + 2), bullish: r.chance(0.5), strict: r.chance(0.5) });
  }
  const expected = cppImpulseCorrection(cases);
  let bad = 0;
  cases.forEach((k, i) => {
    const c: Candle[] = k.candles.map(([o, h, l, cl]) => ({ openTime: 0, open: o, high: h, low: l, close: cl }));
    if (impulseCorrection(c, k.turn, k.last, k.bullish, k.strict) !== expected[i]) {
      if (bad++ < 3) console.log(`  impulseCorrection MISMATCH on case ${i}: ${JSON.stringify(k)}`);
    }
  });
  const patterns = [0, 1, 2, 3].map((p) => expected.filter((x) => x === p).length);
  console.log(`impulseCorrection:   ${cases.length} cases (patterns 0/1/2/3: ${patterns.join("/")}), ${bad} mismatches`);
  failed ||= bad > 0;
}

// ---- 3. the engine ----

interface Tally {
  scenarios: number;
  candles: number; // close() calls
  forming: number; // forming() calls
  events: number;
  digests: number;
  cmp: Comparison;
  failing: string[];
}

const KINDS = ["armed", "triggered", "entered", "target", "stopped", "invalidated", "skipped", "expired"];
const MODELS = [1, 2, 3, 4, 5, 71, 72, 81, 82, 9, 10];
const coverage = new Map<string, number>(); // "model|kind"
const notes = new Map<string, number>(); // "model|note" (numbers as N)
let waits = 0;
// The hand-over to Model 1: "taken" (Model 1 armed when Model 4 was
// invalidated) and "carried" (a Model 2-5 invalidation whose structure
// carried on as Model 1), by the invalidated model.
const handOvers = new Map<string, number>();
// The order of the models: one trade at a time on a structure (never two open
// at once), and the structure handed on after a stop (the next model's
// events after a trade on it was stopped out).
const line = { scenarios: 0, trades: 0, twoOpen: 0, afterStop: 0, enteredAfterStop: 0, first: "" };

function tally(t: Tally, s: Scenario, cpp: ScenarioOutput, ts: ScenarioOutput): void {
  ++t.scenarios;
  for (const op of s.ops) {
    if (op[0] === "c") ++t.candles;
    else if (op[0] === "f") ++t.forming;
  }
  t.events += cpp.events.length;
  t.digests += cpp.digest.length;
  const before = t.cmp.mismatches;
  const shown = t.cmp.first.length;
  compare(cpp as unknown as Json, ts as unknown as Json, "", t.cmp);
  if (t.cmp.mismatches > before) {
    const diff = t.cmp.first[shown] ?? t.cmp.first[t.cmp.first.length - 1];
    t.failing.push(`${s.name}: ${t.cmp.mismatches - before} differences, first at ${diff?.path}: C++ ${JSON.stringify(diff?.expected)} vs TS ${JSON.stringify(diff?.actual)}`);
    t.cmp.first.length = 0;
  }
  if (s.settings.modelOrder !== false) {
    ++line.scenarios;
    const open = new Map<string, number>(); // structure -> trades open
    for (const e of cpp.events) {
      const level1 = e.setup.level1 as { time: number };
      const key = `${String(e.setup.direction)}:${level1.time}`;
      if (e.kind === "entered") {
        ++line.trades;
        const n = (open.get(key) ?? 0) + 1;
        open.set(key, n);
        if (n > 1) {
          ++line.twoOpen;
          line.first ||= `${s.name}: a second trade opened on ${key} (SBT Model ${modelLabel(Number(e.setup.model))})`;
        }
      } else if (e.kind === "target" || e.kind === "stopped") {
        open.set(key, Math.max(0, (open.get(key) ?? 0) - 1));
      }
      if (e.setup.shiftedOnStop === true) {
        if (e.kind === "armed" || e.kind === "triggered") ++line.afterStop;
        if (e.kind === "entered") ++line.enteredAfterStop;
      }
    }
  }
  for (const e of cpp.events) {
    if (e.kind === "wait") {
      ++waits;
      const key = `wait|${String(e.setup.note).replace(/\d+/g, "N")}`;
      notes.set(key, (notes.get(key) ?? 0) + 1);
      continue;
    }
    const model = Number(e.setup.model);
    if (e.kind === "armed" && Number(e.setup.shiftedFrom) === 4)
      handOvers.set("taken|4", (handOvers.get("taken|4") ?? 0) + 1);
    if (e.kind === "entered" && model === 1 && Number(e.setup.shiftedFrom) > 0)
      handOvers.set("entered", (handOvers.get("entered") ?? 0) + 1);
    if (e.kind === "invalidated" && Number(e.setup.handedTo) === 1)
      handOvers.set(`carried|${model}`, (handOvers.get(`carried|${model}`) ?? 0) + 1);
    coverage.set(`${model}|${e.kind}`, (coverage.get(`${model}|${e.kind}`) ?? 0) + 1);
    const note = String(e.setup.note);
    if (note && e.kind !== "target" && e.kind !== "stopped" && e.kind !== "entered" && e.kind !== "triggered") {
      const key = `${modelLabel(model)}|${note.replace(/Model \d+[AB]?/g, "Model N").replace(/\d+/g, "N")}`;
      notes.set(key, (notes.get(key) ?? 0) + 1);
    }
  }
}

function runGroup(name: string, scenarios: Scenario[], chunk: number): Tally {
  const t: Tally = { scenarios: 0, candles: 0, forming: 0, events: 0, digests: 0, cmp: newComparison(), failing: [] };
  const start = performance.now();
  for (let i = 0; i < scenarios.length; i += chunk) {
    const part = scenarios.slice(i, i + chunk);
    const cpp = runCpp(part);
    part.forEach((s, j) => tally(t, s, cpp[j], runTs(s)));
  }
  const sec = ((performance.now() - start) / 1000).toFixed(1);
  console.log(
    `${name.padEnd(8)} ${String(t.scenarios).padStart(9)} ${String(t.candles).padStart(10)} ${String(t.forming).padStart(9)} `
    + `${String(t.events).padStart(9)} ${String(t.digests).padStart(9)} ${String(t.cmp.values).padStart(12)} `
    + `${String(t.cmp.mismatches).padStart(10)}   ${sec}s`,
  );
  for (const f of t.failing.slice(0, 10)) console.log(`  MISMATCH ${f}`);
  if (t.failing.length > 10) console.log(`  … and ${t.failing.length - 10} more scenarios`);
  return t;
}

console.log("");
console.log("group    scenarios    candles   forming    events   digests       values mismatches");
const groups = [
  runGroup("gold", goldScenarios(), 1),
  runGroup("charts", chartScenarios(), 400),
  runGroup("random", randomScenarios(RANDOM, SEED), 100),
];
const total = groups.reduce(
  (a, g) => ({
    scenarios: a.scenarios + g.scenarios, candles: a.candles + g.candles, forming: a.forming + g.forming,
    events: a.events + g.events, digests: a.digests + g.digests, values: a.values + g.cmp.values,
    numbers: a.numbers + g.cmp.numbers, exact: a.exact + g.cmp.exactNumbers, mismatches: a.mismatches + g.cmp.mismatches,
  }),
  { scenarios: 0, candles: 0, forming: 0, events: 0, digests: 0, values: 0, numbers: 0, exact: 0, mismatches: 0 },
);
console.log(
  `${"total".padEnd(8)} ${String(total.scenarios).padStart(9)} ${String(total.candles).padStart(10)} ${String(total.forming).padStart(9)} `
  + `${String(total.events).padStart(9)} ${String(total.digests).padStart(9)} ${String(total.values).padStart(12)} `
  + `${String(total.mismatches).padStart(10)}`,
);
console.log(`numbers compared: ${total.numbers}, bit-identical: ${total.exact} (${((100 * total.exact) / Math.max(1, total.numbers)).toFixed(4)}%)`);
failed ||= total.mismatches > 0;

// ---- coverage ----
console.log("");
console.log("events per model and kind (C++ = TS):");
console.log(`model  ${KINDS.map((k) => k.padStart(11)).join("")}`);
const missing: string[] = [];
for (const m of MODELS) {
  const row = KINDS.map((k) => {
    const n = coverage.get(`${m}|${k}`) ?? 0;
    if (n === 0) missing.push(`${modelLabel(m)} ${k}`);
    return String(n).padStart(11);
  });
  console.log(`${modelLabel(m).padEnd(5)}  ${row.join("")}`);
}
console.log(`wait (the shared validation): ${waits}`);
console.log(`hand-over to Model 1: armed (not yet tested) when Model 4 was invalidated ${handOvers.get("taken|4") ?? 0}; `
            + `invalidations carried on as Model 1: ${[2, 3, 4, 5].map((m) => `Model ${m} ${handOvers.get(`carried|${m}`) ?? 0}`).join(", ")}; `
            + `Model 1 entries after a hand-over ${handOvers.get("entered") ?? 0}`);
console.log(`the order of the models (${line.scenarios} scenarios with it): ${line.trades} trades, ${line.twoOpen} times two open at once `
            + `on one structure; carried on after a stop: ${line.afterStop} (armed or triggered), ${line.enteredAfterStop} entered`);
if (line.twoOpen > 0) {
  console.log(`  ${line.first}`);
  failed = true;
}
console.log(missing.length === 0 ? "every model armed, triggered, entered, hit its target and stop, was invalidated, skipped and expired"
                                 : `never seen: ${missing.join(", ")}`);
console.log("");
console.log("reasons (model | note, numbers as N):");
for (const [key, n] of [...notes.entries()].sort()) console.log(`  ${String(n).padStart(8)}  ${key}`);

console.log("");
console.log(`${failed ? "FAIL" : "PASS"}: ${total.mismatches} mismatches in ${total.scenarios} scenarios `
            + `(${((performance.now() - t0) / 1000).toFixed(1)}s)`);
process.exit(failed ? 1 : 0);

// McIlroy's "killer adversary for quicksort", run on the port itself: the
// keys that drive this std::sort past its depth limit.
function killer(n: number): number[] {
  const gas = n;
  const val = new Array<number>(n).fill(gas);
  let solid = 0, candidate = 0;
  const items = Array.from({ length: n }, (_, i) => i);
  stdSort(items, (x, y) => {
    if (val[x] === gas && val[y] === gas) {
      if (x === candidate) val[x] = solid++;
      else val[y] = solid++;
    }
    if (val[x] === gas) candidate = x;
    else if (val[y] === gas) candidate = y;
    return val[x] < val[y];
  });
  return val;
}
