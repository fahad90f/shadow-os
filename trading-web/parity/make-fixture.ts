// SPDX-License-Identifier: GPL-3.0-or-later
//
// Writes tests/fixtures/sbt-parity.json.gz (gzipped JSON): the scenarios of fixtureScenarios()
// with the C++ engine's output for each, so tests/sbt.test.ts checks the
// TypeScript port against the C++ without a compiler (CI).
//
//   npx tsx parity/make-fixture.ts
//
// The file is deterministic: run again, it comes out the same unless the
// C++ engine (or the scenarios) changed.

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

import { buildDriver, runCpp, WEB } from "./cpp";
import { compare, expandOutput, runTs, sparseOutput, type Json } from "./harness";
import { fixtureScenarios } from "./scenarios";

buildDriver();
const scenarios = fixtureScenarios();
const expected = runCpp(scenarios);
let bad = 0;
scenarios.forEach((s, i) => {
  const c = compare(expected[i] as unknown as Json, runTs(s) as unknown as Json);
  // The compact form must expand back to the very same output.
  compare(expected[i] as unknown as Json, expandOutput(sparseOutput(expected[i])) as unknown as Json, "", c);
  if (c.mismatches > 0) {
    ++bad;
    console.log(`MISMATCH ${s.name}: ${c.mismatches}, first at ${c.first[0]?.path}`);
  }
});
if (bad > 0) {
  console.log("not written: the TypeScript port differs from the C++ engine");
  process.exit(1);
}
const file = path.join(WEB, "tests/fixtures/sbt-parity.json.gz");
const body = {
  about: "C++ SBT engine output (applications/trading/core/sbt.cpp via parity/sbt_driver.cpp) for the scenarios of "
    + "parity/scenarios.ts fixtureScenarios(), setups without their default fields (parity/harness.ts expandOutput); "
    + "written by `npx tsx parity/make-fixture.ts`.",
  cases: scenarios.map((scenario, i) => ({ scenario, expected: sparseOutput(expected[i]) })),
};
const json = JSON.stringify(body) + "\n";
fs.writeFileSync(file, zlib.gzipSync(json, { level: 9 }));
const events = expected.reduce((n, o) => n + o.events.length, 0);
const candles = scenarios.reduce((n, s) => n + s.ops.filter((op) => op[0] === "c").length, 0);
console.log(`${path.relative(WEB, file)}: ${scenarios.length} scenarios, ${candles} candles, ${events} events, `
            + `${(json.length / 1024).toFixed(0)} KB of JSON, ${(fs.statSync(file).size / 1024).toFixed(0)} KB gzipped`);
