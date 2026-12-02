// SPDX-License-Identifier: GPL-3.0-or-later
//
// The tests of the decision core (consensus, rule-based analyst, risk rules,
// paper account): applications/trading/tests/test_core.cpp ported check for
// check. Every CHECK and NEAR of the C++ is one CHECK or NEAR here, with the
// same inputs, the same expected values and the same tolerances; each C++
// test function is a describe block and each of its { ... } blocks a test.
// The last test makes sure all 356 checks ran (35 + 48 + 29 + 76 + 131 + 37,
// the counts the C++ program reaches, loops and conditional checks included).
//
// Where the TypeScript API differs from the C++ in form only:
//  - volatilityLevels() returns the levels or null instead of filling two
//    out-parameters and returning a bool (volatilityLevelsInto() below
//    restores the C++ shape for the test);
//  - PaperAccount.close() returns the closed trade or null instead of a bool
//    and an out-parameter;
//  - positionOn() returns null instead of nullptr; copies of state are taken
//    with structuredClone where the C++ copies a struct.
// Nothing is omitted.

import { beforeAll, describe, expect, it } from "vitest";

import {
  Action,
  actionFromName,
  actionName,
  consensus,
  dailyLossReached,
  drawdownPct,
  drawdownReached,
  evaluate,
  levelsValid,
  makeAccountView,
  makeConsensusInput,
  makeIndicatorSummary,
  makePaperSettings,
  makeRiskSettings,
  makeSignal,
  makeSmcAnalysis,
  makeVerdict,
  moveValue,
  notionalOf,
  PaperAccount,
  rewardRisk,
  rulesVerdict,
  SmcTrend,
  volatilityLevels,
  type AccountView,
  type IndicatorSummary,
  type RiskCheck,
  type RiskDecision,
  type Signal,
  type SmcAnalysis,
  type Trade,
  type Verdict,
} from "@/lib/core";

// ---- the C++ test's CHECK and NEAR -------------------------------------------------

const expectedChecks: Record<string, number> = {
  testNamesAndLevels: 35,
  testConsensus: 48,
  testRules: 29,
  testRisk: 76,
  testPaper: 131,
  testInverseMarkets: 37,
};
const ran: Record<string, number> = {};
let group = "";

function counted(): void {
  ran[group] = (ran[group] ?? 0) + 1;
}

function CHECK(cond: boolean, what = "CHECK"): void {
  counted();
  expect(cond, what).toBe(true);
}

function NEAR(a: number, b: number, eps: number): void {
  counted();
  // Exactly the C++ test: fails on NaN, passes when |a - b| <= eps.
  expect(Math.abs(a - b) <= eps, `${a}, expected ${b} (within ${eps})`).toBe(true);
}

function inGroup(name: string): void {
  beforeAll(() => {
    group = name;
  });
}

const NaN_ = Number.NaN; // std::numeric_limits<double>::quiet_NaN()
const Inf = Number.POSITIVE_INFINITY; // std::numeric_limits<double>::infinity()

function vote(source: string, action: Action, confidence: number, stop = 0, target = 0): Verdict {
  return makeVerdict({
    source,
    ok: true,
    action,
    confidence,
    stop,
    takeProfit: target,
    reasoning: "because " + source,
  });
}

function failed(source: string): Verdict {
  return makeVerdict({ source, error: "no key" });
}

// ---- testNamesAndLevels --------------------------------------------------------------

describe("testNamesAndLevels", () => {
  inGroup("testNamesAndLevels");

  it("names and levels", () => {
    CHECK(actionFromName("BUY") === Action.Buy);
    CHECK(actionFromName(" Long ") === Action.Buy);
    CHECK(actionFromName("sell") === Action.Sell);
    CHECK(actionFromName("SHORT") === Action.Sell);
    CHECK(actionFromName("hold") === Action.Hold);
    CHECK(actionFromName("") === Action.Hold);
    CHECK(actionFromName("buy now!") === Action.Hold);
    CHECK(actionName(Action.Buy) === "buy");
    CHECK(actionName(Action.Sell) === "sell");
    CHECK(actionName(Action.Hold) === "hold");

    CHECK(levelsValid(Action.Buy, 100, 95, 110));
    CHECK(!levelsValid(Action.Buy, 100, 105, 110)); // stop above a long entry
    CHECK(!levelsValid(Action.Buy, 100, 95, 99)); // target below a long entry
    CHECK(!levelsValid(Action.Buy, 100, 100, 110)); // stop at the entry
    CHECK(levelsValid(Action.Sell, 100, 105, 90));
    CHECK(!levelsValid(Action.Sell, 100, 95, 90));
    CHECK(!levelsValid(Action.Sell, 100, 105, 101));
    CHECK(!levelsValid(Action.Hold, 100, 95, 110));
    CHECK(!levelsValid(Action.Buy, 100, 0, 110));
    CHECK(!levelsValid(Action.Buy, 100, -5, 110));
    CHECK(!levelsValid(Action.Buy, 100, NaN_, 110));
    CHECK(!levelsValid(Action.Buy, 100, 95, Inf));

    NEAR(rewardRisk(Action.Buy, 100, 95, 110), 2.0, 1e-12);
    NEAR(rewardRisk(Action.Sell, 100, 104, 94), 1.5, 1e-12);
    NEAR(rewardRisk(Action.Buy, 100, 105, 110), 0.0, 0);

    // The C++ shape: a bool, and the levels written to stop and target.
    const out = { stop: 0, target: 0 };
    const volatilityLevelsInto = (action: Action, entry: number, atr: number, ratio: number): boolean => {
      const levels = volatilityLevels(action, entry, atr, ratio);
      if (!levels) return false;
      out.stop = levels.stop;
      out.target = levels.takeProfit;
      return true;
    };
    CHECK(volatilityLevelsInto(Action.Buy, 100, 2, 2.0));
    NEAR(out.stop, 97, 1e-12);
    NEAR(out.target, 106, 1e-12);
    CHECK(volatilityLevelsInto(Action.Sell, 100, 2, 3.0));
    NEAR(out.stop, 103, 1e-12);
    NEAR(out.target, 91, 1e-12);
    CHECK(!volatilityLevelsInto(Action.Hold, 100, 2, 2.0));
    CHECK(!volatilityLevelsInto(Action.Buy, 100, 0, 2.0));
    CHECK(!volatilityLevelsInto(Action.Buy, 100, 80, 2.0)); // stop would be negative
    CHECK(!volatilityLevelsInto(Action.Sell, 100, 40, 2.0)); // target would be negative
  });
});

// ---- testConsensus -------------------------------------------------------------------

describe("testConsensus", () => {
  inGroup("testConsensus");
  const input = makeConsensusInput({ price: 100, atr: 2, minRewardRisk: 1.5, minAgreeing: 2 });

  it("nobody answered", () => {
    const s = consensus([failed("openai"), failed("gemini")], input);
    CHECK(s.action === Action.Hold);
    CHECK(s.voters === 0);
    CHECK(s.note !== "");
    CHECK(s.verdicts.length === 2);
  });

  it("three buy at 80, one holds: (240 - 0) / 4 = 60", () => {
    const s = consensus(
      [
        vote("rules", Action.Buy, 80, 96, 108),
        vote("openai", Action.Buy, 80, 97, 109),
        vote("anthropic", Action.Buy, 80, 95, 110),
        vote("gemini", Action.Hold, 0),
      ],
      input,
    );
    CHECK(s.action === Action.Buy);
    NEAR(s.confidence, 60, 1e-12);
    CHECK(s.voters === 4 && s.agreeing === 3 && s.opposing === 0 && s.holding === 1);
    NEAR(s.stop, 96, 1e-12); // median of 95, 96, 97
    NEAR(s.takeProfit, 109, 1e-12); // median of 108, 109, 110
    NEAR(s.rewardRisk, 9.0 / 4.0, 1e-12);
    NEAR(s.entry, 100, 0);
  });

  it("an opposing vote takes weight away: (240 - 70) / 4 = 42.5", () => {
    const s = consensus(
      [
        vote("a", Action.Buy, 80, 96, 108),
        vote("b", Action.Buy, 80, 96, 108),
        vote("c", Action.Buy, 80, 96, 108),
        vote("d", Action.Sell, 70, 104, 92),
      ],
      input,
    );
    CHECK(s.action === Action.Buy);
    NEAR(s.confidence, 42.5, 1e-12);
    CHECK(s.opposing === 1);
  });

  it("sell side wins; the lead is the most confident seller", () => {
    const s = consensus(
      [vote("a", Action.Sell, 60, 104, 92), vote("b", Action.Sell, 90, 103, 94), vote("c", Action.Buy, 50, 96, 108)],
      input,
    );
    CHECK(s.action === Action.Sell);
    CHECK(s.lead === "b");
    CHECK(s.reasoning === "because b");
    NEAR(s.confidence, 100.0 / 3.0, 1e-9);
    NEAR(s.stop, 103.5, 1e-12);
    NEAR(s.takeProfit, 93, 1e-12);
  });

  it("one buyer among four: not enough agree", () => {
    const s = consensus(
      [vote("a", Action.Buy, 90, 96, 108), vote("b", Action.Hold, 0), vote("c", Action.Hold, 0), vote("d", Action.Hold, 0)],
      input,
    );
    CHECK(s.action === Action.Hold);
    CHECK(s.leaning === Action.Buy);
    CHECK(s.agreeing === 1);
    CHECK(s.note !== "");
    NEAR(s.confidence, 22.5, 1e-12);
  });

  it("a single analyst (no model keys): its word is enough", () => {
    const s = consensus([vote("rules", Action.Buy, 71, 97, 106), failed("openai")], input);
    CHECK(s.action === Action.Buy);
    CHECK(s.voters === 1 && s.agreeing === 1);
    NEAR(s.confidence, 71, 1e-12);
  });

  it("an even split", () => {
    const s = consensus([vote("a", Action.Buy, 70, 96, 108), vote("b", Action.Sell, 70, 104, 92)], input);
    CHECK(s.action === Action.Hold);
    CHECK(s.leaning === Action.Hold);
    CHECK(s.note !== "");
    CHECK(s.agreeing === 1 && s.opposing === 1 && s.holding === 0 && s.voters === 2);
  });

  it("the counts always add up to the analysts that answered", () => {
    const panels: Verdict[][] = [
      [vote("a", Action.Buy, 80, 96, 108), vote("b", Action.Sell, 70, 104, 92), vote("c", Action.Hold, 0), failed("d")],
      [vote("a", Action.Hold, 0), vote("b", Action.Hold, 0)],
      [vote("a", Action.Sell, 60, 104, 92), vote("b", Action.Sell, 60, 104, 92), vote("c", Action.Buy, 10, 96, 108)],
    ];
    for (const panel of panels) {
      const s = consensus(panel, input);
      CHECK(s.agreeing + s.opposing + s.holding === s.voters);
    }
  });

  it("everybody holds", () => {
    const s = consensus([vote("a", Action.Hold, 0), vote("b", Action.Hold, 0)], input);
    CHECK(s.action === Action.Hold);
    CHECK(s.holding === 2);
  });

  it("levels on the wrong side are ignored; the valid ones are used", () => {
    const s = consensus([vote("a", Action.Buy, 80, 105, 110), vote("b", Action.Buy, 80, 96, 108)], input);
    CHECK(s.action === Action.Buy);
    NEAR(s.stop, 96, 1e-12);
    NEAR(s.takeProfit, 108, 1e-12);
  });

  it("no analyst gave levels: 1.5 ATR stop, target at max(minRR, 2) times that", () => {
    const s = consensus([vote("a", Action.Sell, 80), vote("b", Action.Sell, 80)], input);
    CHECK(s.action === Action.Sell);
    NEAR(s.stop, 103, 1e-12);
    NEAR(s.takeProfit, 94, 1e-12);
    NEAR(s.rewardRisk, 2.0, 1e-12);
  });

  it("no levels and no volatility: no trade", () => {
    const bare = { ...input, atr: 0 };
    const s = consensus([vote("a", Action.Buy, 80), vote("b", Action.Buy, 80)], bare);
    CHECK(s.action === Action.Hold);
    CHECK(s.note !== "");
  });

  it("confidence out of range or not a number is clamped, never propagated", () => {
    const s = consensus([vote("a", Action.Buy, 500, 96, 108), vote("b", Action.Buy, NaN_, 96, 108)], input);
    CHECK(s.action === Action.Buy);
    NEAR(s.confidence, 50, 1e-12);
  });
});

// ---- testRules -----------------------------------------------------------------------

// The C++ helper also sets volumeState = "normal", a field the rule-based
// analyst does not read (and IndicatorSummary does not carry).
function summary(trend: string): IndicatorSummary {
  return makeIndicatorSummary({ valid: true, price: 100, atr14: 2, trend, momentum: "neutral", macdState: "flat" });
}

describe("testRules", () => {
  inGroup("testRules");
  const none: SmcAnalysis = makeSmcAnalysis(); // valid = false: structure is not counted

  it("not enough history", () => {
    const ta = makeIndicatorSummary({ reason: "Only 12 closed candles." });
    const v = rulesVerdict(ta, null, none, 1.5);
    CHECK(!v.ok);
    CHECK(v.error === "Only 12 closed candles.");
  });

  it("trend alone (2 points) does not trade", () => {
    const v = rulesVerdict(summary("bullish"), null, none, 1.5);
    CHECK(v.ok);
    CHECK(v.action === Action.Hold);
    NEAR(v.confidence, 0, 0);
    CHECK(v.reasoning.includes("+2"));
  });

  it("trend + higher timeframe = 3 points: the weakest buy, 55", () => {
    const higher = summary("bullish");
    const v = rulesVerdict(summary("bullish"), higher, none, 1.5);
    CHECK(v.action === Action.Buy);
    NEAR(v.confidence, 55, 1e-12);
    NEAR(v.stop, 97, 1e-12);
    NEAR(v.takeProfit, 106, 1e-12);
  });

  it("everything bearish", () => {
    const ta = summary("bearish");
    ta.macdState = "falling";
    ta.macdHistogram = -0.4;
    const higher = summary("bearish");
    const smc = makeSmcAnalysis({
      valid: true,
      closedCandles: 100, // the newest closed candle is number 99
      trend: SmcTrend.Bearish,
      zone: "premium",
      // 19 candles ago: the oldest that still counts
      events: [{ index: 80, bullish: false, changeOfCharacter: true }],
      // 2 candles ago: the oldest that still counts
      sweeps: [{ index: 97, bullish: false }],
    });
    const v = rulesVerdict(ta, higher, smc, 3.0);
    CHECK(v.action === Action.Sell);
    // -2 -1 -1 -1 -1 -1 -1 = -8: 55 + 5 * 8 = 95
    NEAR(v.confidence, 95, 1e-12);
    NEAR(v.stop, 103, 1e-12);
    NEAR(v.takeProfit, 91, 1e-12); // ratio 3
    CHECK(v.reasoning.includes("-8"));

    // On a real market the last change of character can be days old and
    // old levels are wicked through all the time: neither counts then.
    const stale = structuredClone(smc);
    stale.events[0].index = 79; // 20 candles ago
    const oldEvent = rulesVerdict(ta, higher, stale, 3.0);
    NEAR(oldEvent.confidence, 87, 1e-12); // -7
    CHECK(!oldEvent.reasoning.includes("change of character"));
    stale.sweeps[0].index = 96; // 3 candles ago
    const oldSweep = rulesVerdict(ta, higher, stale, 3.0);
    NEAR(oldSweep.confidence, 79, 1e-12); // -6
    CHECK(!oldSweep.reasoning.includes("swept"));

    // Fresh sweeps of both sides say nothing about direction.
    const both = structuredClone(smc);
    both.sweeps.push({ index: 99, bullish: true });
    const twoSided = rulesVerdict(ta, higher, both, 3.0);
    NEAR(twoSided.confidence, 87, 1e-12); // -7: the sweep point is gone, nothing is added
    CHECK(!twoSided.reasoning.includes("swept"));
    // A fresh sweep of the lows alone is a point for the buyers.
    both.sweeps.shift();
    const lowsOnly = rulesVerdict(ta, higher, both, 3.0);
    NEAR(lowsOnly.confidence, 79, 1e-12); // -7 + 1 = -6
    CHECK(lowsOnly.reasoning.includes("+ sell-side liquidity just swept"));
  });

  it("an overbought market takes a point off a bullish reading", () => {
    const ta = summary("bullish");
    ta.momentum = "overbought";
    const higher = summary("bullish");
    const v = rulesVerdict(ta, higher, none, 1.5);
    CHECK(v.action === Action.Hold); // 2 + 1 - 1 = 2
  });

  it("a rising histogram counts only above zero", () => {
    const ta = summary("bullish");
    ta.macdState = "rising";
    ta.macdHistogram = -0.1;
    const higher = summary("bullish");
    const below = rulesVerdict(ta, higher, none, 1.5);
    NEAR(below.confidence, 55, 1e-12); // 3 points
    ta.macdHistogram = 0.1;
    const above = rulesVerdict(ta, higher, none, 1.5);
    NEAR(above.confidence, 63, 1e-12); // 4 points
  });

  it("a trade without volatility has no levels, so it is not a trade", () => {
    const ta = summary("bullish");
    ta.atr14 = 0;
    const higher = summary("bullish");
    const v = rulesVerdict(ta, higher, none, 1.5);
    CHECK(v.action === Action.Hold);
    NEAR(v.confidence, 0, 0);
  });

  it("an invalid higher timeframe is ignored", () => {
    const higher = makeIndicatorSummary();
    const v = rulesVerdict(summary("bullish"), higher, none, 1.5);
    CHECK(v.action === Action.Hold);
  });
});

// ---- testRisk ------------------------------------------------------------------------

function buySignal(): Signal {
  return makeSignal({ action: Action.Buy, confidence: 75, entry: 100, stop: 98, takeProfit: 106, voters: 4, agreeing: 3 });
}

function freshAccount(): AccountView {
  return makeAccountView({ equity: 10000, available: 10000, dayStartEquity: 10000, peakEquity: 10000 });
}

function find(d: RiskDecision, key: string): RiskCheck {
  const c = d.checks.find((check) => check.key === key);
  if (!c) throw new Error(`no check "${key}"`); // the C++ would dereference a null pointer
  return c;
}

describe("testRisk", () => {
  inGroup("testRisk");
  const settings = makeRiskSettings();
  const now = 1700000000000;

  it("the plain case: 1 % of 10 000 at risk over a 4-point stop = 25 units", () => {
    const s = buySignal();
    s.stop = 96;
    s.takeProfit = 112;
    const d = evaluate(s, freshAccount(), settings, now);
    CHECK(d.allowed);
    CHECK(d.reason === "");
    NEAR(d.quantity, 25, 1e-9);
    NEAR(d.notional, 2500, 1e-9);
    NEAR(d.riskAmount, 100, 1e-9);
    NEAR(d.rewardRisk, 3.0, 1e-12);
    CHECK(!d.reducedByBalance);
    CHECK(d.checks.length === 10);
    for (const c of d.checks) CHECK(c.pass, `check ${c.key}: ${c.detail}`);
  });

  it("a 2-point stop wants 5 000, more than a third of the account: cut to the share", () => {
    const d = evaluate(buySignal(), freshAccount(), settings, now);
    CHECK(d.allowed);
    CHECK(d.reducedByBalance);
    NEAR(d.notional, 10000.0 / 3.0, 1e-6);
    NEAR(d.quantity, 100.0 / 3.0, 1e-9);
    NEAR(d.riskAmount, 200.0 / 3.0, 1e-9);
    CHECK(find(d, "size").detail.includes("limited by the account"));
  });

  it("the share follows the number of positions allowed", () => {
    const two = { ...settings, maxOpenPositions: 2 };
    NEAR(evaluate(buySignal(), freshAccount(), two, now).notional, 5000, 1e-6); // exactly the risk size
    CHECK(!evaluate(buySignal(), freshAccount(), two, now).reducedByBalance);
    const one = { ...settings, maxOpenPositions: 1 };
    const tight = buySignal();
    tight.stop = 99.9; // 0.1 away: 100 000 wanted
    tight.takeProfit = 100.3;
    const d = evaluate(tight, freshAccount(), one, now);
    CHECK(d.allowed);
    CHECK(d.reducedByBalance);
    NEAR(d.notional, 9950, 1e-6); // one position may take it all: 99.5 % of the balance
    NEAR(d.riskAmount, 9.95, 1e-9);
  });

  it("what is left of the balance is the lower ceiling", () => {
    const a = freshAccount();
    a.available = 1000;
    a.openPositions = 2;
    const d = evaluate(buySignal(), a, settings, now);
    CHECK(d.allowed);
    NEAR(d.notional, 995, 1e-6);
  });

  it("hold", () => {
    const s = buySignal();
    s.action = Action.Hold;
    s.note = "Only 1 of 4 analysts agree.";
    const d = evaluate(s, freshAccount(), settings, now);
    CHECK(!d.allowed);
    CHECK(d.reason.includes("Only 1 of 4"));
    NEAR(d.quantity, 0, 0);
    CHECK(!find(d, "signal").pass);
  });

  it("confidence one tenth below the bar, and exactly at it", () => {
    const s = buySignal();
    s.confidence = 59.9;
    CHECK(!evaluate(s, freshAccount(), settings, now).allowed);
    s.confidence = 60;
    CHECK(evaluate(s, freshAccount(), settings, now).allowed);
  });

  it("agreement: 1 of 4 fails, 1 of 1 passes (rules only, no model keys)", () => {
    const s = buySignal();
    s.agreeing = 1;
    const d = evaluate(s, freshAccount(), settings, now);
    CHECK(!d.allowed);
    CHECK(!find(d, "agreement").pass);
    s.voters = 1;
    CHECK(evaluate(s, freshAccount(), settings, now).allowed);
    s.voters = 0;
    s.agreeing = 0;
    CHECK(!evaluate(s, freshAccount(), settings, now).allowed);
  });

  it("stop on the wrong side, too close, too far", () => {
    const s = buySignal();
    s.stop = 101;
    CHECK(!find(evaluate(s, freshAccount(), settings, now), "stop").pass);
    s.stop = 99.96; // 0.04 %
    s.takeProfit = 100.2;
    CHECK(!find(evaluate(s, freshAccount(), settings, now), "stop").pass);
    s.stop = 89; // 11 %
    s.takeProfit = 130;
    CHECK(!find(evaluate(s, freshAccount(), settings, now), "stop").pass);
    s.stop = 90; // exactly 10 %
    CHECK(find(evaluate(s, freshAccount(), settings, now), "stop").pass);
  });

  it("reward to risk below, and exactly at, the minimum", () => {
    const s = buySignal();
    s.takeProfit = 102.9; // 1.45
    const d = evaluate(s, freshAccount(), settings, now);
    CHECK(!d.allowed);
    CHECK(!find(d, "reward").pass);
    s.takeProfit = 103; // 1.5
    CHECK(evaluate(s, freshAccount(), settings, now).allowed);
  });

  it("positions", () => {
    const a = freshAccount();
    a.positionOnSymbol = true;
    CHECK(!find(evaluate(buySignal(), a, settings, now), "positions").pass);
    a.positionOnSymbol = false;
    a.openPositions = 3;
    CHECK(!evaluate(buySignal(), a, settings, now).allowed);
    a.openPositions = 2;
    CHECK(evaluate(buySignal(), a, settings, now).allowed);
  });

  it("daily loss: 3 % of the day's start", () => {
    const a = freshAccount();
    a.equity = 9700;
    a.available = 9700;
    CHECK(dailyLossReached(a, settings));
    CHECK(!find(evaluate(buySignal(), a, settings, now), "daily_loss").pass);
    a.equity = 9701;
    CHECK(!dailyLossReached(a, settings));
    CHECK(evaluate(buySignal(), a, settings, now).allowed);
  });

  it("drawdown from the peak, and the halt that follows it", () => {
    const a = freshAccount();
    a.peakEquity = 12000;
    a.equity = 10800; // exactly 10 %
    a.available = 10800;
    a.dayStartEquity = 10800;
    NEAR(drawdownPct(a.equity, a.peakEquity), 10, 1e-12);
    CHECK(drawdownReached(a, settings));
    CHECK(!find(evaluate(buySignal(), a, settings, now), "drawdown").pass);
    a.equity = 10801;
    CHECK(!drawdownReached(a, settings));
    CHECK(evaluate(buySignal(), a, settings, now).allowed);
    a.halted = true; // stays refused until the user resumes
    CHECK(!evaluate(buySignal(), a, settings, now).allowed);
    NEAR(drawdownPct(13000, 12000), 0, 0); // above the peak: no drawdown
    NEAR(drawdownPct(100, 0), 0, 0);
  });

  it("cooldown: 30 minutes after a loss on the symbol", () => {
    const a = freshAccount();
    a.lastLossOnSymbolMs = now - 29 * 60000;
    const d = evaluate(buySignal(), a, settings, now);
    CHECK(!d.allowed);
    CHECK(find(d, "cooldown").detail === "1 min left");
    a.lastLossOnSymbolMs = now - 30 * 60000;
    CHECK(evaluate(buySignal(), a, settings, now).allowed);
  });

  it("too small to be worth an order", () => {
    const a = freshAccount();
    a.equity = 5;
    a.available = 5;
    a.dayStartEquity = 5;
    a.peakEquity = 5;
    const d = evaluate(buySignal(), a, settings, now);
    CHECK(!d.allowed);
    CHECK(!find(d, "size").pass);
    NEAR(d.quantity, 0, 0);
  });

  it("nothing available", () => {
    const a = freshAccount();
    a.available = 0;
    CHECK(!evaluate(buySignal(), a, settings, now).allowed);
  });

  it("a short", () => {
    const s = makeSignal({ action: Action.Sell, confidence: 80, entry: 100, stop: 104, takeProfit: 92, voters: 3, agreeing: 2 });
    const d = evaluate(s, freshAccount(), settings, now);
    CHECK(d.allowed);
    NEAR(d.quantity, 25, 1e-9);
    NEAR(d.rewardRisk, 2.0, 1e-12);
  });

  it("the first failed check is the reason, and every check is still listed", () => {
    const s = buySignal();
    s.confidence = 10;
    s.takeProfit = 100.5;
    const d = evaluate(s, freshAccount(), settings, now);
    CHECK(d.reason.startsWith("Confidence"));
    CHECK(d.checks.length === 10);
  });
});

// ---- testPaper -----------------------------------------------------------------------

describe("testPaper", () => {
  inGroup("testPaper");
  const settings = makePaperSettings({ startingBalance: 10000, feePct: 0.1, slippagePct: 0 }); // exact arithmetic first; slippage has its own block
  const t0 = 20000 * 86400000 + 3600000; // 01:00 UTC on some day
  const day = PaperAccount.dayNumber(t0);

  it("a long that reaches its target", () => {
    const account = new PaperAccount(settings);
    NEAR(account.equity(), 10000, 0);
    const r = account.open("BTCUSDT", true, 2, 100, 95, 110, t0, 72, "anthropic", "why");
    CHECK(r.ok);
    CHECK(r.position.id === 1);
    NEAR(r.position.entry, 100, 0);
    NEAR(r.position.high, 100, 0);
    NEAR(r.position.low, 100, 0);
    CHECK(account.describe(1, "15m", '{"label":"4"}'));
    CHECK(!account.describe(99, "15m", "{}"));
    CHECK(account.positions()[0].interval === "15m");
    NEAR(account.balance(), 10000 - 0.2, 1e-9); // fee 0.1 % of 200
    NEAR(account.marginInUse(), 200, 1e-9);
    NEAR(account.available(), 9799.8, 1e-9);
    CHECK(account.positionOn("BTCUSDT") !== null);
    CHECK(account.positionOn("ETHUSDT") === null);

    CHECK(account.onPrice("BTCUSDT", 104, 104, 100, t0 + 1000).length === 0);
    NEAR(account.unrealized(), 8, 1e-9);
    NEAR(account.equity(), 10007.8, 1e-9);
    CHECK(account.onPrice("ETHUSDT", 1, 1, 1, t0 + 1500).length === 0); // another market

    const closed = account.onPrice("BTCUSDT", 111, 111, 104, t0 + 2000);
    CHECK(closed.length === 1);
    const t = closed[0];
    CHECK(t.reason === "take_profit");
    CHECK(t.interval === "15m" && t.setup === '{"label":"4"}');
    NEAR(t.exit, 110, 0); // a limit order fills at its price, not at 111
    NEAR(t.fees, 0.2 + 0.22, 1e-9);
    NEAR(t.pnl, 20 - 0.42, 1e-9);
    NEAR(t.pnlPct, ((20 - 0.42) / 200) * 100, 1e-9);
    CHECK(t.lead === "anthropic" && t.reasoning === "why");
    NEAR(t.confidence, 72, 0);
    // The trade's story: the highest and lowest price while it was open
    // (with when), and its timeframe and setup, kept from the position.
    NEAR(t.high, 111, 0);
    CHECK(t.highAt === t0 + 2000);
    NEAR(t.low, 100, 0);
    CHECK(t.lowAt === t0); // never below the fill: the lowest was at the entry
    CHECK(account.positions().length === 0);
    NEAR(account.balance(), 10000 + 20 - 0.42, 1e-9);
    NEAR(account.equity(), account.balance(), 0);
    NEAR(account.realizedOn(day), 19.58, 1e-9);
    NEAR(account.realizedOn(day + 1), 0, 0);
    CHECK(account.lastLossOn("BTCUSDT") === 0);

    const s = account.stats();
    CHECK(s.trades === 1 && s.wins === 1 && s.losses === 0);
    NEAR(s.winRatePct, 100, 0);
    NEAR(s.totalPnl, 19.58, 1e-9);
    NEAR(s.profitFactor, 0, 0); // no loss yet
  });

  it("a long stopped out; the stop wins when one update covers both levels", () => {
    const account = new PaperAccount(settings);
    CHECK(account.open("BTCUSDT", true, 2, 100, 95, 110, t0).ok);
    const closed = account.onPrice("BTCUSDT", 100, 111, 94, t0 + 1000);
    CHECK(closed.length === 1);
    CHECK(closed[0].reason === "stop_loss");
    NEAR(closed[0].exit, 95, 0);
    NEAR(closed[0].pnl, -10 - 0.2 - 0.19, 1e-9);
    CHECK(account.lastLossOn("BTCUSDT") === t0 + 1000);
    CHECK(account.lastLossOn("ETHUSDT") === 0);
    const s = account.stats();
    CHECK(s.losses === 1 && s.wins === 0);
    NEAR(s.grossLoss, 10.39, 1e-9);
    NEAR(s.averageLoss, 10.39, 1e-9);
    NEAR(s.worstTrade, -10.39, 1e-9);
    NEAR(s.maxDrawdownPct, (10.39 / 10000) * 100, 1e-9);
  });

  it("the price gapped through the stop: the fill is the worse price", () => {
    const account = new PaperAccount(settings);
    CHECK(account.open("BTCUSDT", true, 1, 100, 95, 110, t0).ok);
    const closed = account.onPrice("BTCUSDT", 90, 90, 90, t0 + 1000);
    CHECK(closed.length === 1);
    NEAR(closed[0].exit, 90, 0);
  });

  it("a short: target below, stop above", () => {
    const account = new PaperAccount(settings);
    const r = account.open("ETHUSDT", false, 10, 50, 52, 46, t0);
    CHECK(r.ok);
    CHECK(account.onPrice("ETHUSDT", 48, 50, 48, t0 + 1).length === 0);
    NEAR(account.unrealized(), 20, 1e-9);
    const won = account.onPrice("ETHUSDT", 45, 48, 45, t0 + 2);
    CHECK(won.length === 1 && won[0].reason === "take_profit");
    NEAR(won[0].exit, 46, 0);
    NEAR(won[0].pnl, 40 - 0.5 - 0.46, 1e-9);

    CHECK(account.open("ETHUSDT", false, 10, 50, 52, 46, t0 + 3).ok);
    const lost = account.onPrice("ETHUSDT", 53, 53, 50, t0 + 4);
    CHECK(lost.length === 1 && lost[0].reason === "stop_loss");
    NEAR(lost[0].exit, 53, 0); // past the stop: the worse price
    NEAR(lost[0].pnl, -30 - 0.5 - 0.53, 1e-9);
    const s = account.stats();
    CHECK(s.trades === 2 && s.wins === 1 && s.losses === 1);
    NEAR(s.winRatePct, 50, 1e-12);
    NEAR(s.profitFactor, 39.04 / 31.03, 1e-9);
    NEAR(s.bestTrade, 39.04, 1e-9);
    NEAR(s.worstTrade, -31.03, 1e-9);
  });

  it("refusals", () => {
    const account = new PaperAccount(settings);
    CHECK(!account.open("", true, 1, 100, 95, 110, t0).ok);
    CHECK(!account.open("BTCUSDT", true, 0, 100, 95, 110, t0).ok);
    CHECK(!account.open("BTCUSDT", true, -1, 100, 95, 110, t0).ok);
    CHECK(!account.open("BTCUSDT", true, 1, 0, 95, 110, t0).ok);
    CHECK(!account.open("BTCUSDT", true, 1, 100, 105, 110, t0).ok); // stop above a long
    CHECK(!account.open("BTCUSDT", false, 1, 100, 95, 90, t0).ok); // stop below a short
    CHECK(!account.open("BTCUSDT", true, 1, 100, 95, 99, t0).ok); // target below a long
    CHECK(!account.open("BTCUSDT", true, 1, 100, NaN_, 110, t0).ok);
    CHECK(!account.open("BTCUSDT", true, 100, 100, 95, 110, t0).ok); // 10 000 + fee > balance
    CHECK(account.open("BTCUSDT", true, 99, 100, 95, 110, t0).ok);
    CHECK(!account.open("BTCUSDT", true, 0.01, 100, 95, 110, t0).ok); // already in this market
    CHECK(!account.open("ETHUSDT", true, 2, 100, 95, 110, t0).ok); // only ~90 left
    CHECK(account.open("ETHUSDT", true, 0.5, 100, 95, 110, t0).ok);
    CHECK(account.positions().length === 2);
    NEAR(account.balance(), 10000 - 9.9 - 0.05, 1e-9);
  });

  it("manual close, and closing something that is not there", () => {
    const account = new PaperAccount(settings);
    const id = account.open("BTCUSDT", true, 1, 100, 95, 110, t0).position.id;
    CHECK(account.close(id + 7, 101, t0 + 1, "manual") === null);
    CHECK(account.close(id, 0, t0 + 1, "manual") === null);
    const t: Trade | null = account.close(id, 101, t0 + 1, "manual");
    CHECK(t !== null);
    CHECK(t!.reason === "manual");
    NEAR(t!.pnl, 1 - 0.1 - 0.101, 1e-9);
    CHECK(account.close(id, 101, t0 + 2, "manual") === null);
  });

  it("slippage: every market fill is worse, a limit fill is not", () => {
    const slip = { ...settings, slippagePct: 1.0, feePct: 0 };
    const account = new PaperAccount(slip);
    const r = account.open("BTCUSDT", true, 1, 100, 95, 110, t0);
    NEAR(r.position.entry, 101, 1e-9);
    CHECK(!account.open("ETHUSDT", true, 1, 100, 95, 100.5, t0).ok); // target below the 101 fill
    const stopped = account.onPrice("BTCUSDT", 95, 95, 95, t0 + 1);
    NEAR(stopped[0].exit, 95 * 0.99, 1e-9);
    const s = account.open("BTCUSDT", false, 1, 100, 105, 90, t0 + 2);
    NEAR(s.position.entry, 99, 1e-9);
    const won = account.onPrice("BTCUSDT", 89, 89, 89, t0 + 3);
    NEAR(won[0].exit, 90, 0);
    CHECK(account.open("BTCUSDT", false, 1, 100, 105, 90, t0 + 4).ok);
    const t = account.close(account.positions()[0].id, 100, t0 + 5, "manual");
    CHECK(t !== null);
    NEAR(t!.exit, 101, 1e-9); // buying back costs more
  });

  it("peaks, drawdown and the day roll", () => {
    const free = { ...settings, feePct: 0 };
    const account = new PaperAccount(free);
    CHECK(account.open("BTCUSDT", true, 10, 100, 50, 200, t0).ok);
    NEAR(account.dayStartEquity(), 10000, 0);
    account.onPrice("BTCUSDT", 120, 120, 100, t0 + 1); // +200
    NEAR(account.peakEquity(), 10200, 1e-9);
    account.onPrice("BTCUSDT", 90, 120, 90, t0 + 2); // -100
    NEAR(account.peakEquity(), 10200, 1e-9);
    NEAR(account.equity(), 9900, 1e-9);
    NEAR(account.stats().maxDrawdownPct, (300.0 / 10200) * 100, 1e-9);
    account.onPrice("BTCUSDT", 110, 110, 90, t0 + 3); // recovers, the record stays
    NEAR(account.stats().maxDrawdownPct, (300.0 / 10200) * 100, 1e-9);
    account.mark(t0 + 86400000); // next UTC day
    NEAR(account.dayStartEquity(), 10100, 1e-9);
    account.mark(t0 + 86400000 + 5); // same day: unchanged
    account.onPrice("BTCUSDT", 130, 130, 110, t0 + 86400000 + 6);
    NEAR(account.dayStartEquity(), 10100, 1e-9);
  });

  it("state survives a round trip; garbage is refused", () => {
    const account = new PaperAccount(settings);
    CHECK(account.open("BTCUSDT", true, 1, 100, 95, 110, t0).ok);
    CHECK(account.open("ETHUSDT", false, 2, 50, 55, 40, t0).ok);
    account.onPrice("BTCUSDT", 111, 111, 100, t0 + 10);
    const saved = account.state();

    const copy = new PaperAccount();
    CHECK(copy.restore(saved));
    NEAR(copy.balance(), account.balance(), 0);
    NEAR(copy.equity(), account.equity(), 0);
    CHECK(copy.positions().length === 1 && copy.trades().length === 1);
    CHECK(copy.positions()[0].symbol === "ETHUSDT");
    // ids continue after the highest one in use
    CHECK(copy.open("BTCUSDT", true, 1, 100, 95, 110, t0 + 20).position.id === 3);

    let bad = structuredClone(saved);
    bad.balance = -5;
    const untouched = new PaperAccount(settings);
    CHECK(!untouched.restore(bad));
    NEAR(untouched.balance(), 10000, 0);
    bad = structuredClone(saved);
    bad.balance = NaN_;
    CHECK(!untouched.restore(bad));
    bad = structuredClone(saved);
    bad.positions[0].quantity = 0;
    CHECK(!untouched.restore(bad));
    bad = structuredClone(saved);
    bad.positions[0].stop = 0;
    CHECK(!untouched.restore(bad));
    bad = structuredClone(saved);
    bad.nextId = 1; // a file that would reuse ids
    CHECK(untouched.restore(bad));
    CHECK(untouched.open("BTCUSDT", true, 1, 100, 95, 110, t0 + 30).position.id === 3);
  });

  it("reset and costs", () => {
    const account = new PaperAccount(settings);
    CHECK(account.open("BTCUSDT", true, 1, 100, 95, 110, t0).ok);
    const bigger = { ...settings, startingBalance: 50000 };
    account.reset(bigger);
    NEAR(account.balance(), 50000, 0);
    CHECK(account.positions().length === 0 && account.trades().length === 0);
    account.setCosts(0.5, 0);
    CHECK(account.open("BTCUSDT", true, 1, 100, 95, 110, t0).ok);
    NEAR(account.balance(), 50000 - 0.5, 1e-9);
    account.setCosts(-1, NaN_); // ignored
    NEAR(account.settings().feePct, 0.5, 0);
    const broken = makePaperSettings({ startingBalance: -3 });
    account.reset(broken);
    NEAR(account.balance(), 10000, 0); // falls back to the default
  });
});

// ---- testInverseMarkets --------------------------------------------------------------

// A market whose base is the account's currency: USD/CHF on a dollar account.
// The quantity is in dollars; a profit in francs comes back at the price it
// is taken at.
describe("testInverseMarkets", () => {
  inGroup("testInverseMarkets");
  const settings = makePaperSettings({ startingBalance: 10000, feePct: 0.1, slippagePct: 0 });
  const t0 = 20000 * 86400000 + 3600000;

  it("notionalOf and moveValue", () => {
    NEAR(notionalOf(false, 0.8, 1000), 800, 1e-12);
    NEAR(notionalOf(true, 0.8, 1000), 1000, 1e-12);
    NEAR(moveValue(false, 100, 110, 2), 20, 1e-12);
    // 1000 dollars of USD/CHF from 0.80 to 0.88: 80 francs, which are 90.909 dollars at 0.88.
    NEAR(moveValue(true, 0.8, 0.88, 1000), 80.0 / 0.88, 1e-9);
    NEAR(moveValue(true, 0.8, 0.72, 1000), -80.0 / 0.72, 1e-9);
  });

  it("a long that reaches its target", () => {
    const account = new PaperAccount(settings);
    const r = account.open("USDCHF", true, 2000, 0.8, 0.76, 0.88, t0, 70, "a", "b", true);
    CHECK(r.ok);
    CHECK(r.position.inverse);
    NEAR(account.balance(), 10000 - 2.0, 1e-9); // fee 0.1 % of 2000 dollars, not of 1600
    NEAR(account.marginInUse(), 2000, 1e-9);
    CHECK(account.onPrice("USDCHF", 0.84, 0.84, 0.8, t0 + 1000).length === 0);
    NEAR(account.unrealized(), (0.04 * 2000) / 0.84, 1e-9);
    const closed = account.onPrice("USDCHF", 0.89, 0.89, 0.84, t0 + 2000);
    CHECK(closed.length === 1);
    if (closed.length === 1) {
      const t = closed[0];
      CHECK(t.inverse);
      CHECK(t.reason === "take_profit");
      NEAR(t.exit, 0.88, 1e-12);
      const gross = (0.08 * 2000) / 0.88;
      NEAR(t.fees, 2.0 + 2.0, 1e-9); // 0.1 % of 2000 dollars on each side
      NEAR(t.pnl, gross - 4.0, 1e-9);
      NEAR(t.pnlPct, ((gross - 4.0) / 2000) * 100, 1e-9);
      NEAR(account.balance(), 10000 + gross - 4.0, 1e-9);
    }
    CHECK(account.positions().length === 0);
  });

  it("a short that is stopped out", () => {
    const account = new PaperAccount(settings);
    CHECK(account.open("USDCAD", false, 1000, 1.4, 1.44, 1.3, t0, 0, "", "", true).ok);
    const closed = account.onPrice("USDCAD", 1.44, 1.44, 1.4, t0 + 1000);
    CHECK(closed.length === 1);
    if (closed.length === 1) {
      CHECK(closed[0].reason === "stop_loss");
      NEAR(closed[0].exit, 1.44, 1e-12);
      NEAR(closed[0].pnl, -((0.04 * 1000) / 1.44) - 2.0, 1e-9);
    }
  });

  it("what the balance covers is counted in dollars", () => {
    const account = new PaperAccount(settings);
    CHECK(!account.open("USDCHF", true, 10001, 0.8, 0.76, 0.88, t0, 0, "", "", true).ok);
    CHECK(account.open("USDCHF", true, 9000, 0.8, 0.76, 0.88, t0, 0, "", "", true).ok);
  });

  it("the size: one per cent of the account is lost when the stop is hit", () => {
    const signal = makeSignal({
      action: Action.Buy,
      confidence: 80,
      entry: 0.8,
      stop: 0.796, // half a per cent away
      takeProfit: 0.82,
      voters: 3,
      agreeing: 3,
    });
    const view = makeAccountView({ equity: 10000, available: 10000, dayStartEquity: 10000, peakEquity: 10000, inverse: true });
    const risk = makeRiskSettings({ maxOpenPositions: 1 }); // the whole account may go into this one
    const sized = evaluate(signal, view, risk, t0);
    CHECK(sized.allowed);
    // Lost at the stop: 0.004 francs a dollar, in dollars at 0.796.
    NEAR(sized.riskAmount, (sized.quantity * 0.004) / 0.796, 1e-9);
    NEAR(sized.notional, sized.quantity, 1e-9); // dollars are dollars
    CHECK(sized.notional <= 10000 * 0.995 + 1e-9);
    if (!sized.reducedByBalance) NEAR(sized.riskAmount, 100, 1e-6);
    // With a stop five per cent away nothing caps the size: exactly 100 dollars at risk.
    signal.stop = 0.76;
    signal.takeProfit = 0.9;
    const wide = evaluate(signal, view, risk, t0);
    CHECK(wide.allowed);
    CHECK(!wide.reducedByBalance);
    NEAR(wide.riskAmount, 100, 1e-9);
    NEAR(wide.quantity, (100 * 0.76) / 0.04, 1e-6);
    // The same signal on a linear market sizes differently, as before.
    view.inverse = false;
    const linear = evaluate(signal, view, risk, t0);
    NEAR(linear.quantity, 100 / 0.04, 1e-6);
    NEAR(linear.notional, linear.quantity * 0.8, 1e-6);
  });
});

// ---- the count -----------------------------------------------------------------------

describe("test_core.cpp", () => {
  it("ran every one of its 356 checks", () => {
    expect(ran).toEqual(expectedChecks);
    expect(Object.values(ran).reduce((a, b) => a + b, 0)).toBe(356);
  });
});
