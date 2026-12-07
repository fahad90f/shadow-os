// SPDX-License-Identifier: GPL-3.0-or-later
// Prices: the candles the strategy reads and the watchlist's quotes.

export interface Candle {
  openTime: number; // epoch ms
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closed: boolean; // false for the candle still forming
}

export interface Ticker {
  symbol: string;
  price: number;
  high: number;
  low: number;
  changePct: number; // against the previous day's close
}

export type SourceName = "oanda" | "kraken" | "demo";

export interface MarketSource {
  name: SourceName;
  label: string;
  // The markets it offers (symbols like XAUUSD, EURUSD).
  markets(): string[];
  // The newest 'count' candles (the last one may still be forming); with
  // 'beforeMs', the candles that started before that time.
  candles(symbol: string, interval: string, count: number, beforeMs?: number): Promise<Candle[]>;
  ticker(symbol: string): Promise<Ticker>;
  // The most candles one request gives (none: as many as asked for), and
  // whether candles older than those can be asked for with 'beforeMs' (see
  // lib/history.ts: the strategy reads a long history).
  page?: number;
  older?: boolean;
}

export class MarketError extends Error {
  constructor(
    message: string,
    readonly code: "token" | "unlisted" | "network" | "service" = "service",
  ) {
    super(message);
  }
}

export const INTERVALS = ["1m", "5m", "15m", "30m", "1h", "4h", "1d"] as const;
export type Interval = (typeof INTERVALS)[number];

export function intervalMs(interval: string): number {
  switch (interval) {
    case "1m": return 60_000;
    case "5m": return 300_000;
    case "15m": return 900_000;
    case "30m": return 1_800_000;
    case "1h": return 3_600_000;
    case "4h": return 14_400_000;
    case "1d": return 86_400_000;
    default: return 900_000;
  }
}

// The timeframe above, for context (as the desktop application reads it).
export function higherInterval(interval: string): string | null {
  switch (interval) {
    case "1m": return "15m";
    case "5m": return "1h";
    case "15m": return "1h";
    case "30m": return "4h";
    case "1h": return "4h";
    case "4h": return "1d";
    default: return null;
  }
}

// "XAUUSD" -> "XAU/USD"; "PAXGUSD" -> "PAXG/USD".
export function displayName(symbol: string): string {
  for (const quote of ["USD", "EUR", "GBP", "JPY", "CHF", "CAD", "AUD", "NZD"]) {
    if (symbol.length > quote.length && symbol.endsWith(quote))
      return `${symbol.slice(0, symbol.length - quote.length)}/${quote}`;
  }
  return symbol;
}

// A pip: ten points (0.10 on gold, 0.01 on silver and the yen pairs, 0.0001
// on the other currency pairs); one index point on the Nasdaq 100 and the Dow
// Jones 30, one cent on US oil.
export function pipSize(symbol: string): number {
  if (symbol === "NAS100" || symbol === "US30") return 1;
  if (symbol === "USOIL") return 0.01;
  if (symbol.startsWith("XAU") || symbol.startsWith("PAXG")) return 0.1;
  if (symbol.startsWith("XAG") || symbol.endsWith("JPY")) return 0.01;
  return 0.0001;
}

// One standard lot of a market, in the units its quantity is counted in:
// 100,000 of a currency pair's first currency, 100 ounces of gold (and 100 of
// a gold token, one ounce each), 5,000 ounces of silver, 1,000 barrels of US
// oil, and one index (one dollar a point) on the Nasdaq 100 and the Dow Jones 30.
export function lotUnits(symbol: string): number {
  if (symbol === "NAS100" || symbol === "US30") return 1;
  if (symbol === "USOIL") return 1000;
  if (symbol.startsWith("XAU") || symbol.startsWith("PAXG")) return 100;
  if (symbol.startsWith("XAG")) return 5000;
  return 100000;
}

// What those units are: "oz", "barrels", "index", or the pair's first currency.
export function lotUnitName(symbol: string): string {
  if (symbol === "NAS100" || symbol === "US30") return "index";
  if (symbol === "USOIL") return "barrels";
  if (symbol.startsWith("XAUT")) return "XAUT";
  if (symbol.startsWith("PAXG")) return "PAXG";
  if (symbol.startsWith("XAU") || symbol.startsWith("XAG")) return "oz";
  return symbol.slice(0, 3);
}

// A pair quoted against another currency with the dollar first (USD/JPY,
// USD/CHF, USD/CAD): its quantity is counted in dollars.
export function inverseOf(symbol: string): boolean {
  return symbol.length === 6 && symbol.startsWith("USD") && symbol !== "USDUSD";
}

// Candles in time order, one per start time, valid prices only.
export function cleanCandles(rows: Candle[]): Candle[] {
  const out: Candle[] = [];
  for (const c of rows) {
    if (!(c.low > 0) || c.high < c.low || c.open < c.low || c.open > c.high || c.close < c.low || c.close > c.high)
      continue;
    if (out.length && c.openTime <= out[out.length - 1].openTime) continue;
    out.push(c);
  }
  return out;
}
