// SPDX-License-Identifier: GPL-3.0-or-later
//
// The module parity test of the MT5 bot: its MQL5 modules beside the engine
// (mt5/ApexForexBot/Qml.mqh, Trail.mqh, News.mqh, Risk.mqh), compiled as C++
// through mql2cpp.ts and parity/mql/modules_driver.cpp, against the
// website's own TypeScript on the same inputs:
//   - the QML filter (lib/qml.ts findQmls, blockingQml) and the QML model
//     (lib/qmlmodel.ts findQmlSetups) on real gold candles and random ones;
//   - the 1:1 lock and the trailing stop (lib/trail.ts trailStop, trailLine);
//   - the news calendar (lib/news.ts parseCalendar, newsNear, heldUntil,
//     newsText) on calendars written like Forex Factory's, and broken ones;
//   - the risk rules' checks and texts (lib/core/risk.ts evaluate with
//     sbtRisk), all but the size, which MT5 counts in lots;
//   - the trading hours, Pakistan time (lib/hours.ts hoursHold), at every
//     minute of a day and at random moments, with odd and broken times.
// Every value must be the same: numbers bit for bit, texts byte for byte.
//
//   npm run parity:mql-modules
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CXXFLAGS } from "../cpp";
import { loadGold } from "../scenarios";
import { convertFile, mqlToCpp } from "./mql2cpp";
import { blockingQml, findQmls } from "../../lib/qml";
import { findQmlSetups, type QmlSetup } from "../../lib/qmlmodel";
import { startTrail, trailLine, trailStop } from "../../lib/trail";
import { heldUntil, newsNear, newsText, parseCalendar, type NewsEvent } from "../../lib/news";
import { hoursHold, setTestClock } from "../../lib/hours";
import { Action, evaluate, makeAccountView, makeRiskSettings, makeSignal, sbtRisk } from "../../lib/core";
import type { Candle } from "../../lib/market";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "../..");
const MQH = path.join(WEB, "mt5/ApexForexBot");
const BUILD = path.join(WEB, "parity/build/mql");
fs.mkdirSync(BUILD, { recursive: true });

// ---- build ----
convertFile(path.join(MQH, "Sbt.mqh"), path.join(BUILD, "Sbt.gen.h"));
for (const name of ["Trail", "Risk", "Qml", "News", "Hours"]) {
  const file = path.join(MQH, `${name}.mqh`);
  const cpp = mqlToCpp(fs.readFileSync(file, "utf8"), file).replace(/#include "(\w+)\.mqh"/g, '#include "$1.gen.h"');
  fs.writeFileSync(path.join(BUILD, `${name}.gen.h`), cpp);
}
const DRIVER = path.join(BUILD, "modules_driver");
execFileSync(process.env.CXX || "g++", [...CXXFLAGS, "-Wall", "-Wno-unused-parameter", "-Wno-unused-variable", `-I${HERE}`, `-I${BUILD}`,
  path.join(HERE, "modules_driver.cpp"), "-o", DRIVER], { stdio: "inherit" });

// ---- random numbers, the same every run ----
let seed = 20261216;
const rand = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};
const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)];

// ---- the commands, and what the website's code gives for each ----
const commands: string[] = [];
const expected: unknown[] = [];
const NEVER = 2147483647;
const names: string[] = []; // each command's name, for the report
const say = (command: string, want: unknown) => {
  commands.push(command);
  expected.push(want);
  names.push(command.split(" ")[0]);
};
const g = (x: number) => (Number.isFinite(x) ? x.toPrecision(17) : String(x));

function randomCandles(n: number, start: number, step: number, price: number, tick: number): Candle[] {
  const out: Candle[] = [];
  let p = price;
  let drift = 0;
  for (let i = 0; i < n; i++) {
    if (i % 40 === 0) drift = (rand() - 0.5) * price * 0.002;
    const o = p;
    const c = Math.max(tick, o + drift + (rand() - 0.5) * price * 0.006);
    const h = Math.max(o, c) + rand() * price * 0.002;
    const l = Math.max(tick / 2, Math.min(o, c) - rand() * price * 0.002);
    const q = (x: number) => Math.round(x / tick) * tick;
    out.push({ openTime: start + i * step, open: q(o), high: q(h), low: q(l), close: q(c), volume: 0, closed: true });
    p = c;
  }
  return out;
}

// Legs up and down of random length and size, with noise: swings that make
// quasimodos, shifts and pullbacks into the breaker.
function zigzagCandles(n: number, start: number, step: number, price: number, tick: number): Candle[] {
  const out: Candle[] = [];
  let p = price;
  let left = 0, slope = 0;
  const q = (x: number) => Math.round(x / tick) * tick;
  for (let i = 0; i < n; i++) {
    if (left <= 0) {
      left = 4 + Math.floor(rand() * 18);
      const size = price * (0.002 + rand() * 0.012) * (rand() < 0.5 ? -1 : 1);
      slope = size / left;
    }
    left--;
    const o = p;
    const c = Math.max(tick, o + slope + (rand() - 0.5) * Math.abs(slope) * 1.6);
    const h = Math.max(o, c) + rand() * Math.abs(slope) * 0.8;
    const l = Math.max(tick / 2, Math.min(o, c) - rand() * Math.abs(slope) * 0.8);
    out.push({ openTime: start + i * step, open: q(o), high: q(h), low: q(l), close: q(c), volume: 0, closed: true });
    p = c;
  }
  return out;
}

function sendCandles(c: Candle[]) {
  commands.push(`candles ${c.length}`);
  for (const x of c) commands.push(`${x.openTime} ${g(x.open)} ${g(x.high)} ${g(x.low)} ${g(x.close)} ${x.closed === false ? 0 : 1}`);
}

const setupShape = (q: QmlSetup) => {
  const breaker = q.zones.find((z) => z.kind === "breaker")!;
  const shoulder = q.zones.find((z) => z.kind === "qml")!;
  return {
    id: q.id, bullish: q.bullish, head: q.head, headTime: q.headTime, shiftLevel: q.shiftLevel, shiftLevelTime: q.shiftLevelTime,
    shiftTime: q.shiftTime, qml: q.qml, breaker: [breaker.top, breaker.bottom, breaker.time], shoulder: [shoulder.top, shoulder.bottom, shoulder.time],
    status: { waiting: 0, entered: 1, invalidated: 2, expired: 3 }[q.status], touched: q.touched, extreme: q.extreme,
    golden: q.golden ? [q.golden.top, q.golden.bottom] : null, aligned: q.aligned ? [q.aligned.top, q.aligned.bottom] : null,
    triggerTime: q.triggerTime, entryTime: q.entryTime, entry: q.entry, stop: q.stop, target: q.target, note: q.note,
  };
};

// ---- the QML filter and the QML model ----
const gold: Candle[] = loadGold().map((c) => ({ ...c, volume: c.volume ?? 0, closed: true }));
const sets: { c: Candle[]; step: number }[] = [];
for (let from = 0; from + 900 <= gold.length; from += 700) sets.push({ c: gold.slice(from, from + 900), step: 3_600_000 });
sets.push({ c: gold, step: 3_600_000 });
for (let i = 0; i < 30; i++) {
  const step = pick([180_000, 300_000, 900_000]);
  sets.push({ c: randomCandles(400 + Math.floor(rand() * 1200), 1_760_000_000_000, step, pick([1.0843, 2650, 31.2, 157.3]), pick([0.00001, 0.01, 0.001])), step });
}
for (let i = 0; i < 60; i++) {
  const step = pick([180_000, 300_000, 900_000]);
  sets.push({ c: zigzagCandles(300 + Math.floor(rand() * 900), 1_760_000_000_000, step, pick([1.0843, 2650, 31.2, 157.3]), pick([0.00001, 0.01, 0.001])), step });
}
let qmlChecks = 0;
const seen: Record<string, number> = {};
let prefixRuns = 0;
for (const { c: base, step } of sets) {
  for (const forming of [false, true]) {
    const c = forming ? base.map((x, i) => (i === base.length - 1 ? { ...x, closed: false } : x)) : base;
    sendCandles(c);
    for (const k of [1, 2, 3]) {
      for (const upTo of [c.length, Math.floor(c.length / 2)]) {
        say(`qmls ${k} ${upTo}`, findQmls(c, k, upTo).map((q) => ({ ...q, ended: Number.isFinite(q.ended) ? q.ended : NEVER })));
        qmlChecks++;
      }
      for (let n = 0; n < 12; n++) {
        const at = Math.floor(rand() * c.length);
        const mid = (c[at].high + c[at].low) / 2;
        const span = (c[at].high - c[at].low) * (0.5 + rand() * 6);
        const top = mid + span * rand(), bottom = mid - span * rand();
        const bull = rand() < 0.5;
        const entryTime = c[Math.min(c.length - 1, at + Math.floor(rand() * 30))].openTime;
        const q = blockingQml(c, k, { direction: bull ? "bullish" : "bearish", zoneTop: top, zoneBottom: bottom, entryTime });
        say(`block ${k} ${bull ? 1 : 0} ${g(top)} ${g(bottom)} ${entryTime}`,
          q ? { bullish: q.bullish, level: q.level, time: q.time, head: q.head, known: q.known, ended: Number.isFinite(q.ended) ? q.ended : NEVER } : null);
        qmlChecks++;
      }
    }
    for (const depth of [1.0, 0.5, 0]) for (const wait of [200, 40]) {
      const opt = { k: 2, depthAtr: depth, bufferAtr: 0.25, maxWait: wait, step };
      const found = findQmlSetups(c, opt);
      for (const q of found) {
        seen[q.status] = (seen[q.status] ?? 0) + 1;
        if (q.touched) seen.touched = (seen.touched ?? 0) + 1;
        if (q.aligned) seen.aligned = (seen.aligned ?? 0) + 1;
      }
      say(`setups 2 ${depth} 0.25 ${wait} ${step}`, found.map(setupShape));
      qmlChecks++;
    }
  }
  // The chart as it grows: the same candles, a prefix at a time, the newest forming.
  if (base.length <= 1000 && prefixRuns++ < 40) {
    for (let m = 80; m < base.length; m += 97) {
      const c = base.slice(0, m).map((x, i) => (i === m - 1 && m % 2 ? { ...x, closed: false } : x));
      sendCandles(c);
      say(`setups 2 1 0.25 200 ${step}`, findQmlSetups(c, { k: 2, depthAtr: 1, bufferAtr: 0.25, maxWait: 200, step }).map(setupShape));
      qmlChecks++;
    }
  }
}

// ---- the trailing stop ----
let trailChecks = 0;
for (let n = 0; n < 4000; n++) {
  const isLong = rand() < 0.5;
  const entry = pick([1.0843, 2650.5, 31.215, 157.31]) * (0.9 + rand() * 0.2);
  const risk = entry * (0.0005 + rand() * 0.01) * (rand() < 0.02 ? 0 : 1);
  let stop = isLong ? entry - risk : entry + risk;
  const r = pick([1, 1, 0.5, 1.5, 2, 0, -1]);
  const steps = 5 + Math.floor(rand() * 60);
  const exact = rand() < 0.25; // the price reaches exactly r R (and multiples)
  const lines: string[] = [];
  const t = startTrail({ entry, stop });
  const out: unknown[] = [];
  let p = entry;
  for (let i = 0; i < steps; i++) {
    p += (rand() - 0.45 * (isLong ? 1 : -1) - 0.5 * (isLong ? 0 : 0)) * risk * 0.8;
    let high = p + rand() * risk * 0.5, low = p - rand() * risk * 0.5;
    if (exact && rand() < 0.3) {
      const at = entry + (isLong ? 1 : -1) * Math.max(0, r) * risk * (1 + Math.floor(rand() * 3));
      if (isLong) high = at; else low = at;
    }
    lines.push(`${g(high)} ${g(low)}`);
    if (!t) continue;
    const step = trailStop(isLong, entry, stop, t, high, low, r, 0);
    stop = step.stop;
    const tp = isLong ? entry + 3 * (entry - t.first) : entry - 3 * (t.first - entry);
    const line = trailLine({ isLong, entry, stop, takeProfit: tp, setup: "" }, t, r);
    out.push([stop, step.event === "locked" ? 2 : 0, t.best, t.locked, line ? [line.at, line.active, line.beyondTarget] : null]);
    trailChecks++;
  }
  const first = isLong ? entry - risk : entry + risk;
  commands.push(`trail ${isLong ? 1 : 0} ${g(entry)} ${g(first)} ${r} ${steps}`, ...lines);
  expected.push({ ok: t !== null, steps: out });
  names.push("trail");
}

// ---- the news calendar ----
const iso = (ms: number, offsetMin: number) => {
  const d = new Date(ms + offsetMin * 60_000);
  const pad = (x: number, w = 2) => String(x).padStart(w, "0");
  const off = offsetMin === 0 && rand() < 0.3 ? "Z" : `${offsetMin < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(offsetMin) / 60))}:${pad(Math.abs(offsetMin) % 60)}`;
  const ms3 = rand() < 0.1 ? `.${pad(d.getUTCMilliseconds(), 3)}` : "";
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}${ms3}${off}`;
};
const escape = (s: string) => JSON.stringify(s);
let newsChecks = 0;
const symbols = ["EURUSD", "GBPJPY", "XAUUSD", "XAUGBP", "XAGUSD", "PAXGUSD", "NAS100", "US30", "USOIL", "AUDCAD", "BTCUSD", "USDJPY"];
for (let n = 0; n < 300; n++) {
  const base = 1_765_000_000_000 + Math.floor(rand() * 30) * 86_400_000;
  const rows: string[] = [];
  const count = Math.floor(rand() * 60);
  for (let i = 0; i < count; i++) {
    const time = base + Math.floor(rand() * 7 * 24 * 60) * 60_000;
    const country = pick(["USD", "EUR", "GBP", "JPY", "CAD", "AUD", "All", "all", "CNY", " usd ", "US", "", "NZD", "CHF"]);
    const impact = pick(["High", "Medium", "Low", "Holiday", "high", "MEDIUM", "", "Non-Economic"]);
    const date = rand() < 0.04 ? pick(["", "soon", "not a date"]) : iso(time, pick([-300, -240, 0, 60, 330]));
    const title = pick(["Non-Farm Employment Change", "  CPI   m/m ", "ECB\tPress Conference", "", "FOMC Statement", "Retail Sales q/q", "x".repeat(150), "TabA here"]);
    const extra = rand() < 0.2 ? `,"forecast":${pick(['"0.3%"', "null", "12", "true", '{"a":[1,2]}'])}` : "";
    const fields = [`"title":${escape(title)}`, `"country":${escape(country)}`, `"date":${escape(date)}`, `"impact":${escape(impact)}`];
    for (let j = fields.length - 1; j > 0; j--) {
      const k = Math.floor(rand() * (j + 1));
      [fields[j], fields[k]] = [fields[k], fields[j]];
    }
    rows.push(`{${fields.join(rand() < 0.5 ? "," : ", ")}${extra}}`);
  }
  let text = `[${rows.join(rand() < 0.5 ? "," : ",\n ")}]`;
  if (rand() < 0.06) text = pick(["{\"error\":\"rate limited\"}", "<html>Too many requests</html>", "[1,2,3]", "[{\"title\":\"x\"},5]", "", "[{\"title\":\"broken\""]);
  const file = path.join(BUILD, `news-${n}.json`);
  fs.writeFileSync(file, text);
  let events: NewsEvent[] | null;
  try {
    events = parseCalendar(JSON.parse(text));
  } catch {
    events = null;
  }
  say(`news ${file}`, events);
  newsChecks++;
  if (!events) continue;
  for (let m = 0; m < 20; m++) {
    const symbol = pick(symbols);
    const rules = { enabled: rand() < 0.9, before_minutes: pick([60, 30, 0, 120, 720]), after_minutes: pick([60, 15, 0, 240]), impact: (rand() < 0.5 ? "medium" : "high") as "medium" | "high" };
    const now = base + Math.floor(rand() * 8 * 24 * 60) * 60_000 - 86_400_000 + Math.floor(rand() * 60_000);
    const e = newsNear(events, symbol, rules, now);
    const until = heldUntil(events, symbol, rules, now);
    const want: unknown[] = [e ? events.indexOf(e) : -1, until];
    if (e) want.push(`Not traded: ${newsText(e)}. No trade on ${symbol} from ${rules.before_minutes} min before a release to ${rules.after_minutes} min after it.`);
    say(`near ${symbol} ${rules.enabled ? 1 : 0} ${rules.before_minutes} ${rules.after_minutes} ${rules.impact === "high" ? 1 : 0} ${now}`, want);
    newsChecks++;
  }
}

// ---- the risk rules (all but the size) ----
let riskChecks = 0;
for (let n = 0; n < 3000; n++) {
  const buy = rand() < 0.5;
  const entry = pick([1.0843, 2650.5, 157.31]) * (0.95 + rand() * 0.1);
  const d = entry * (0.001 + rand() * 0.01);
  const shape = rand();
  const stop = shape < 0.05 ? entry : buy ? entry - d * (shape < 0.1 ? -1 : 1) : entry + d;
  const tp = shape > 0.95 ? entry : buy ? entry + d * (0.5 + rand() * 4) : entry - d * (0.5 + rand() * 4);
  const edge = rand() < 0.2 ? pick([[100, 97, 100], [1000, 970, 1000], [10000, 9700, 10000], [100, 100, 111.11111111111111], [200, 180, 200], [100, 90, 100], [5000, 4850, 5500]]) : null;
  const equity = edge ? edge[1] : 1000 + rand() * 20000;
  const view = makeAccountView({
    equity, available: equity, dayStartEquity: edge ? edge[0] : rand() < 0.1 ? 0 : equity * (0.97 + rand() * 0.06), peakEquity: edge ? edge[2] : equity * (1 + rand() * 0.15),
    openPositions: Math.floor(rand() * 5), positionOnSymbol: rand() < 0.2, halted: rand() < 0.1,
  });
  const maxOpen = pick([1, 3, 5]), daily = pick([3, 2, 5]), dd = pick([10, 5, 20]);
  const settings = sbtRisk(makeRiskSettings({ riskPerTradePct: 1, maxOpenPositions: maxOpen, maxDailyLossPct: daily, maxDrawdownPct: dd, maxLeverage: 100, positionShare: false }));
  const signal = makeSignal({ action: buy ? Action.Buy : Action.Sell, leaning: buy ? Action.Buy : Action.Sell });
  signal.entry = entry;
  signal.stop = stop;
  signal.takeProfit = tp;
  signal.confidence = 100;
  signal.voters = 1;
  signal.agreeing = 1;
  const decision = evaluate(signal, view, settings, 0);
  const checks = decision.checks.filter((c) => c.key !== "size").map((c) => `${c.pass ? "+" : "-"} ${c.label}: ${c.detail}\n`).join("");
  say(`risk ${buy ? 1 : 0} ${g(entry)} ${g(stop)} ${g(tp)} ${g(view.equity)} ${g(view.dayStartEquity)} ${g(view.peakEquity)} ${view.openPositions} `
    + `${view.positionOnSymbol ? 1 : 0} ${view.halted ? 1 : 0} ${maxOpen} ${daily} ${dd}`, { checks, rewardRisk: decision.rewardRisk });
  riskChecks++;
}

// ---- the trading hours, Pakistan time ----
setTestClock(null);
let hoursChecks = 0;
{
  const hourSymbols = ["EURUSD", "GBPUSD", "USDCHF", "EURGBP", "USDJPY", "XAUUSD", "XAUGBP", "XAGUSD", "PAXGUSD", "NAS100", "US30", "USOIL", "BTCUSD", "EURPLN"];
  const rulesList = [
    { enabled: true, currencies_from: "22:00", all_from: "00:00", until: "05:00" },
    { enabled: false, currencies_from: "22:00", all_from: "00:00", until: "05:00" },
    { enabled: true, currencies_from: "9:30", all_from: "21:15", until: "06:45" },
    { enabled: true, currencies_from: "05:00", all_from: "05:00", until: "05:00" }, // the same time twice: never
    { enabled: true, currencies_from: "13:00", all_from: "18:00", until: "20:00" }, // within one day
    { enabled: true, currencies_from: "25:00", all_from: "00:00", until: "05:00" }, // broken: the pairs' time is skipped
    { enabled: true, currencies_from: "22:00", all_from: "ab:cd", until: "05:00" },
    { enabled: true, currencies_from: "22:00", all_from: "00:00", until: "5:0" }, // broken: no hold
    { enabled: true, currencies_from: "23:59", all_from: "00:01", until: "00:00" },
  ];
  const day = Date.UTC(2026, 11, 17, 0, 0, 0);
  const check = (symbol: string, rules: typeof rulesList[number], now: number) => {
    say(`hours ${symbol} ${rules.enabled ? 1 : 0} ${rules.currencies_from} ${rules.all_from} ${rules.until} ${now}`, hoursHold(symbol, rules, now) ?? "");
    hoursChecks++;
  };
  for (const symbol of ["EURUSD", "XAUUSD"]) for (let m = 0; m < 1440; m++) check(symbol, rulesList[0], day + m * 60_000 + 30_000);
  for (let n = 0; n < 4000; n++) check(pick(hourSymbols), pick(rulesList), day + Math.floor(rand() * 400 * 86_400_000) - 200 * 86_400_000);
}

// ---- run and compare ----
const output = execFileSync(DRIVER, { input: commands.join("\n") + "\n", encoding: "utf8", maxBuffer: 1 << 30 }).split("\n").filter((l) => l !== "");
if (output.length !== expected.length) throw new Error(`the driver answered ${output.length} commands of ${expected.length}`);

function same(a: unknown, b: unknown, where: string, diffs: string[]): void {
  if (typeof a === "number" && typeof b === "number") {
    if (!(Object.is(a, b) || (a === 0 && b === 0))) diffs.push(`${where}: MQL5 ${a} vs website ${b}`);
    return;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) { diffs.push(`${where}: MQL5 has ${a.length} items, the website ${b.length}`); return; }
    a.forEach((x, i) => same(x, b[i], `${where}[${i}]`, diffs));
    return;
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${where}.${k}`, diffs);
    return;
  }
  if (a !== b) diffs.push(`${where}: MQL5 ${JSON.stringify(a)} vs website ${JSON.stringify(b)}`);
}

const diffs: string[] = []; // the first ones, to show
let bad = 0; // every command that differs
output.forEach((line, i) => {
  let got = JSON.parse(line) as unknown;
  if (typeof expected[i] === "object" && expected[i] !== null && "checks" in (expected[i] as object)) {
    const g2 = got as { checks: string; rewardRisk: number };
    got = { ...g2, checks: g2.checks.split("\n").filter((l) => l && !l.includes("Position size")).map((l) => `${l}\n`).join("") };
  }
  const mine: string[] = [];
  same(got, expected[i], `command ${i + 1} (${names[i]})`, mine);
  if (mine.length) {
    bad++;
    diffs.push(...mine.slice(0, Math.max(0, 10 - diffs.length)));
  }
});
console.log(`QML model setups seen: ${JSON.stringify(seen)}`);
console.log(`QML filter and QML model: ${qmlChecks} checks; trailing stop: ${trailChecks} steps; news: ${newsChecks} checks; risk rules: ${riskChecks} checks; trading hours: ${hoursChecks} checks.`);
if (bad) {
  console.log(`FAIL: ${bad} of ${output.length} commands differ:\n  ${diffs.join("\n  ")}`);
  process.exit(1);
}
console.log(`PASS: 0 mismatches in ${output.length} commands.`);
