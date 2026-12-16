// SPDX-License-Identifier: GPL-3.0-or-later
//
// A compile check of the whole MT5 bot (mt5/ApexForexBot/ApexForexBot.mq5 and
// its includes) as C++, against the MT5 API's declarations
// (parity/mql/mt5_stub.h, with MQL5's signatures): syntax, types, argument
// counts, a property passed to the wrong function. Nothing runs (g++
// -fsyntax-only). MetaEditor compiles the original; this catches the EA's own
// mistakes where no MQL5 compiler is at hand.
//
// What is rewritten for C++, syntax only: #property and the Trade include are
// dropped, "input" is dropped, C'r,g,b' colours become AFB_RGB(r,g,b), the
// pointer array of markets becomes MqlArray<CAfbMarket*> (MQL5 reaches a
// pointer's members with '.', C++ with '->'), and the array syntax goes
// through mql2cpp.ts as for the engine.
//
//   npm run parity:mql-ea
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CXXFLAGS } from "../cpp";
import { convertFile, mqlToCpp } from "./mql2cpp";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "../..");
const MQH = path.join(WEB, "mt5/ApexForexBot");
const BUILD = path.join(WEB, "parity/build/mql");
fs.mkdirSync(BUILD, { recursive: true });

convertFile(path.join(MQH, "Sbt.mqh"), path.join(BUILD, "Sbt.gen.h"));
const includes = (cpp: string) => cpp.replace(/#include "(\w+)\.mqh"/g, '#include "$1.gen.h"');
for (const name of ["Trail", "Risk", "Qml", "News"]) {
  const file = path.join(MQH, `${name}.mqh`);
  fs.writeFileSync(path.join(BUILD, `${name}.gen.h`), includes(mqlToCpp(fs.readFileSync(file, "utf8"), file)));
}

const file = path.join(MQH, "ApexForexBot.mq5");
let source = fs.readFileSync(file, "utf8");
const lines = source.split("\n").map((line) => {
  if (/^\s*#property\b/.test(line) || /^\s*#include\s*</.test(line) || /^\s*input\s+group\b/.test(line)) return "";
  return line.replace(/^(\s*)input\s+/, "$1");
});
source = lines.join("\n")
  .replace(/C'(\d+),(\d+),(\d+)'/g, "AFB_RGB($1,$2,$3)")
  .replace(/CAfbMarket \*g_markets\[\];/, "MqlArray<CAfbMarket*> g_markets;")
  .replace(/\bg_markets\[([^\]]+)\]\./g, "g_markets[$1]->")
  .replace(/\bm\.(?=[A-Za-z_])/g, "m->");
const cpp = `#include "mt5_stub.h"\n${includes(mqlToCpp(source, file))}\n`;
const out = path.join(BUILD, "ApexForexBot.gen.cpp");
fs.writeFileSync(out, cpp);
try {
  execFileSync(process.env.CXX || "g++", [...CXXFLAGS, "-fsyntax-only", "-Wall", "-Wextra", "-Wno-unused-parameter", "-Wno-unused-variable",
    "-Wno-unused-but-set-variable", "-Wno-sign-compare", `-I${HERE}`, `-I${BUILD}`, out], { stdio: "inherit" });
} catch {
  console.log("FAIL: the EA does not compile (see above).");
  process.exit(1);
}
console.log("PASS: the EA and its includes compile against the MT5 API's declarations.");
