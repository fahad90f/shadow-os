// SPDX-License-Identifier: GPL-3.0-or-later
//
// Runs the bridge EA (public/mt5/ApexForexBridge.mq5) in a simulated
// MetaTrader 5 (bridge_sim.h, bridge_test.cpp): as people install it at home,
// and as the website makes it for an account on the Windows VPS
// (lib/mt5host.ts hostedSource). Only the syntax is rewritten for C++, as in
// check-ea.ts. The orders, sizes, stops and closes are the EA's own.
//
//   npm run parity:mql-bridge
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { eaTemplate, hostedSource, MT5_DEFAULTS, readStatus } from "../../lib/mt5host";
import { CXXFLAGS } from "../cpp";
import { mqlToCpp } from "./mql2cpp";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BUILD = path.join(path.resolve(HERE, "../.."), "parity/build/mql");
fs.mkdirSync(BUILD, { recursive: true });

function cpp(source: string, name: string): string {
  const out = mqlToCpp(source.split("\n").map((line) => (/^\s*#property\b/.test(line) || /^\s*#include\s*</.test(line) ? "" : line.replace(/^input\s+/, ""))).join("\n")
    // MQL5 joins two literals with +; C++ needs a string on one side.
    .replace(/^(#define\s+\w+\s+)(".*?")/gm, "$1string($2)").replace(/\(("[^"\n]*") \+ \(/g, "(string($1) + ("), name);
  // MQL5 lets a function be used above the place it is written.
  const heads = [...out.matchAll(/^((?:int|void|bool|double|string|ulong|long) \w+\([^\n;]*\))\n\s*\{/gm)].map((m) => `${m[1]};`);
  return `${[...new Set(heads)].join("\n")}\n${out}`;
}
const home = eaTemplate().replace(/(input string\s+AlertKey\s+= )"";/, '$1"a-key-for-the-simulated-website";');
fs.writeFileSync(path.join(BUILD, "Bridge.home.gen.h"), cpp(home, "ApexForexBridge.mq5"));
const made = hostedSource("sim", { login: "5012345", server: "Test-Demo", password: "", installer: "", restarts: 0, trading: true, settings: MT5_DEFAULTS } as never);
fs.writeFileSync(path.join(BUILD, "Bridge.vps.gen.h"), cpp(made.source, "ApexForexBridge.vps.mq5"));

const program = path.join(BUILD, "bridge_test");
try {
  execFileSync(process.env.CXX || "g++", [...CXXFLAGS, "-Wall", "-Wextra", "-Wno-unused-parameter", "-Wno-parentheses", `-I${HERE}`, `-I${BUILD}`, path.join(HERE, "bridge_test.cpp"), "-o", program], { stdio: "inherit" });
} catch {
  console.log("FAIL: the EA does not compile (see above).");
  process.exit(1);
}
const ran = spawnSync(program, { encoding: "utf8" });
const [before, rest = ""] = ran.stdout.split("STATUS\n"), [status, after = ""] = rest.split("END\n");
process.stdout.write(before + after + ran.stderr);
// What the EA writes is what the website reads.
const read = readStatus(status, "5012345");
const p = read?.positions[0];
const right = read && read.rev === made.rev && read.kind === "demo" && read.balance === 10000 && !read.stop && read.hedging && read.last === 41
  && p && p.ref === 38 && p.symbol === "GOLD" && p.side === "buy" && p.lots === 0.1 && p.sl === 1990.2 && read.said.some((s) => s.text.startsWith("opened BUY 0.10 GOLD"));
if (!right) console.log("FAIL: the website does not read the EA's report:", status, read);
process.exit(ran.status === 0 && right ? 0 : 1);
