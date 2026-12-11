// SPDX-License-Identifier: GPL-3.0-or-later
//
// The "Risk Engine" skill. Every order passes through evaluate(); no model
// can talk its way past it, because no model takes part in it: these are
// fixed arithmetic rules on the signal and the account.
// A faithful port of applications/trading/core/risk.{h,cpp}: same names,
// same defaults, same texts (numbers printed as printf prints them), same
// arithmetic in the same order. Plain data in and out, no I/O.

import { formatFixed, stdMax, stdMin, toInt } from "./cstd";
import { moveValue, notionalOf, PaperAccount } from "./paper";
import { Action, levelsValid, rewardRisk, type Signal } from "./signal";

export interface RiskSettings {
  riskPerTradePct: number; // 1.0: of equity, lost if the stop is hit (less when the size is capped)
  maxDailyLossPct: number; // 3.0: of the day's starting equity; then no new trades today
  maxDrawdownPct: number; // 10.0: from peak equity; then trading halts until the user resumes
  minRewardRisk: number; // 1.5
  minConfidence: number; // 60.0: consensus score, 0..100
  minAgreeing: number; // 2 (int): analysts that must agree (at most those that answered)
  maxOpenPositions: number; // 3 (int): also: one position uses at most 1/N of the account
  cooldownMinutes: number; // 30 (int): after a losing trade on the same symbol
  maxLeverage: number; // 1.0: position value / available balance
  minNotional: number; // 10.0: smallest order worth placing, in quote currency
  minStopPct: number; // 0.05: a stop closer than this to the entry is noise
  maxStopPct: number; // 10.0: a stop further than this is not a stop
  // The website's own (the C++ has no such member and always caps): false
  // drops the 1/N share, so a trade gets the full risk per trade at its stop
  // and only the free margin at the leverage can make it smaller.
  positionShare?: boolean;
}

/** RiskSettings with the C++ default member values, overridden by `init`. */
export function makeRiskSettings(init: Partial<RiskSettings> = {}): RiskSettings {
  return {
    riskPerTradePct: 1.0,
    maxDailyLossPct: 3.0,
    maxDrawdownPct: 10.0,
    minRewardRisk: 1.5,
    minConfidence: 60.0,
    minAgreeing: 2,
    maxOpenPositions: 3,
    cooldownMinutes: 30,
    maxLeverage: 1.0,
    minNotional: 10.0,
    minStopPct: 0.05,
    maxStopPct: 10.0,
    ...init,
  };
}

/** What the risk rules need to know about the account. */
export interface AccountView {
  equity: number;
  available: number; // balance not tied up in open positions
  dayStartEquity: number;
  peakEquity: number;
  realizedToday: number; // net profit of the trades closed today
  openPositions: number;
  positionOnSymbol: boolean;
  lastLossOnSymbolMs: number; // close time of the last losing trade on this symbol, 0 = none
  halted: boolean; // the drawdown limit was hit and the user has not resumed
  // The market of the signal has the account's currency as its base
  // (USD/CHF on a dollar account): see notionalOf() in paper.ts.
  inverse: boolean;
}

/** An AccountView with the C++ default member values (all zero/false), overridden by `init`. */
export function makeAccountView(init: Partial<AccountView> = {}): AccountView {
  return {
    equity: 0,
    available: 0,
    dayStartEquity: 0,
    peakEquity: 0,
    realizedToday: 0,
    openPositions: 0,
    positionOnSymbol: false,
    lastLossOnSymbolMs: 0,
    halted: false,
    inverse: false,
    ...init,
  };
}

/**
 * The view of the paper account the risk rules read, for one market, as
 * TradingEngine::accountView() builds it (tradingengine.cpp). 'halted' and
 * 'inverse' are the caller's: the halt is the application's state, not the
 * account's, and whether a market is inverse depends on the account currency.
 */
export function accountViewOf(
  account: PaperAccount,
  symbol: string,
  nowMs: number,
  options: { halted?: boolean; inverse?: boolean } = {},
): AccountView {
  return {
    equity: account.equity(),
    available: account.available(),
    dayStartEquity: account.dayStartEquity(),
    peakEquity: account.peakEquity(),
    realizedToday: account.realizedOn(PaperAccount.dayNumber(nowMs)),
    openPositions: account.positionCount(),
    positionOnSymbol: account.positionOn(symbol) !== null,
    lastLossOnSymbolMs: account.lastLossOn(symbol),
    halted: options.halted ?? false,
    inverse: options.inverse ?? false,
  };
}

/**
 * The risk rules for a trade of the SBT strategy, as TradingEngine::sbtRisk()
 * (tradingengine_sbt.cpp) derives them from the user's: no confidence,
 * agreement or reward/risk minimum, no stop-distance limits and no cooldown
 * after a loss; what still applies is what an order needs (a direction, a
 * stop and target on the right sides, a size) and the account's own limits
 * (one position per market, the number of open positions, the daily loss
 * limit and the drawdown halt).
 */
export function sbtRisk(settings: RiskSettings): RiskSettings {
  return {
    ...settings,
    minConfidence: 0,
    minAgreeing: 0,
    minRewardRisk: 0,
    minStopPct: 0,
    maxStopPct: 1e9,
    cooldownMinutes: 0,
  };
}

export interface RiskCheck {
  key: string; // stable id, e.g. "confidence"
  label: string; // shown to the user
  pass: boolean;
  detail: string; // the numbers behind the result
}

export interface RiskDecision {
  allowed: boolean;
  reason: string; // the first failed check, for a one-line explanation
  quantity: number; // base-currency amount to trade
  notional: number; // the order's value in the account's currency
  riskAmount: number; // lost if the stop is hit (before fees)
  rewardRisk: number;
  // The size was cut to what the balance covers or to this position's share
  // of the account (equity / maxOpenPositions), so less is at risk than
  // riskPerTradePct.
  reducedByBalance: boolean;
  checks: RiskCheck[]; // every rule, passed or not, in a fixed order
}

export function makeRiskDecision(init: Partial<RiskDecision> = {}): RiskDecision {
  return {
    allowed: false,
    reason: "",
    quantity: 0,
    notional: 0,
    riskAmount: 0,
    rewardRisk: 0,
    reducedByBalance: false,
    checks: [],
    ...init,
  };
}

/** A number with a fixed count of decimals (printf "%.*f"). */
function num(value: number, decimals: number): string {
  return formatFixed(value, decimals);
}

export function drawdownPct(equity: number, peakEquity: number): number {
  if (!(peakEquity > 0) || !Number.isFinite(equity)) return 0;
  return stdMax(0.0, ((peakEquity - equity) / peakEquity) * 100.0);
}

/** True when the day's loss limit is reached (new trades are refused until the next UTC day). */
export function dailyLossReached(account: AccountView, settings: RiskSettings): boolean {
  if (!(account.dayStartEquity > 0)) return false;
  // Open losses count too: equity already includes them.
  const lossPct = ((account.dayStartEquity - account.equity) / account.dayStartEquity) * 100.0;
  return lossPct >= settings.maxDailyLossPct;
}

/** True when the drawdown limit is reached (the caller halts trading). */
export function drawdownReached(account: AccountView, settings: RiskSettings): boolean {
  return drawdownPct(account.equity, account.peakEquity) >= settings.maxDrawdownPct;
}

export function evaluate(signal: Signal, account: AccountView, settings: RiskSettings, nowMs: number): RiskDecision {
  const decision = makeRiskDecision();
  const check = (key: string, label: string, pass: boolean, detail: string): boolean => {
    decision.checks.push({ key, label, pass, detail });
    if (!pass && decision.reason === "") decision.reason = label + ": " + detail;
    return pass;
  };
  // The ints of the C++ settings.
  const minAgreeing = toInt(settings.minAgreeing);
  const maxOpenPositions = toInt(settings.maxOpenPositions);
  const cooldownMinutes = toInt(settings.cooldownMinutes);

  const directional = signal.action !== Action.Hold;
  check(
    "signal",
    "Signal",
    directional,
    directional ? (signal.action === Action.Buy ? "Buy" : "Sell") : signal.note === "" ? "No trade signal" : signal.note,
  );

  check(
    "confidence",
    "Confidence",
    signal.confidence >= settings.minConfidence,
    num(signal.confidence, 1) + ", needs " + num(settings.minConfidence, 0),
  );

  const required = stdMax(1, stdMin(minAgreeing, signal.voters));
  check(
    "agreement",
    "Analysts agreeing",
    signal.agreeing >= required && signal.voters > 0,
    num(signal.agreeing, 0) + " agree, " + num(required, 0) + " needed",
  );

  const levels = levelsValid(signal.action, signal.entry, signal.stop, signal.takeProfit);
  const stopPct = levels ? (Math.abs(signal.entry - signal.stop) / signal.entry) * 100.0 : 0;
  check(
    "stop",
    "Stop loss",
    levels && stopPct >= settings.minStopPct && stopPct <= settings.maxStopPct,
    !levels
      ? "No valid stop and target for this direction"
      : num(stopPct, 2) +
          " % from entry (allowed " +
          num(settings.minStopPct, 2) +
          " to " +
          num(settings.maxStopPct, 0) +
          " %)",
  );

  decision.rewardRisk = rewardRisk(signal.action, signal.entry, signal.stop, signal.takeProfit);
  check(
    "reward",
    "Reward to risk",
    decision.rewardRisk >= settings.minRewardRisk,
    num(decision.rewardRisk, 2) + ", needs " + num(settings.minRewardRisk, 2),
  );

  check(
    "positions",
    "Open positions",
    !account.positionOnSymbol && account.openPositions < maxOpenPositions,
    account.positionOnSymbol
      ? "Already in a position on this market"
      : num(account.openPositions, 0) + " of " + num(maxOpenPositions, 0),
  );

  const dayLossPct =
    account.dayStartEquity > 0 ? ((account.dayStartEquity - account.equity) / account.dayStartEquity) * 100.0 : 0;
  check(
    "daily_loss",
    "Daily loss limit",
    !dailyLossReached(account, settings),
    num(stdMax(0.0, dayLossPct), 2) + " % lost today, limit " + num(settings.maxDailyLossPct, 1) + " %",
  );

  const drawdown = drawdownPct(account.equity, account.peakEquity);
  check(
    "drawdown",
    "Max drawdown",
    !account.halted && !drawdownReached(account, settings),
    account.halted
      ? "Trading is halted until you resume it"
      : num(drawdown, 2) + " %, limit " + num(settings.maxDrawdownPct, 1) + " %",
  );

  const cooldownMs = cooldownMinutes * 60000;
  const since = account.lastLossOnSymbolMs > 0 ? nowMs - account.lastLossOnSymbolMs : cooldownMs;
  const cooled = account.lastLossOnSymbolMs <= 0 || since >= cooldownMs;
  check(
    "cooldown",
    "Cooldown after a loss",
    cooled,
    cooled ? "Clear" : num(Math.ceil((cooldownMs - since) / 60000.0), 0) + " min left",
  );

  // Size: lose riskPerTradePct of equity if the stop is hit, but never
  // commit more than the balance (times leverage) allows.
  let sized = false;
  let sizeDetail = "Needs a valid signal";
  if (levels && account.equity > 0) {
    const riskBudget = (account.equity * settings.riskPerTradePct) / 100.0;
    // What one unit of the base loses, in the account's currency, when
    // the stop is hit; and what one unit is worth.
    const perUnit = Math.abs(moveValue(account.inverse, signal.entry, signal.stop, 1.0));
    const unitValue = notionalOf(account.inverse, signal.entry, 1.0);
    let quantity = riskBudget / perUnit;
    // Two ceilings. What the balance covers: half a percent is kept
    // back so that the fee and the slippage of the fill still fit. And
    // this position's share of the account: with N positions allowed, one
    // of them never takes more than 1/N, so a tight stop cannot put the
    // whole account into a single trade and the others can still open.
    const share = settings.positionShare === false ? Infinity : (account.equity * settings.maxLeverage) / stdMax(1, maxOpenPositions);
    const maxNotional = stdMin(stdMax(0.0, account.available) * settings.maxLeverage * 0.995, share);
    if (quantity * unitValue > maxNotional) {
      quantity = maxNotional / unitValue;
      decision.reducedByBalance = true;
    }
    decision.quantity = quantity;
    decision.notional = quantity * unitValue;
    decision.riskAmount = quantity * perUnit;
    sized = decision.notional >= settings.minNotional;
    sizeDetail = sized
      ? num(decision.riskAmount, 2) +
        " at risk (" +
        num((decision.riskAmount / account.equity) * 100.0, 2) +
        " % of equity)" +
        (decision.reducedByBalance ? ", size limited by the account" : "")
      : "Order value " + num(decision.notional, 2) + " is below the minimum " + num(settings.minNotional, 2);
  }
  check("size", "Position size", sized, sizeDetail);

  decision.allowed = decision.reason === "";
  if (!decision.allowed) {
    decision.quantity = 0;
    decision.notional = 0;
    decision.riskAmount = 0;
  }
  return decision;
}
