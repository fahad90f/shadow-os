// SPDX-License-Identifier: GPL-3.0-or-later
// A lot size of your own for a market (Settings → Markets): its trades open
// with exactly that size, instead of the size the risk per trade gives.
//
// One lot is the market's standard lot (lotUnits() in lib/market: 100,000 of
// a currency pair's first currency, 100 ounces of gold, 5,000 of silver,
// 1,000 barrels of oil, one index on the Nasdaq 100 and the Dow Jones 30).
// The account reserves the position's value divided by its leverage (Risk
// Manager → Paper account); the trade is refused only when that margin is not
// free. Every other rule of the account stays: one position per market, the
// number of open positions, the daily loss limit and the drawdown halt.
//
// With a fixed size, what is lost at the stop depends on how far the stop is:
// the risk per trade does not size these trades, so the check says what is at
// risk, and when that is more than the risk per trade.
// A market priced in another currency (gold in pounds, XAU/GBP): the account
// is in dollars, so its position holds the units times that currency's dollar
// rate when the trade opens (usdRate). Its value, margin and profit then come
// out in dollars, the profit converted at the opening rate; the lots shown
// are the real ones (the position's quantity divided by that rate).
// Plain data in and out, no I/O: the pages use it too.
import { levelsValid, moveValue, notionalOf, type AccountView, type RiskDecision, type Signal } from "./core";
import { lotUnitName, lotUnits } from "./market/types";

export interface LotRules {
  lots: number; // 0: no lot size, the decision is left as it is
  leverage: number;
  feePct: number;
  riskPerTradePct: number;
  usdRate?: number; // a market priced in another currency: its dollar rate (1: priced in dollars)
}

const trim = (n: number, digits = 2) => (+n.toFixed(digits)).toLocaleString("en-US", { maximumFractionDigits: digits });

// "0.10 lot (10 oz)", "1 lot (100,000 EUR)".
export function lotText(symbol: string, lots: number): string {
  const units = lots * lotUnits(symbol);
  return `${lots.toFixed(2)} lot (${trim(units, 4)} ${lotUnitName(symbol)})`;
}

// What a lot size means on a market at a price: the position's quantity on
// the account, its value and the margin it reserves, in the account's
// currency (with usdRate 1 on a market priced in another currency: in that one).
export function lotValue(symbol: string, lots: number, price: number, inverse: boolean, leverage: number, usdRate = 1): { quantity: number; value: number; margin: number } {
  const quantity = lots * lotUnits(symbol) * (usdRate > 0 ? usdRate : 1);
  const value = notionalOf(inverse, price, quantity);
  return { quantity, value, margin: value / Math.max(1, leverage) };
}

// The risk rules' decision with the size replaced by the user's lots.
export function withLots(decision: RiskDecision, signal: Signal, account: AccountView, symbol: string, rules: LotRules): RiskDecision {
  if (!(rules.lots > 0)) return decision;
  const checks = decision.checks.filter((c) => c.key !== "size");
  const out: RiskDecision = { ...decision, checks, reducedByBalance: false, quantity: 0, notional: 0, riskAmount: 0 };
  let pass = false;
  let detail = "Needs a valid signal";
  if (levelsValid(signal.action, signal.entry, signal.stop, signal.takeProfit) && account.equity > 0) {
    const { quantity, value, margin } = lotValue(symbol, rules.lots, signal.entry, account.inverse, rules.leverage, rules.usdRate ?? 1);
    const needed = margin + (value * rules.feePct) / 100;
    const atRisk = Math.abs(moveValue(account.inverse, signal.entry, signal.stop, quantity));
    const riskPct = (atRisk / account.equity) * 100;
    pass = needed <= account.available + 1e-9;
    detail = pass
      ? `${lotText(symbol, rules.lots)}, your lot size: ${atRisk.toFixed(2)} at risk (${riskPct.toFixed(2)} % of equity`
        + `${riskPct > rules.riskPerTradePct + 1e-9 ? `, above the ${trim(rules.riskPerTradePct)} % risk per trade` : ""}), `
        + `margin ${needed.toFixed(2)} at 1:${trim(rules.leverage, 0)}`
      : `${lotText(symbol, rules.lots)} needs ${needed.toFixed(2)} of margin at 1:${trim(rules.leverage, 0)}; ${account.available.toFixed(2)} is free. `
        + "Lower the lot size (Settings → Markets) or raise the leverage (Risk Manager)";
    if (pass) {
      out.quantity = quantity;
      out.notional = value;
      out.riskAmount = atRisk;
    }
  }
  checks.push({ key: "size", label: "Position size", pass, detail });
  const failed = checks.find((c) => !c.pass);
  out.allowed = !failed;
  out.reason = failed ? `${failed.label}: ${failed.detail}` : "";
  if (!out.allowed) {
    out.quantity = 0;
    out.notional = 0;
    out.riskAmount = 0;
  }
  return out;
}
