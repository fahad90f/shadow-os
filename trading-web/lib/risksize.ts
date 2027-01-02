// SPDX-License-Identifier: GPL-3.0-or-later
// What one trade of the website's account loses at its stop: a share of the
// account (risk_per_trade_pct), or a fixed amount (risk_per_trade_usd; 0: the
// share). A fixed amount is never more than the largest share that can be set,
// so that it does not grow into the whole of an account that has lost money.
// (Also for the browser.)
import type { RiskValues } from "./settings";

export const MOST_RISK_PCT = 5;

type Risk = Pick<RiskValues, "risk_per_trade_pct" | "risk_per_trade_usd">;

// Percent of an account worth 'equity' that a new trade loses at its stop.
export const riskPctOf = (r: Risk, equity: number): number =>
  r.risk_per_trade_usd > 0 && equity > 0 ? Math.min(MOST_RISK_PCT, (r.risk_per_trade_usd / equity) * 100) : r.risk_per_trade_pct;

// The setting in words, for the log.
export const riskWords = (r: Risk): string => (r.risk_per_trade_usd > 0 ? `a fixed ${r.risk_per_trade_usd} USD a trade` : `${r.risk_per_trade_pct} % of the account`);
