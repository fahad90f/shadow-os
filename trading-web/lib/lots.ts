// SPDX-License-Identifier: GPL-3.0-or-later
// A trade's size in lots, as the log and the tables say it. Every trade is
// sized by the risk per trade (Risk Manager): its stop loses that share of the
// account, 1 % by default (100 of 10,000); there are no lot sizes of your own.
//
// One lot is the market's standard lot (lotUnits() in lib/market: 100,000 of
// a currency pair's first currency, 100 ounces of gold, 5,000 of silver,
// 1,000 barrels of oil, one index on the Nasdaq 100 and the Dow Jones 30).
//
// A market priced in another currency (gold in pounds, XAU/GBP): the account
// is in dollars, so its position holds the units times that currency's dollar
// rate when the trade opens (kept with the trade as usdRate). Its value,
// margin, risk and profit then come out in dollars, the profit converted at
// the opening rate; the lots shown are the real ones (the position's quantity
// divided by that rate).
// Plain data in and out, no I/O: the pages use it too.
import { lotUnitName, lotUnits } from "./market/types";

const trim = (n: number, digits = 2) => (+n.toFixed(digits)).toLocaleString("en-US", { maximumFractionDigits: digits });

// "0.10 lot (10 oz)", "1.00 lot (100,000 EUR)".
export function lotText(symbol: string, lots: number): string {
  const units = lots * lotUnits(symbol);
  return `${lots.toFixed(2)} lot (${trim(units, 4)} ${lotUnitName(symbol)})`;
}
