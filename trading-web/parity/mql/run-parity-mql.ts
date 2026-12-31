// SPDX-License-Identifier: GPL-3.0-or-later
//
// The MQL5 parity test: the MetaTrader 5 engine (mt5/ApexForexBot/Sbt.mqh)
// against the C++ engine (applications/trading/core/sbt.cpp) and the
// website's TypeScript engine (lib/sbt).
//
// No MQL5 compiler runs here, so the .mqh itself is compiled as C++:
// parity/mql/mql2cpp.ts checks that it stays inside the MQL5 subset and
// rewrites only its array syntax, parity/mql/mql_prelude.h supplies the MQL5
// builtins (an index out of range or a division by zero stops the program,
// as in MQL5), and parity/mql/sbt_mql_driver.cpp prints exactly what the C++
// driver (parity/sbt_driver.cpp) prints, through the API the Expert Advisor
// uses. Then:
//  1. std::sort and impulseCorrection(): the 'sort' and 'ic' commands of
//     run-parity.ts, through both drivers, line for line;
//  2. the engine: every scenario of run-parity.ts (the gold candles of
//     parity/data/paxg-1h.csv whole and in windows, the model charts, the
//     random markets) and the fixture scenarios, through both drivers: every
//     output line (events, digests, final state) must be the same text;
//  3. CopyFrom: the same scenarios with the engine replaced by a copy (a used
//     engine filled by CopyFrom) at random points: the output must not change;
//  4. the website's options, zoneAtTwo, blockExtreme, stopFarEdge, stopNearest, areaFullWick, wickTest, testAfterLeave, nextAfterClose, stopEndsStructure, twoCandleShift, pdFirstTest and level3Follows: the same scenarios
//     with all on (and the account's own closes: every entered trade released after every 9th candle),
//     the MQL5 engine against the TypeScript one (lib/sbt, which has the
//     option; the C++ has not), field by field;
//     and once more with the website's 5 waves rule (fiveWaves) on top of
//     them, the MQL5 engine replaced by copies on the way (CopyFrom carries
//     the count of the waves);
//  5. the free functions (names, labels, level3Target, plannedStop,
//     zoneName, afterInvalidation) against the C++ ones on random setups.
//
//   npx tsx parity/mql/run-parity-mql.ts [--random N] [--seed S] [--quick]
//
// Exit status 0 when nothing differs, 1 otherwise.

import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
import { performance } from "node:perf_hooks";

import { stdSort } from "../../lib/sbt/stdsort";
import { buildDriver, BUILD, CXXFLAGS, DRIVER, PARITY, REPO } from "../cpp";
import { compare, newComparison, runTs, scenarioText, type Comparison, type Json, type Op, type Scenario, type ScenarioOutput } from "../harness";
import { chartScenarios, fixtureScenarios, goldScenarios, randomScenarios, Rng } from "../scenarios";
import { convertFile, MQH } from "./mql2cpp";

const args = process.argv.slice(2);
const argValue = (name: string, fallback: number): number => {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? Number(args[i + 1]) : fallback;
};
const quick = args.includes("--quick");
const RANDOM = argValue("--random", quick ? 300 : 3000);
const SEED = argValue("--seed", 20261202); // run-parity.ts's

const MQL = path.join(PARITY, "mql");
const MQL_BUILD = path.join(BUILD, "mql");
const GENERATED = path.join(MQL_BUILD, "Sbt.gen.h");
const MQL_DRIVER = path.join(MQL_BUILD, "sbt_mql_driver");
const FUNCTIONS = path.join(MQL_BUILD, "sbt_mql_functions");
const CORE = path.join(REPO, "applications/trading/core");
const SKILLS = path.join(REPO, "applications/trading/skills");

let failed = false;
const t0 = performance.now();

console.log("SBT parity: MQL5 engine (mt5/ApexForexBot/Sbt.mqh) vs C++ engine (applications/trading/core/sbt.cpp)");
console.log("            and, for stopFarEdge, vs the website's TypeScript engine (lib/sbt)");

// ---- build ----
convertFile(MQH, GENERATED);
console.log(`mql2cpp:             ${path.relative(REPO, MQH)} is inside the MQL5 subset; converted to ${path.relative(REPO, GENERATED)}`);
const cxx = process.env.CXX || "g++";
const flags = [...CXXFLAGS, "-Wall", "-Wextra", "-Wno-unused-parameter", `-I${MQL}`, `-I${MQL_BUILD}`];
function compile(sources: string[], output: string): void {
  const r = spawnSync(cxx, [...flags, ...sources, "-o", output], { encoding: "utf8" });
  if (r.status !== 0) {
    console.log(r.stderr);
    throw new Error(`${cxx} failed for ${path.basename(output)}`);
  }
  const warnings = (r.stderr.match(/warning:/g) ?? []).length;
  if (warnings > 0) {
    console.log(r.stderr);
    console.log(`  ${warnings} compiler warnings in ${path.basename(output)}`);
  }
}
compile([path.join(MQL, "sbt_mql_driver.cpp")], MQL_DRIVER);
compile([path.join(MQL, "sbt_mql_functions.cpp"), path.join(CORE, "sbt.cpp")].concat([`-I${CORE}`, `-I${SKILLS}`]), FUNCTIONS);
buildDriver();
console.log(`  ${cxx} ${CXXFLAGS.filter((f) => !f.startsWith("-I")).join(" ")} (both drivers)`);

function run(binary: string, input: string): string[] {
  const r = spawnSync(binary, [], { input, maxBuffer: 1 << 30, encoding: "utf8" });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${path.basename(binary)} exited with ${r.status ?? r.signal}: ${r.stderr}`);
  return r.stdout.split("\n").filter((line) => line.length > 0);
}

// The first difference of two JSON lines, for the report.
function firstDifference(expected: string, actual: string): string {
  const c = compare(JSON.parse(expected) as Json, JSON.parse(actual) as Json);
  const d = c.first[0];
  return d ? `${d.path}: ${JSON.stringify(d.expected)} vs ${JSON.stringify(d.actual)}` : "(same values, different text)";
}

// ---- 1. std::sort and impulseCorrection(), as run-parity.ts makes them ----
{
  const r = new Rng(SEED ^ 0x5eed);
  const lists: number[][] = [];
  for (let i = 0; i < 3000; ++i) {
    const n = r.int(0, i < 2500 ? 100 : 1200);
    const pool = r.int(1, 15);
    lists.push(Array.from({ length: n }, () => (r.chance(0.5) ? -1 : 1) * r.int(0, pool) * r.pick([1, 0.5, 0.1, 7.25])));
  }
  for (const n of [17, 33, 64, 100, 257, 1000, 3000]) {
    lists.push(Array.from({ length: n }, (_, i) => i));
    lists.push(Array.from({ length: n }, (_, i) => n - i));
    lists.push(Array.from({ length: n }, (_, i) => Math.min(i, n - i)));
    lists.push(Array.from({ length: n }, (_, i) => i % 7));
    lists.push(killer(n));
  }
  const input = lists.map((keys) => `sort ${keys.map((x) => String(x)).join(" ")}\n`).join("");
  const cpp = run(DRIVER, input), mql = run(MQL_DRIVER, input);
  let bad = 0;
  if (cpp.length !== lists.length || mql.length !== lists.length) bad = lists.length;
  else cpp.forEach((line, i) => (bad += line === mql[i] ? 0 : 1));
  const elements = lists.reduce((n, l) => n + l.length, 0);
  console.log(`std::sort:           ${lists.length} arrays, ${elements} elements, ${bad} mismatches`);
  failed ||= bad > 0;
}
{
  const r = new Rng(SEED ^ 0x1c);
  const lines: string[] = [];
  for (let i = 0; i < 6000; ++i) {
    const n = r.int(1, 14);
    const grid = r.pick([0.5, 1, 0.1]);
    let p = 10;
    const candles: number[] = [];
    for (let j = 0; j < n; ++j) {
      const o = p + r.int(-2, 2) * grid, c = o + r.int(-4, 4) * grid;
      const h = Math.max(o, c) + r.int(0, 2) * grid, l = Math.min(o, c) - r.int(0, 2) * grid;
      candles.push(o, h, l, c);
      p = c;
    }
    const turn = r.int(-1, n), last = r.int(0, n + 2), bull = r.chance(0.5), strict = r.chance(0.5);
    lines.push(`ic ${turn} ${last} ${bull ? 1 : 0} ${strict ? 1 : 0} ${candles.map((x) => String(x)).join(" ")}\n`);
  }
  const input = lines.join("");
  const cpp = run(DRIVER, input), mql = run(MQL_DRIVER, input);
  let bad = 0;
  if (cpp.length !== lines.length || mql.length !== lines.length) bad = lines.length;
  else cpp.forEach((line, i) => (bad += line === mql[i] ? 0 : 1));
  const patterns = [0, 1, 2, 3].map((p) => cpp.filter((l) => l === `{"ic":${p}}`).length);
  console.log(`impulseCorrection:   ${lines.length} cases (patterns 0/1/2/3: ${patterns.join("/")}), ${bad} mismatches`);
  failed ||= bad > 0;
}

// ---- 2-4. the engine ----

// The scenario with 'copy' commands: right after 'start', before 'end', and
// before some 'close' and 'form' commands.
function withCopies(s: Scenario, r: Rng): string {
  const out: string[] = [];
  for (const line of scenarioText(s).split("\n")) {
    if (line === "end" || ((line.startsWith("close ") || line.startsWith("form ")) && r.chance(0.08))) out.push("copy");
    out.push(line);
    if (line === "start") out.push("copy");
  }
  return out.join("\n");
}

interface Tally {
  scenarios: number;
  candles: number;
  forming: number;
  events: number;
  lines: number; // output lines compared with the C++ driver's (twice: as is and with copies)
  copies: number;
  copyMismatches: number;
  mismatches: number;
  failing: string[];
  // stopFarEdge against the TypeScript engine
  edge: Comparison;
  edgeMismatches: number;
  edgeStops: number; // triggered / entered with a previous PD array: the far-edge stop applied
  waveMismatches: number; // the same options with fiveWaves, against the TypeScript engine
  waveBreaks: number; // structures whose break was a fifth wave's (their first setup or WAIT)
}

function newTally(): Tally {
  return {
    scenarios: 0, candles: 0, forming: 0, events: 0, lines: 0, copies: 0, copyMismatches: 0, mismatches: 0, failing: [],
    edge: newComparison(), edgeMismatches: 0, edgeStops: 0, waveMismatches: 0, waveBreaks: 0,
  };
}

function runGroup(name: string, scenarios: Scenario[], chunk: number, r: Rng): Tally {
  const t = newTally();
  const start = performance.now();
  for (let i = 0; i < scenarios.length; i += chunk) {
    const part = scenarios.slice(i, i + chunk);
    const plain = part.map(scenarioText).join("");
    const cpp = run(DRIVER, plain);
    const mql = run(MQL_DRIVER, plain);
    const copyText = part.map((s) => withCopies(s, r)).join("");
    t.copies += (copyText.match(/^copy$/gm) ?? []).length;
    const copied = run(MQL_DRIVER, copyText);
    // The website's options, as the website runs: the far-edge stop, the area of 1 to the whole wick
    // a wick into the zone as the test and the first test after the price left the zone.
    // The next model at once after a close, with the account's own closes: after every 9th candle
    // every trade entered then is released (Engine.release), as the bot does for a trailing stop.
    const withReleases = (ops: Op[]): Op[] => {
      const out: Op[] = [];
      let candles = 0;
      for (const op of ops) {
        out.push(op);
        // Every second release closes at the account's stop (stopEndsStructure: that ends the structure).
        if (op[0] === "c" && ++candles % 9 === 0) out.push(candles % 18 === 0 ? ["release", 1] : ["release"]);
      }
      return out;
    };
    const edgeScenarios = part.map((s) => ({
      ...s, ops: withReleases(s.ops),
      settings: { ...s.settings, zoneAtTwo: true, blockExtreme: true, stopFarEdge: true, stopNearest: true, areaFullWick: true, wickTest: true, testAfterLeave: true, nextAfterClose: true, stopEndsStructure: true, twoCandleShift: true, pdFirstTest: true, level3Follows: true },
    }));
    const edge = run(MQL_DRIVER, edgeScenarios.map(scenarioText).join(""));
    // The 5 waves rule on top of them (off by default on the website: one account turns it on),
    // with the MQL5 engine replaced by copies on the way.
    const waveScenarios = edgeScenarios.map((s) => ({ ...s, settings: { ...s.settings, fiveWaves: true } }));
    const wave = run(MQL_DRIVER, waveScenarios.map((s) => withCopies(s, r)).join(""));
    if (cpp.length !== part.length || mql.length !== part.length || copied.length !== part.length || edge.length !== part.length || wave.length !== part.length)
      throw new Error(`${name}: ${cpp.length} / ${mql.length} / ${copied.length} / ${edge.length} / ${wave.length} lines for ${part.length} scenarios`);
    part.forEach((s, j) => {
      ++t.scenarios;
      for (const op of s.ops) {
        if (op[0] === "c") ++t.candles;
        else if (op[0] === "f") ++t.forming;
      }
      t.events += (JSON.parse(cpp[j]) as ScenarioOutput).events.length;
      t.lines += 2;
      if (mql[j] !== cpp[j]) {
        ++t.mismatches;
        t.failing.push(`${s.name}: ${firstDifference(cpp[j], mql[j])}`);
      }
      if (copied[j] !== cpp[j]) {
        ++t.copyMismatches;
        t.failing.push(`${s.name} (with copies): ${firstDifference(cpp[j], copied[j])}`);
      }
      // stopFarEdge: the TypeScript engine is the reference.
      const ts = runTs(edgeScenarios[j]);
      const got = JSON.parse(edge[j]) as ScenarioOutput;
      const before = t.edge.mismatches;
      const shown = t.edge.first.length;
      compare(ts as unknown as Json, got as unknown as Json, "", t.edge);
      if (t.edge.mismatches > before) {
        ++t.edgeMismatches;
        const d = t.edge.first[shown] ?? t.edge.first[t.edge.first.length - 1];
        t.failing.push(`${s.name} (stopFarEdge): ${d?.path}: TS ${JSON.stringify(d?.expected)} vs MQL5 ${JSON.stringify(d?.actual)}`);
        t.edge.first.length = 0;
      }
      for (const e of got.events) {
        if ((e.kind === "triggered" || e.kind === "entered") && Number(e.setup.previousTop) > Number(e.setup.previousBottom)) ++t.edgeStops;
      }
      // fiveWaves: the TypeScript engine is the reference here too.
      const tsWave = runTs(waveScenarios[j]);
      const gotWave = JSON.parse(wave[j]) as ScenarioOutput;
      const beforeWave = t.edge.mismatches;
      const shownWave = t.edge.first.length;
      compare(tsWave as unknown as Json, gotWave as unknown as Json, "", t.edge);
      if (t.edge.mismatches > beforeWave) {
        ++t.waveMismatches;
        const d = t.edge.first[shownWave] ?? t.edge.first[t.edge.first.length - 1];
        t.failing.push(`${s.name} (fiveWaves): ${d?.path}: TS ${JSON.stringify(d?.expected)} vs MQL5 ${JSON.stringify(d?.actual)}`);
        t.edge.first.length = 0;
      }
      const seen = new Set<string>();
      for (const e of gotWave.events) {
        if (e.setup.waves !== true) continue;
        const key = `${String(e.setup.direction)}|${JSON.stringify(e.setup.bos)}`;
        if (!seen.has(key)) { seen.add(key); ++t.waveBreaks; }
      }
    });
  }
  const sec = ((performance.now() - start) / 1000).toFixed(1);
  console.log(
    `${name.padEnd(8)} ${String(t.scenarios).padStart(9)} ${String(t.candles).padStart(9)} ${String(t.forming).padStart(8)} `
    + `${String(t.events).padStart(8)} ${String(t.mismatches).padStart(10)} ${String(t.copies).padStart(7)} ${String(t.copyMismatches).padStart(10)} `
    + `${String(t.edgeStops).padStart(10)} ${String(t.edgeMismatches).padStart(10)}   ${sec}s`,
  );
  for (const f of t.failing.slice(0, 10)) console.log(`  MISMATCH ${f}`);
  if (t.failing.length > 10) console.log(`  … and ${t.failing.length - 10} more`);
  return t;
}

console.log("");
console.log("                                                    C++ vs MQL5      CopyFrom          stopFarEdge (TS vs MQL5)");
console.log("group    scenarios   candles  forming   events mismatches  copies mismatches  far stops mismatches");
const r = new Rng(SEED ^ 0xc0b1);
const groups = [
  runGroup("gold", goldScenarios(), 1, r),
  runGroup("charts", chartScenarios(), 400, r),
  runGroup("random", randomScenarios(RANDOM, SEED), 100, r),
  runGroup("fixture", fixtureScenarios(), 50, r),
];
const sum = (f: (t: Tally) => number) => groups.reduce((n, t) => n + f(t), 0);
const total = {
  scenarios: sum((t) => t.scenarios), candles: sum((t) => t.candles), forming: sum((t) => t.forming), events: sum((t) => t.events),
  mismatches: sum((t) => t.mismatches), copies: sum((t) => t.copies), copyMismatches: sum((t) => t.copyMismatches),
  edgeStops: sum((t) => t.edgeStops), edgeMismatches: sum((t) => t.edgeMismatches), lines: sum((t) => t.lines),
  waveMismatches: sum((t) => t.waveMismatches), waveBreaks: sum((t) => t.waveBreaks),
  numbers: sum((t) => t.edge.numbers), exact: sum((t) => t.edge.exactNumbers), values: sum((t) => t.edge.values),
};
console.log(
  `${"total".padEnd(8)} ${String(total.scenarios).padStart(9)} ${String(total.candles).padStart(9)} ${String(total.forming).padStart(8)} `
  + `${String(total.events).padStart(8)} ${String(total.mismatches).padStart(10)} ${String(total.copies).padStart(7)} `
  + `${String(total.copyMismatches).padStart(10)} ${String(total.edgeStops).padStart(10)} ${String(total.edgeMismatches).padStart(10)}`,
);
console.log(`C++ vs MQL5: ${total.lines} output lines compared as text (each scenario as is and with copies)`);
console.log(`stopFarEdge: ${total.values} values compared, numbers bit-identical: ${total.exact} of ${total.numbers} (the run with fiveWaves among them)`);
console.log(`fiveWaves:   ${total.waveBreaks} breaks of structure by a fifth wave in the same scenarios, ${total.waveMismatches} scenarios with a mismatch (TS vs MQL5, with copies)`);
failed ||= total.mismatches + total.copyMismatches + total.edgeMismatches + total.waveMismatches > 0;

// ---- 5. the free functions ----
{
  const out = JSON.parse(execFileSync(FUNCTIONS, { encoding: "utf8" })) as { checks: number; mismatches: number; first: string[] };
  console.log(`free functions:      ${out.checks} checks (names, labels, level3Target, plannedStop, zoneName, afterInvalidation), `
              + `${out.mismatches} mismatches`);
  for (const f of out.first) console.log(`  MISMATCH ${f}`);
  failed ||= out.mismatches > 0;
}

console.log("");
console.log(`${failed ? "FAIL" : "PASS"}: ${total.mismatches + total.copyMismatches + total.edgeMismatches + total.waveMismatches} mismatches in `
            + `${total.scenarios} scenarios (C++ ${total.mismatches}, CopyFrom ${total.copyMismatches}, stopFarEdge ${total.edgeMismatches}, fiveWaves ${total.waveMismatches}) `
            + `(${((performance.now() - t0) / 1000).toFixed(1)}s)`);
process.exit(failed ? 1 : 0);

// McIlroy's "killer adversary for quicksort" (as run-parity.ts): the keys
// that drive std::sort past its depth limit, into the heap sort.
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
