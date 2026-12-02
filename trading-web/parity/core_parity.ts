// SPDX-License-Identifier: GPL-3.0-or-later
//
// Differential test of the decision core: a few thousand random commands
// (risk evaluations, consensus panels, rule-based verdicts, printf
// formatting, paper-account sessions) are run through the C++ core
// (applications/trading/core, via parity/core_driver.cpp) and through the
// TypeScript port (lib/core); every number is compared bit for bit and every
// text character for character.
//
//   npx tsx parity/core_parity.ts [scale] [seed]
//
// Needs g++ (or $CXX). The C++ sources are found at ../applications/trading
// from this project, or at $TRADING_SRC. tests/core.parity.test.ts runs it
// under vitest when a compiler is there.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { formatFixed } from "../lib/core/cstd";
import {
  actionFromName,
  actionName,
  consensus,
  dailyLossReached,
  drawdownPct,
  drawdownReached,
  evaluate,
  makeAccountView,
  makeConsensusInput,
  makeIndicatorSummary,
  makePaperSettings,
  makeRiskSettings,
  makeSignal,
  makeSmcAnalysis,
  makeVerdict,
  PaperAccount,
  restartPeak,
  rulesVerdict,
  SmcTrend,
  type IndicatorSummary,
  type Position,
  type Trade,
  type Verdict,
} from "../lib/core";

const here = path.dirname(fileURLToPath(import.meta.url));

// ---- encoding --------------------------------------------------------------------

/** A number as a token both sides parse to the same double (strtod / Number). */
function n(v: number): string {
  if (Number.isNaN(v)) return "nan";
  if (v === Infinity) return "inf";
  if (v === -Infinity) return "-inf";
  if (Object.is(v, -0)) return "-0";
  return String(v); // the shortest text that reads back as exactly this double
}
function s(v: string): string {
  return v === "" ? "_" : v.replace(/ /g, "~");
}
function b(v: boolean): string {
  return v ? "1" : "0";
}

const bits = new DataView(new ArrayBuffer(8));
function hexOf(v: number): string {
  if (Number.isNaN(v)) return "nan";
  bits.setFloat64(0, v);
  return bits.getBigUint64(0).toString(16).padStart(16, "0");
}

// ---- random commands -----------------------------------------------------------------

/** mulberry32: a small seeded generator, so a failing case can be found again. */
function generator(seed: number) {
  let a = seed >>> 0;
  const r = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo: number, hi: number): number => lo + Math.floor(r() * (hi - lo + 1));
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(r() * items.length)];
  const chance = (p: number): boolean => r() < p;
  const cents = (v: number): number => Math.round(v * 100) / 100;
  return { r, int, pick, chance, cents };
}

function fmtCases(g: ReturnType<typeof generator>, count: number): string[] {
  const specials = [
    0, -0, NaN, Infinity, -Infinity, 0.5, 1.5, 2.5, -0.5, -2.5, 0.125, 0.375, -0.125, 2.675, 1.005, 1e-7, -1e-9,
    1e21, 1.5e22, 123456789012345678901234, 5e-324, 1.7976931348623157e308, 99.995, 9.995, 0.045, 59.95, 1.45,
  ];
  const out: string[] = [];
  for (let i = 0; i < count; ++i) {
    let v: number;
    const kind = g.int(0, 3);
    if (kind === 0) v = g.pick(specials);
    else if (kind === 1) v = g.int(-50, 50) + g.int(0, 7) / 8; // exact ties at 1 to 3 decimals
    else if (kind === 2) v = (g.chance(0.5) ? -1 : 1) * g.r() * 10 ** g.int(-6, 9);
    else v = g.int(-100000, 100000) / 1000 + 0.0005 * g.pick([1, -1]); // near decimal ties
    out.push(`fmt ${g.int(0, 3)} ${b(g.chance(0.3))} ${n(v)}`);
  }
  return out;
}

function evalCases(g: ReturnType<typeof generator>, count: number): string[] {
  const out: string[] = [];
  const now = 1700000000000;
  for (let i = 0; i < count; ++i) {
    // Most cases are trades the rules may well allow, so that the sizing is
    // compared too (a refused decision has its size zeroed); the rest are wild.
    const plausible = g.chance(0.6);
    const action = plausible ? g.pick(["buy", "sell"]) : g.pick(["buy", "sell", "hold", "buy", "sell"]);
    const entry = g.pick([100, 0.8, 1.0845, 30000, g.cents(1 + g.r() * 50000), g.r() * 2, ...(plausible ? [] : [0])]);
    const long = action === "buy" || (action === "hold" && g.chance(0.5));
    const wrong = !plausible && g.chance(0.1);
    const stopDistance = plausible
      ? g.pick([0.001, 0.02, 0.05, 0.001 + g.r() * 0.09])
      : g.pick([0.0004, 0.02, 0.1, 0.11, g.r() * 0.12, g.r() * 0.01]);
    const targetDistance = stopDistance * (plausible ? g.pick([1.5, 2, 3, 1.5 + g.r() * 3]) : g.pick([1, 1.5, 1.45, 2, 3, g.r() * 4]));
    const side = long !== wrong ? 1 : -1;
    const stop = !plausible && g.chance(0.05) ? g.pick([0, NaN, -5]) : entry * (1 - side * stopDistance);
    const target = entry * (1 + side * targetDistance);
    const voters = plausible ? g.int(1, 5) : g.int(0, 5);
    const agreeing = plausible ? voters : g.int(0, voters);
    const note = plausible ? "" : g.pick(["", "Only 1 of 4 analysts agree.", "Every analyst says hold."]);
    const equity = plausible ? g.cents(1000 + g.r() * 50000) : g.pick([10000, 5, 0, g.cents(g.r() * 20000), 10800, 9700]);
    const available = plausible
      ? g.pick([equity, g.cents(equity * (0.3 + g.r() * 0.7))])
      : g.pick([equity, 0, g.cents(equity * g.r()), equity * 2, -10]);
    const dayStart = plausible ? equity * (1 + g.r() * 0.02) : g.pick([equity, 10000, 0, equity * (1 + g.r() * 0.05)]);
    const peak = plausible ? equity * (1 + g.r() * 0.05) : g.pick([equity, 12000, 0, equity * (1 + g.r() * 0.15)]);
    const lastLoss = plausible
      ? g.pick([0, now - 2 * 3600000])
      : g.pick([0, now - g.int(0, 60) * 60000 - g.int(0, 59999), now - 30 * 60000, -1]);
    const sbt = g.chance(0.25);
    const settings = [
      g.pick([1, 0.5, g.r() * 5]),
      g.pick([3, g.r() * 5]),
      g.pick([10, g.r() * 20]),
      sbt ? 0 : plausible ? 1.5 : g.pick([1.5, g.r() * 3]),
      sbt ? 0 : plausible ? 60 : g.pick([60, g.r() * 100]),
      sbt ? 0 : plausible ? g.int(1, 2) : g.int(0, 5),
      plausible ? g.int(3, 10) : g.int(0, 10),
      sbt ? 0 : g.pick([30, g.int(0, 120)]),
      g.pick([1, 0.5, 2, g.r() * 3]),
      g.pick([10, 0, g.r() * 100]),
      sbt ? 0 : plausible ? 0.05 : g.pick([0.05, g.r() * 0.5]),
      sbt ? 1e9 : plausible ? 10 : g.pick([10, g.r() * 15]),
    ];
    out.push(
      [
        "eval",
        action,
        n(plausible ? g.pick([60, 75, 100, 60 + g.r() * 40]) : g.pick([75, 60, 59.9, g.cents(g.r() * 100), g.r() * 100, 100])),
        n(entry),
        n(stop),
        n(target),
        voters,
        agreeing,
        s(note),
        n(equity),
        n(available),
        n(dayStart),
        n(peak),
        n(g.r() * 100 - 50),
        plausible ? g.int(0, 2) : g.int(0, 4),
        b(!plausible && g.chance(0.1)),
        lastLoss,
        b(!plausible && g.chance(0.05)),
        b(g.chance(0.3)),
        ...settings.map(n),
        now,
      ].join(" "),
    );
  }
  return out;
}

function consensusCases(g: ReturnType<typeof generator>, count: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < count; ++i) {
    const price = g.pick([100, 0.8, g.cents(1 + g.r() * 50000)]);
    const atr = g.pick([0, price * 0.01, price * g.r() * 0.05, price * 2]);
    const verdicts: string[] = [];
    const panel = g.int(0, 6);
    for (let k = 0; k < panel; ++k) {
      const source = g.pick(["rules", "openai", "anthropic", "gemini", "nvidia", "x"]);
      const action = g.pick(["buy", "sell", "hold", "LONG", "SHORT", "maybe"]);
      const side = actionFromName(action) === "sell" ? -1 : 1;
      const levels = g.chance(0.7);
      const flip = g.chance(0.15) ? -1 : 1;
      const stop = levels ? price * (1 - side * flip * g.pick([0.02, 0.03, g.r() * 0.1])) : 0;
      const target = levels ? price * (1 + side * flip * g.pick([0.04, 0.08, g.r() * 0.2])) : 0;
      const confidence = g.chance(0.05) ? g.pick([NaN, 500, -20, Infinity]) : g.pick([80, 70, 60, g.cents(g.r() * 100)]);
      verdicts.push([source, b(g.chance(0.85)), action, n(confidence), n(stop), n(target), s("because " + source)].join(" "));
    }
    out.push(
      ["cons", n(price), n(atr), n(g.pick([1.5, 0, g.r() * 3])), g.int(0, 4), panel, ...verdicts].join(" "),
    );
  }
  return out;
}

function summaryTokens(g: ReturnType<typeof generator>): string {
  const price = g.cents(1 + g.r() * 1000);
  return [
    b(g.chance(0.9)),
    s(g.pick(["", "Only 12 closed candles."])),
    n(price),
    n(g.pick([0, price * 0.01, price * g.r() * 0.1, price * 2])),
    n(g.pick([0, -0.4, 0.1, g.r() * 2 - 1])),
    g.pick(["bullish", "bearish", "mixed"]),
    g.pick(["overbought", "oversold", "neutral"]),
    g.pick(["rising", "falling", "flat"]),
  ].join(" ");
}

function rulesCases(g: ReturnType<typeof generator>, count: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < count; ++i) {
    const closed = g.int(30, 120);
    const events = Array.from({ length: g.int(0, 3) }, () => closed - 1 - g.int(0, 30)).sort((x, y) => x - y);
    const sweeps = Array.from({ length: g.int(0, 4) }, () => closed - 1 - g.int(0, 6)).sort((x, y) => x - y);
    const hasHigher = g.chance(0.7);
    out.push(
      [
        "rules",
        summaryTokens(g),
        b(hasHigher),
        ...(hasHigher ? [summaryTokens(g)] : []),
        b(g.chance(0.7)),
        closed,
        g.pick(["bullish", "bearish", "ranging"]),
        g.pick(["premium", "discount", "equilibrium"]),
        events.length,
        ...events.map((index) => `${index} ${b(g.chance(0.5))} ${b(g.chance(0.6))}`),
        sweeps.length,
        ...sweeps.map((index) => `${index} ${b(g.chance(0.5))}`),
        n(g.pick([1.5, 3, 0, g.r() * 4])),
      ].join(" "),
    );
  }
  return out;
}

function paperCases(g: ReturnType<typeof generator>, sessions: number, steps: number): string[] {
  const out: string[] = [];
  const symbols = ["AAA", "BBB", "CCC"] as const;
  const inverse: Record<string, boolean> = { AAA: false, BBB: true, CCC: false };
  for (let session = 0; session < sessions; ++session) {
    const start = g.pick([10000, 5000, g.cents(100 + g.r() * 1e6), -3]);
    out.push(`pnew ${n(start)} ${n(g.pick([0, 0.1, g.r()]))} ${n(g.pick([0, 0.02, g.r()]))}`);
    out.push("pdump");
    const price: Record<string, number> = { AAA: 100, BBB: 0.9, CCC: 30000 };
    let now = 20000 * 86400000 + g.int(0, 86400000);
    let equity = start > 0 ? start : 10000;
    let opened = 0; // popen commands so far: ids are at most this
    const someId = (): number => (opened > 0 && g.chance(0.85) ? g.int(Math.max(1, opened - 3), opened) : g.int(1, 12));
    for (let step = 0; step < steps; ++step) {
      const kind = g.r();
      const symbol = g.pick(symbols);
      const p = price[symbol];
      if (kind < 0.3) {
        const isLong = g.chance(0.5);
        const fraction = g.pick([0.01, 0.1, 0.3, 0.6, g.r() * 0.5]);
        const quantity = g.chance(0.05) ? g.pick([0, -1]) : inverse[symbol] ? equity * fraction : (equity * fraction) / p;
        const side = isLong !== g.chance(0.1) ? 1 : -1;
        const stop = p * (1 - side * g.pick([0.005, 0.02, g.r() * 0.05]));
        const target = p * (1 + side * g.pick([0.01, 0.04, g.r() * 0.1]));
        now += g.int(0, 3 * 3600000);
        ++opened;
        out.push(
          [
            "popen",
            symbol,
            b(isLong),
            n(quantity),
            n(g.chance(0.03) ? 0 : p),
            n(stop),
            n(target),
            now,
            n(g.cents(g.r() * 100)),
            s(g.pick(["", "rules", "anthropic"])),
            s(g.pick(["", "why not", "[SBT Model 7A] retest"])),
            b(inverse[symbol]),
          ].join(" "),
        );
      } else if (kind < 0.75) {
        const last = p * (1 + (g.r() - 0.5) * 0.04);
        price[symbol] = last;
        const high = g.chance(0.05) ? g.pick([0, NaN, last * 0.99]) : Math.max(last, p) * (1 + g.r() * 0.005);
        const low = g.chance(0.05) ? g.pick([0, NaN, last * 1.01]) : Math.min(last, p) * (1 - g.r() * 0.005);
        now += g.int(0, 2 * 3600000);
        out.push(`pprice ${symbol} ${n(g.chance(0.02) ? 0 : last)} ${n(high)} ${n(low)} ${now}`);
      } else if (kind < 0.83) {
        now += g.int(0, 3600000);
        out.push(`pclose ${someId()} ${n(g.chance(0.05) ? 0 : p)} ${now} ${g.pick(["manual", "signal_flip", "risk_halt"])}`);
      } else if (kind < 0.88) {
        now += g.int(0, 36 * 3600000);
        out.push(`pmark ${now}`);
      } else if (kind < 0.91) {
        out.push(`pcosts ${n(g.pick([0, 0.1, g.r(), -1, NaN]))} ${n(g.pick([0, 0.02, g.r(), -1, NaN]))}`);
      } else if (kind < 0.96) {
        out.push(`pdesc ${someId()} ${g.pick(["15m", "1h", "_"])} ${g.pick(['{"label":"4"}', "{}", "_"])}`);
      } else {
        out.push("presume");
      }
      out.push("pdump");
      if (g.chance(0.1)) equity = equity * (0.9 + g.r() * 0.2);
    }
  }
  return out;
}

function dayCases(g: ReturnType<typeof generator>, count: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < count; ++i) {
    const ms = g.pick([
      g.int(0, 2 ** 31) * 86400000 - g.int(0, 1),
      -g.int(0, 2 ** 40),
      Number.MAX_SAFE_INTEGER - g.int(0, 2 ** 30),
      -86400000,
      -86400001,
      g.int(1600000000000, 1900000000000),
    ]);
    out.push(`day ${ms}`);
  }
  return out;
}

/** The commands for one run: about 4 000 at scale 1. */
export function parityCommands(seed = 1, scale = 1): string[] {
  const g = generator(seed);
  return [
    ...fmtCases(g, 400 * scale),
    ...evalCases(g, 600 * scale),
    ...consensusCases(g, 400 * scale),
    ...rulesCases(g, 300 * scale),
    ...dayCases(g, 100 * scale),
    ...paperCases(g, 25 * scale, 50),
  ];
}

// ---- the TypeScript side ---------------------------------------------------------------

class Tokens {
  private i = 0;
  constructor(private readonly t: string[]) {}
  next(): string {
    if (this.i >= this.t.length) throw new Error("missing token");
    return this.t[this.i++];
  }
  s(): string {
    const x = this.next();
    return x === "_" ? "" : x.replace(/~/g, " ");
  }
  d(): number {
    const x = this.next();
    if (x === "nan") return NaN;
    if (x === "inf") return Infinity;
    if (x === "-inf") return -Infinity;
    return Number(x);
  }
  ll(): number {
    return Number(this.next());
  }
  b(): boolean {
    return this.next() === "1";
  }
}

class Line {
  private readonly parts: string[];
  constructor(kind: string) {
    this.parts = [kind];
  }
  str(v: string): this {
    this.parts.push(v);
    return this;
  }
  num(v: number): this {
    this.parts.push(hexOf(v));
    return this;
  }
  int(v: number): this {
    this.parts.push(String(v));
    return this;
  }
  bool(v: boolean): this {
    this.parts.push(v ? "1" : "0");
    return this;
  }
  get text(): string {
    return this.parts.join("|");
  }
}

function position(out: Line, p: Position): void {
  out.int(p.id).str(p.symbol).bool(p.isLong).bool(p.inverse).num(p.quantity).num(p.entry).num(p.stop).num(p.takeProfit);
  out.int(p.openedAt).num(p.openFee).num(p.lastPrice).num(p.confidence).str(p.lead).str(p.reasoning).str(p.interval);
  out.str(p.setup).num(p.high).num(p.low).int(p.highAt).int(p.lowAt);
}

function trade(out: Line, t: Trade): void {
  out.int(t.id).str(t.symbol).bool(t.isLong).bool(t.inverse).num(t.quantity).num(t.entry).num(t.exit).num(t.stop);
  out.num(t.takeProfit).int(t.openedAt).int(t.closedAt).num(t.fees).num(t.pnl).num(t.pnlPct).str(t.reason);
  out.num(t.confidence).str(t.lead).str(t.reasoning).str(t.interval).str(t.setup).num(t.high).num(t.low);
  out.int(t.highAt).int(t.lowAt);
}

function summary(in_: Tokens): IndicatorSummary {
  return makeIndicatorSummary({
    valid: in_.b(),
    reason: in_.s(),
    price: in_.d(),
    atr14: in_.d(),
    macdHistogram: in_.d(),
    trend: in_.s(),
    momentum: in_.s(),
    macdState: in_.s(),
  });
}

function smcTrend(name: string): SmcTrend {
  return name === "bullish" ? SmcTrend.Bullish : name === "bearish" ? SmcTrend.Bearish : SmcTrend.Ranging;
}

/** Runs the commands through lib/core, printing what core_driver.cpp prints. */
export function runTs(commands: readonly string[]): string[] {
  let account = new PaperAccount();
  let lastNow = 0;
  const run = (in_: Tokens): string => {
    const command = in_.next();
    switch (command) {
      case "fmt": {
        const decimals = in_.ll();
        const plus = in_.b();
        return "F|" + formatFixed(in_.d(), decimals, plus);
      }
      case "eval": {
        const signal = makeSignal({
          action: actionFromName(in_.next()),
          confidence: in_.d(),
          entry: in_.d(),
          stop: in_.d(),
          takeProfit: in_.d(),
          voters: in_.ll(),
          agreeing: in_.ll(),
          note: in_.s(),
        });
        const a = makeAccountView({
          equity: in_.d(),
          available: in_.d(),
          dayStartEquity: in_.d(),
          peakEquity: in_.d(),
          realizedToday: in_.d(),
          openPositions: in_.ll(),
          positionOnSymbol: in_.b(),
          lastLossOnSymbolMs: in_.ll(),
          halted: in_.b(),
          inverse: in_.b(),
        });
        const r = makeRiskSettings({
          riskPerTradePct: in_.d(),
          maxDailyLossPct: in_.d(),
          maxDrawdownPct: in_.d(),
          minRewardRisk: in_.d(),
          minConfidence: in_.d(),
          minAgreeing: in_.ll(),
          maxOpenPositions: in_.ll(),
          cooldownMinutes: in_.ll(),
          maxLeverage: in_.d(),
          minNotional: in_.d(),
          minStopPct: in_.d(),
          maxStopPct: in_.d(),
        });
        const now = in_.ll();
        const d = evaluate(signal, a, r, now);
        const out = new Line("R");
        out.bool(d.allowed).str(d.reason).num(d.quantity).num(d.notional).num(d.riskAmount).num(d.rewardRisk);
        out.bool(d.reducedByBalance).num(drawdownPct(a.equity, a.peakEquity)).bool(dailyLossReached(a, r));
        out.bool(drawdownReached(a, r));
        for (const c of d.checks) out.str(c.key).str(c.label).bool(c.pass).str(c.detail);
        return out.text;
      }
      case "cons": {
        const input = makeConsensusInput({ price: in_.d(), atr: in_.d(), minRewardRisk: in_.d(), minAgreeing: in_.ll() });
        const count = in_.ll();
        const verdicts: Verdict[] = [];
        for (let k = 0; k < count; ++k) {
          verdicts.push(
            makeVerdict({
              source: in_.s(),
              ok: in_.b(),
              action: actionFromName(in_.next()),
              confidence: in_.d(),
              stop: in_.d(),
              takeProfit: in_.d(),
              reasoning: in_.s(),
            }),
          );
        }
        const sig = consensus(verdicts, input);
        const out = new Line("C");
        out.str(actionName(sig.action)).num(sig.confidence).num(sig.entry).num(sig.stop).num(sig.takeProfit);
        out.num(sig.rewardRisk).int(sig.voters).int(sig.agreeing).int(sig.opposing).int(sig.holding);
        out.str(actionName(sig.leaning)).str(sig.lead).str(sig.reasoning).str(sig.note).int(sig.verdicts.length);
        return out.text;
      }
      case "rules": {
        const ta = summary(in_);
        const higher = in_.b() ? summary(in_) : null;
        const smc = makeSmcAnalysis({ valid: in_.b(), closedCandles: in_.ll(), trend: smcTrend(in_.s()), zone: in_.s() });
        const events = in_.ll();
        for (let k = 0; k < events; ++k) smc.events.push({ index: in_.ll(), bullish: in_.b(), changeOfCharacter: in_.b() });
        const sweeps = in_.ll();
        for (let k = 0; k < sweeps; ++k) smc.sweeps.push({ index: in_.ll(), bullish: in_.b() });
        const v = rulesVerdict(ta, higher, smc, in_.d());
        const out = new Line("V");
        out.str(v.source).bool(v.ok).str(v.error).str(actionName(v.action)).num(v.confidence).num(v.stop);
        out.num(v.takeProfit).str(v.reasoning);
        return out.text;
      }
      case "pnew":
        account = new PaperAccount(makePaperSettings({ startingBalance: in_.d(), feePct: in_.d(), slippagePct: in_.d() }));
        return "N";
      case "popen": {
        const symbol = in_.s();
        const isLong = in_.b();
        const quantity = in_.d();
        const price = in_.d();
        const stop = in_.d();
        const target = in_.d();
        const now = in_.ll();
        const confidence = in_.d();
        const lead = in_.s();
        const reasoning = in_.s();
        const inverse = in_.b();
        lastNow = now;
        const r = account.open(symbol, isLong, quantity, price, stop, target, now, confidence, lead, reasoning, inverse);
        const out = new Line("O");
        out.bool(r.ok).str(r.error);
        position(out, r.position);
        return out.text;
      }
      case "pprice": {
        const symbol = in_.s();
        const last = in_.d();
        const high = in_.d();
        const low = in_.d();
        const now = in_.ll();
        lastNow = now;
        const closed = account.onPrice(symbol, last, high, low, now);
        const out = new Line("P");
        out.int(closed.length);
        for (const t of closed) trade(out, t);
        return out.text;
      }
      case "pclose": {
        const id = in_.ll();
        const price = in_.d();
        const now = in_.ll();
        const reason = in_.s();
        lastNow = now;
        const t = account.close(id, price, now, reason);
        const out = new Line("X");
        out.bool(t !== null);
        if (t) trade(out, t);
        return out.text;
      }
      case "pmark": {
        lastNow = in_.ll();
        account.mark(lastNow);
        return "M";
      }
      case "pcosts": {
        const fee = in_.d();
        account.setCosts(fee, in_.d());
        return "K";
      }
      case "pdesc": {
        const id = in_.ll();
        const interval = in_.s();
        return new Line("D").bool(account.describe(id, interval, in_.s())).text;
      }
      case "presume":
        // TradingEngine::resumeTrading(): the peak starts again from the equity now.
        return new Line("S").bool(restartPeak(account)).text;
      case "pdump": {
        const out = new Line("A");
        const st = account.state();
        out.num(st.settings.startingBalance).num(st.settings.feePct).num(st.settings.slippagePct).num(st.balance);
        out.num(st.peakEquity).num(st.dayStartEquity).int(st.day).num(st.maxDrawdownPct).int(st.nextId);
        out.num(account.equity()).num(account.available()).num(account.unrealized()).num(account.marginInUse());
        out.num(account.realizedOn(PaperAccount.dayNumber(lastNow)));
        const stats = account.stats();
        out.int(stats.trades).int(stats.wins).int(stats.losses).num(stats.winRatePct).num(stats.totalPnl);
        out.num(stats.grossProfit).num(stats.grossLoss).num(stats.profitFactor).num(stats.bestTrade);
        out.num(stats.worstTrade).num(stats.averageWin).num(stats.averageLoss).num(stats.maxDrawdownPct);
        for (const symbol of ["AAA", "BBB", "CCC"]) out.int(account.lastLossOn(symbol)).bool(account.positionOn(symbol) !== null);
        out.int(st.positions.length);
        for (const p of st.positions) position(out, p);
        out.int(st.trades.length);
        for (const t of st.trades) trade(out, t);
        return out.text;
      }
      case "day":
        return new Line("Y").int(PaperAccount.dayNumber(in_.ll())).text;
      default:
        return "?|" + command;
    }
  };
  return commands.map((line) => run(new Tokens(line.split(" ").filter((w) => w !== ""))));
}

// ---- the C++ side ----------------------------------------------------------------------

export function tradingSources(): string {
  return process.env.TRADING_SRC ?? path.resolve(here, "../../applications/trading");
}

export function compiler(): string | null {
  const candidates = [process.env.CXX, "g++", "clang++"].filter((c): c is string => !!c);
  for (const c of candidates) {
    if (spawnSync(c, ["--version"], { stdio: "ignore" }).status === 0) return c;
  }
  return null;
}

/** Builds core_driver.cpp against the C++ core and runs the commands through it; null without a compiler or sources. */
export function runCpp(commands: readonly string[]): string[] | null {
  const cxx = compiler();
  const src = tradingSources();
  if (!cxx || !existsSync(path.join(src, "core/paper.cpp"))) return null;
  const dir = mkdtempSync(path.join(tmpdir(), "core-parity-"));
  try {
    const driver = path.join(dir, "core_driver");
    const build = spawnSync(
      cxx,
      [
        "-std=c++17",
        "-O1",
        "-I" + src,
        path.join(src, "core/signal.cpp"),
        path.join(src, "core/risk.cpp"),
        path.join(src, "core/paper.cpp"),
        path.join(here, "core_driver.cpp"),
        "-o",
        driver,
      ],
      { encoding: "utf8" },
    );
    if (build.status !== 0) throw new Error("core_driver.cpp does not build:\n" + build.stderr);
    const run = spawnSync(driver, [], { input: commands.join("\n") + "\n", encoding: "utf8", maxBuffer: 1 << 30 });
    if (run.status !== 0) throw new Error("core_driver failed:\n" + run.stderr);
    return run.stdout.split("\n").slice(0, -1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface ParityResult {
  compared: number;
  byKind: Record<string, number>;
  mismatches: { command: string; cpp: string; ts: string }[];
}

/** Runs both sides; null when the C++ side cannot be built here. */
export function runParity(seed = 1, scale = 1): ParityResult | null {
  const commands = parityCommands(seed, scale);
  const cpp = runCpp(commands);
  if (!cpp) return null;
  const ts = runTs(commands);
  if (cpp.length !== commands.length) throw new Error(`the driver answered ${cpp.length} of ${commands.length} commands`);
  const result: ParityResult = { compared: commands.length, byKind: {}, mismatches: [] };
  commands.forEach((command, i) => {
    const kind = command.split(" ")[0];
    result.byKind[kind] = (result.byKind[kind] ?? 0) + 1;
    if (cpp[i] !== ts[i]) result.mismatches.push({ command, cpp: cpp[i], ts: ts[i] });
  });
  return result;
}

function main(): void {
  const scale = Number(process.argv[2] ?? 1);
  const seed = Number(process.argv[3] ?? 1);
  const result = runParity(seed, scale);
  if (!result) {
    console.log("SKIP: no C++ compiler or no C++ sources at " + tradingSources());
    process.exit(77);
  }
  console.log(`${result.compared} commands (${Object.entries(result.byKind).map(([k, v]) => `${k} ${v}`).join(", ")})`);
  for (const m of result.mismatches.slice(0, 10)) {
    console.log(`MISMATCH ${m.command}\n  C++: ${m.cpp}\n  TS:  ${m.ts}`);
  }
  console.log(`${result.mismatches.length} mismatches`);
  process.exit(result.mismatches.length ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
