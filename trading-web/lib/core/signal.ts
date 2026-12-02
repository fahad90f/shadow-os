// SPDX-License-Identifier: GPL-3.0-or-later
//
// The decision core: what each analyst said (Verdict), what they say together
// (Signal), and the rule-based analyst that needs no model at all.
// A faithful port of applications/trading/core/signal.{h,cpp}: same names,
// same defaults, same texts, same arithmetic (in the same order, so the
// numbers are bit-identical). Plain data in and out, no I/O.

import { formatFixed, stdClamp, stdMax, stdMin, toInt, usable } from "./cstd";

// ---- actions ---------------------------------------------------------------------

/** enum class Action { Hold, Buy, Sell }; the values are actionName()'s texts. */
export const Action = { Hold: "hold", Buy: "buy", Sell: "sell" } as const;
export type Action = (typeof Action)[keyof typeof Action];

/** "hold" | "buy" | "sell" */
export function actionName(action: Action): "hold" | "buy" | "sell" {
  switch (action) {
    case Action.Buy:
      return "buy";
    case Action.Sell:
      return "sell";
    default:
      return "hold";
  }
}

/**
 * Lenient: any letter case, spaces anywhere (every C-locale white-space
 * character is dropped, as the C++ does), and "long"/"short" as used by some
 * models. Anything else is Hold.
 */
export function actionFromName(name: string): Action {
  // std::isspace and std::tolower in the C locale: ASCII only.
  const s = name.replace(/[ \t\n\v\f\r]/g, "").replace(/[A-Z]/g, (c) => c.toLowerCase());
  if (s === "buy" || s === "long") return Action.Buy;
  if (s === "sell" || s === "short") return Action.Sell;
  return Action.Hold;
}

// ---- verdicts --------------------------------------------------------------------

/** One analyst's opinion on one market snapshot. */
export interface Verdict {
  source: string; // "rules", "openai", "anthropic", "gemini", "nvidia"
  ok: boolean; // false: this analyst gave no usable answer
  error: string; // why not, when !ok
  action: Action;
  confidence: number; // 0..100: how strongly its evidence supports the action
  stop: number; // price levels; 0 = not given
  takeProfit: number;
  reasoning: string;
  ms: number; // how long the analyst took
  // The analysis team: the member's seat, and what its team review changed.
  seat: string; // "" for an analyst that has no seat
  reviewed: boolean; // this is its final call, made after reading its teammates' calls
  firstAction: Action; // its call before the review, when reviewed
  firstConfidence: number;
}

/** A Verdict with the C++ default member values, overridden by `init`. */
export function makeVerdict(init: Partial<Verdict> = {}): Verdict {
  return {
    source: "",
    ok: false,
    error: "",
    action: Action.Hold,
    confidence: 0,
    stop: 0,
    takeProfit: 0,
    reasoning: "",
    ms: 0,
    seat: "",
    reviewed: false,
    firstAction: Action.Hold,
    firstConfidence: 0,
    ...init,
  };
}

// ---- levels ----------------------------------------------------------------------

/** A stop on the losing side of the entry and a target on the winning side, all positive and finite. */
export function levelsValid(action: Action, entry: number, stop: number, takeProfit: number): boolean {
  if (!usable(entry) || !usable(stop) || !usable(takeProfit)) return false;
  if (action === Action.Buy) return stop < entry && takeProfit > entry;
  if (action === Action.Sell) return stop > entry && takeProfit < entry;
  return false;
}

/** Reward per unit of risk; 0 when the levels are not valid. */
export function rewardRisk(action: Action, entry: number, stop: number, takeProfit: number): number {
  if (!levelsValid(action, entry, stop, takeProfit)) return 0;
  return Math.abs(takeProfit - entry) / Math.abs(entry - stop);
}

/**
 * Levels from volatility alone: the stop 1.5 ATR from the entry, the target
 * 'ratio' times that distance on the other side. Null when atr <= 0 (the C++
 * returns false and leaves its out-parameters untouched).
 */
export function volatilityLevels(
  action: Action,
  entry: number,
  atr: number,
  ratio: number,
): { stop: number; takeProfit: number } | null {
  if (!usable(entry) || !usable(atr) || !(ratio > 0) || action === Action.Hold) return null;
  const risk = 1.5 * atr;
  const direction = action === Action.Buy ? 1.0 : -1.0;
  const s = entry - direction * risk;
  const t = entry + direction * risk * ratio;
  if (!levelsValid(action, entry, s, t)) return null; // an ATR larger than the price itself: no sane level exists
  return { stop: s, takeProfit: t };
}

// ---- consensus -------------------------------------------------------------------

/** What the analysts say together. */
export interface Signal {
  action: Action;
  // (confidence of the agreeing analysts - confidence of the opposing ones)
  // / number of analysts, 0..100. It measures how strongly and how
  // unanimously the analysts agree. It is NOT a probability of profit.
  confidence: number;
  entry: number; // the market price the decision was made at
  stop: number;
  takeProfit: number;
  rewardRisk: number;
  voters: number; // analysts that answered; agreeing + opposing + holding
  agreeing: number; // on the leaning side (on an exact tie: the buyers)
  opposing: number; // on the other side (on an exact tie: the sellers)
  holding: number;
  leaning: Action; // the side with more weight, even when the action is Hold
  lead: string; // the most confident agreeing analyst
  reasoning: string; // its reasoning
  note: string; // for a Hold: why there is no trade
  verdicts: Verdict[]; // every analyst, the failed ones included
}

/** A Signal with the C++ default member values, overridden by `init`. */
export function makeSignal(init: Partial<Signal> = {}): Signal {
  return {
    action: Action.Hold,
    confidence: 0,
    entry: 0,
    stop: 0,
    takeProfit: 0,
    rewardRisk: 0,
    voters: 0,
    agreeing: 0,
    opposing: 0,
    holding: 0,
    leaning: Action.Hold,
    lead: "",
    reasoning: "",
    note: "",
    verdicts: [],
    ...init,
  };
}

export interface ConsensusInput {
  price: number; // current market price
  atr: number; // for levels when no agreeing analyst gave valid ones
  minRewardRisk: number; // default 1.5
  minAgreeing: number; // default 2; at most the number of analysts that answered (an int in the C++)
}

export function makeConsensusInput(init: Partial<ConsensusInput> = {}): ConsensusInput {
  return { price: 0, atr: 0, minRewardRisk: 1.5, minAgreeing: 2, ...init };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  return n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2.0;
}

/** printf("%.0f") */
function whole(value: number): string {
  return formatFixed(value, 0);
}

/** printf("%+.0f") */
function signedWhole(value: number): string {
  return formatFixed(value, 0, true);
}

export function consensus(verdicts: readonly Verdict[], input: ConsensusInput): Signal {
  const signal = makeSignal();
  signal.verdicts = verdicts.map((v) => ({ ...v })); // the C++ copies them
  signal.entry = input.price;

  let buyScore = 0;
  let sellScore = 0;
  let buyers = 0;
  let sellers = 0;
  for (const v of verdicts) {
    if (!v.ok) continue;
    ++signal.voters;
    const confidence = stdClamp(Number.isFinite(v.confidence) ? v.confidence : 0.0, 0.0, 100.0);
    if (v.action === Action.Buy) {
      buyScore += confidence;
      ++buyers;
    } else if (v.action === Action.Sell) {
      sellScore += confidence;
      ++sellers;
    } else {
      ++signal.holding;
    }
  }
  if (signal.voters === 0) {
    signal.note = "No analyst produced a verdict.";
    return signal;
  }
  if (buyScore === sellScore) {
    // No side to agree with: the counts still say who stood where
    // (buyers as "agreeing", sellers as "opposing"), so they add up.
    signal.agreeing = buyers;
    signal.opposing = sellers;
    signal.note = buyers + sellers === 0 ? "Every analyst says hold." : "The analysts are evenly split.";
    return signal;
  }

  const direction: Action = buyScore > sellScore ? Action.Buy : Action.Sell;
  signal.leaning = direction;
  signal.agreeing = direction === Action.Buy ? buyers : sellers;
  signal.opposing = direction === Action.Buy ? sellers : buyers;
  const net = Math.abs(buyScore - sellScore);
  signal.confidence = stdClamp(net / signal.voters, 0.0, 100.0);

  // The most confident agreeing analyst speaks for the group.
  let lead: Verdict | null = null;
  const stops: number[] = [];
  const targets: number[] = [];
  for (const v of verdicts) {
    if (!v.ok || v.action !== direction) continue;
    if (!lead || v.confidence > lead.confidence) lead = v;
    if (levelsValid(direction, input.price, v.stop, v.takeProfit)) {
      stops.push(v.stop);
      targets.push(v.takeProfit);
    }
  }
  // The winning side has a positive score, so it has at least one analyst.
  signal.lead = lead!.source;
  signal.reasoning = lead!.reasoning;

  const required = stdMax(1, stdMin(toInt(input.minAgreeing), signal.voters));
  if (signal.agreeing < required) {
    signal.note = "Only " + whole(signal.agreeing) + " of " + whole(signal.voters) + " analysts agree.";
    return signal;
  }

  // Levels: the middle of what the agreeing analysts proposed, each of
  // which is valid against the current price, so the medians are too.
  if (stops.length > 0) {
    signal.stop = median(stops);
    signal.takeProfit = median(targets);
  } else {
    const levels = volatilityLevels(direction, input.price, input.atr, stdMax(input.minRewardRisk, 2.0));
    if (!levels) {
      signal.note = "No analyst gave a usable stop and target, and volatility is unknown.";
      return signal;
    }
    signal.stop = levels.stop;
    signal.takeProfit = levels.takeProfit;
  }
  signal.rewardRisk = rewardRisk(direction, input.price, signal.stop, signal.takeProfit);
  signal.action = direction;
  return signal;
}

// ---- the rule-based analyst -------------------------------------------------------

/**
 * The fields of Indicators::Summary (skills/indicators.h) that rulesVerdict()
 * reads. A full summary object (with ema20, rsi14, ...) is assignable to it.
 */
export interface IndicatorSummary {
  valid: boolean; // false with fewer than 60 closed candles
  reason: string; // why not, when !valid
  price: number; // close of the last closed candle
  atr14: number;
  macdHistogram: number;
  trend: string; // "bullish" | "bearish" | "mixed"
  momentum: string; // "overbought" | "oversold" | "neutral"
  macdState: string; // "rising" | "falling" | "flat"
}

/** An IndicatorSummary with the C++ default member values (valid = false), overridden by `init`. */
export function makeIndicatorSummary(init: Partial<IndicatorSummary> = {}): IndicatorSummary {
  return {
    valid: false,
    reason: "",
    price: 0,
    atr14: 0,
    macdHistogram: 0,
    trend: "",
    momentum: "",
    macdState: "",
    ...init,
  };
}

/** enum class Smc::Trend { Ranging, Bullish, Bearish }; the values are Smc::trendName()'s texts. */
export const SmcTrend = { Ranging: "ranging", Bullish: "bullish", Bearish: "bearish" } as const;
export type SmcTrend = (typeof SmcTrend)[keyof typeof SmcTrend];

/** The fields of Smc::StructureEvent that rulesVerdict() reads. */
export interface SmcStructureEvent {
  index: number; // the candle that closed beyond the level
  bullish: boolean;
  changeOfCharacter: boolean; // false: BOS
}

/** The fields of Smc::Sweep that rulesVerdict() reads. */
export interface SmcSweep {
  index: number;
  bullish: boolean; // true: sell-side liquidity (a swing low) taken
}

/**
 * The fields of Smc::Analysis (skills/smc.h) that rulesVerdict() reads. A
 * full analysis object is assignable to it.
 */
export interface SmcAnalysis {
  valid: boolean; // false with fewer than 30 closed candles
  // How many closed candles were read. The newest one has index
  // closedCandles - 1 (see smcAge()).
  closedCandles: number;
  trend: SmcTrend;
  events: SmcStructureEvent[]; // in candle order
  sweeps: SmcSweep[]; // in candle order
  zone: string; // "premium" | "discount" | "equilibrium"
}

/** An SmcAnalysis with the C++ default member values (valid = false), overridden by `init`. */
export function makeSmcAnalysis(init: Partial<SmcAnalysis> = {}): SmcAnalysis {
  return { valid: false, closedCandles: 0, trend: SmcTrend.Ranging, events: [], sweeps: [], zone: "", ...init };
}

/** Smc::age(): closed candles since the one at 'index'; 0 for the newest closed candle. */
export function smcAge(analysis: Pick<SmcAnalysis, "closedCandles">, index: number): number {
  return analysis.closedCandles - 1 - index;
}

/**
 * Smc::recentSweeps(): the sweeps on the newest 'candles' closed candles,
 * split into the bullish (lows taken) and the bearish (highs taken) ones.
 */
export function smcRecentSweeps(
  analysis: Pick<SmcAnalysis, "closedCandles" | "sweeps">,
  candles: number,
): { total: number; bullish: number; bearish: number } {
  let up = 0;
  let down = 0;
  // Sweeps are in candle order, so the fresh ones are at the end.
  for (let i = analysis.sweeps.length - 1; i >= 0 && smcAge(analysis, analysis.sweeps[i].index) < candles; --i) {
    if (analysis.sweeps[i].bullish) ++up;
    else ++down;
  }
  return { total: up + down, bullish: up, bearish: down };
}

// How long structure findings count for the rule-based analyst, in closed
// candles: a change of character within the last 20, a sweep within the last 3.
const kFreshEvent = 20;
const kFreshSweep = 3;

/**
 * The rule-based analyst: a fixed scoring of the indicator and structure
 * readings. It always answers, so the application works without any model
 * key. 'higher' is the same reading on a higher timeframe, or null.
 */
export function rulesVerdict(
  ta: IndicatorSummary,
  higher: IndicatorSummary | null | undefined,
  smc: SmcAnalysis,
  minRewardRisk: number,
): Verdict {
  const verdict = makeVerdict();
  verdict.source = "rules";
  if (!ta.valid) {
    verdict.error = ta.reason === "" ? "Not enough price history." : ta.reason;
    return verdict;
  }
  verdict.ok = true;

  // Each reading adds to or takes from one score; the reasons are kept so
  // the user can see exactly what the rule-based analyst looked at.
  let score = 0;
  const reasons: string[] = [];
  const add = (points: number, why: string) => {
    score += points;
    reasons.push((points > 0 ? "+ " : "- ") + why);
  };

  if (ta.trend === "bullish") add(2, "price above EMA20 above EMA50");
  else if (ta.trend === "bearish") add(-2, "price below EMA20 below EMA50");
  if (higher && higher.valid) {
    if (higher.trend === "bullish") add(1, "higher timeframe trend up");
    else if (higher.trend === "bearish") add(-1, "higher timeframe trend down");
  }
  if (ta.macdState === "rising" && ta.macdHistogram > 0) add(1, "MACD histogram positive and rising");
  else if (ta.macdState === "falling" && ta.macdHistogram < 0) add(-1, "MACD histogram negative and falling");
  if (ta.momentum === "overbought") add(-1, "RSI overbought");
  else if (ta.momentum === "oversold") add(1, "RSI oversold");

  if (smc.valid) {
    if (smc.trend === SmcTrend.Bullish) add(1, "market structure bullish");
    else if (smc.trend === SmcTrend.Bearish) add(-1, "market structure bearish");
    // A change of character counts while it is the latest event and
    // recent; on a real market the last one can be days old.
    if (smc.events.length > 0) {
      const last = smc.events[smc.events.length - 1];
      if (last.changeOfCharacter && smcAge(smc, last.index) < kFreshEvent)
        add(last.bullish ? 1 : -1, last.bullish ? "recent bullish change of character" : "recent bearish change of character");
    }
    if (smc.zone === "discount" && smc.trend === SmcTrend.Bullish) add(1, "price in the discount half of a bullish range");
    else if (smc.zone === "premium" && smc.trend === SmcTrend.Bearish) add(-1, "price in the premium half of a bearish range");
    // Wicks through old levels are common, so a sweep counts only on the
    // newest candles, and not at all when both sides were just taken.
    const { bullish: lowsTaken, bearish: highsTaken } = smcRecentSweeps(smc, kFreshSweep);
    if (lowsTaken > 0 && highsTaken === 0) add(1, "sell-side liquidity just swept");
    else if (highsTaken > 0 && lowsTaken === 0) add(-1, "buy-side liquidity just swept");
  }

  const threshold = 3;
  if (score >= threshold) verdict.action = Action.Buy;
  else if (score <= -threshold) verdict.action = Action.Sell;
  // 3 points is the weakest signal that trades (55); 8 points or more is
  // the strongest (95).
  verdict.confidence = verdict.action === Action.Hold ? 0.0 : stdMin(95.0, 55.0 + (Math.abs(score) - threshold) * 8.0);

  if (verdict.action !== Action.Hold) {
    const levels = volatilityLevels(verdict.action, ta.price, ta.atr14, stdMax(minRewardRisk, 2.0));
    if (levels) {
      verdict.stop = levels.stop;
      verdict.takeProfit = levels.takeProfit;
    } else {
      verdict.action = Action.Hold;
      verdict.confidence = 0;
      reasons.push("volatility unknown, no levels");
    }
  }

  verdict.reasoning = "Rule score " + signedWhole(score) + " (trades at +/-" + whole(threshold) + ").";
  for (const reason of reasons) verdict.reasoning += " " + reason + ";";
  if (verdict.reasoning.endsWith(";")) verdict.reasoning = verdict.reasoning.slice(0, -1) + ".";
  return verdict;
}
