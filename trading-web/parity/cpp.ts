// SPDX-License-Identifier: GPL-3.0-or-later
//
// Builds and runs the C++ parity driver (parity/sbt_driver.cpp against the
// unchanged applications/trading/core/sbt.cpp). Node only (run-parity.ts,
// make-fixture.ts); the vitest tests never need a compiler.

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { scenarioText, type Scenario, type ScenarioOutput } from "./harness";

export const PARITY = path.dirname(fileURLToPath(import.meta.url));
export const WEB = path.resolve(PARITY, "..");
export const REPO = path.resolve(WEB, "..");
export const BUILD = path.join(PARITY, "build");
export const DRIVER = path.join(BUILD, "sbt_driver");

const CORE = path.join(REPO, "applications/trading/core");
const SKILLS = path.join(REPO, "applications/trading/skills");

// -ffp-contract=off: no fused multiply-add, so every double operation rounds
// as in JavaScript (x86-64 without -march emits none anyway).
export const CXXFLAGS = ["-std=c++17", "-O2", "-ffp-contract=off", `-I${CORE}`, `-I${SKILLS}`];

export function buildDriver(): string {
  fs.mkdirSync(BUILD, { recursive: true });
  const sources = [path.join(PARITY, "sbt_driver.cpp"), path.join(CORE, "sbt.cpp")];
  const inputs = [...sources, path.join(CORE, "sbt.h"), path.join(SKILLS, "candle.h")];
  const built = fs.existsSync(DRIVER) ? fs.statSync(DRIVER).mtimeMs : 0;
  if (inputs.some((f) => fs.statSync(f).mtimeMs > built)) {
    const cxx = process.env.CXX || "g++";
    execFileSync(cxx, [...CXXFLAGS, ...sources, "-o", DRIVER], { stdio: "inherit" });
  }
  return DRIVER;
}

function runDriver(input: string): string[] {
  const r = spawnSync(DRIVER, [], { input, maxBuffer: 1 << 30, encoding: "utf8" });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`sbt_driver exited with ${r.status}: ${r.stderr}`);
  return r.stdout.split("\n").filter((line) => line.length > 0);
}

// The C++ engine's output for each scenario (in order).
export function runCpp(scenarios: readonly Scenario[]): ScenarioOutput[] {
  const lines = runDriver(scenarios.map(scenarioText).join(""));
  if (lines.length !== scenarios.length)
    throw new Error(`sbt_driver printed ${lines.length} results for ${scenarios.length} scenarios`);
  return lines.map((line) => JSON.parse(line) as ScenarioOutput);
}

// std::sort by |key| in C++: the order of the indexes.
export function cppSort(keyLists: readonly number[][]): number[][] {
  const input = keyLists.map((keys) => `sort ${keys.map((x) => String(x)).join(" ")}\n`).join("");
  return runDriver(input).map((line) => (JSON.parse(line) as { sort: number[] }).sort);
}

export interface IcCase {
  candles: [number, number, number, number][]; // open, high, low, close
  turn: number;
  last: number; // >= 0 (a negative one is undefined behaviour in C++)
  bullish: boolean;
  strict: boolean;
}

// impulseCorrection() in C++, for each case.
export function cppImpulseCorrection(cases: readonly IcCase[]): number[] {
  const input = cases
    .map((k) => `ic ${k.turn} ${k.last} ${k.bullish ? 1 : 0} ${k.strict ? 1 : 0} ${k.candles.flat().map((x) => String(x)).join(" ")}\n`)
    .join("");
  return runDriver(input).map((line) => (JSON.parse(line) as { ic: number }).ic);
}

