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

export type SourceName = "capital" | "oanda" | "kraken" | "demo";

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
  // How long after a candle's end its prices can still change there: until
  // then the candle is given as the forming one (none: closed at its end). The
  // scheduler waits for it (lib/bot.ts).
  settle?(interval: string): number;
  // candles() for a page's chart: also the candle that has begun meanwhile.
  chart?(symbol: string, interval: string, count: number, beforeMs?: number): Promise<Candle[]>;
}

export class MarketError extends Error {
  constructor(
    message: string,
    readonly code: "token" | "unlisted" | "network" | "service" = "service",
  ) {
    super(message);
  }
}

export const INTERVALS = ["1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "1d"] as const;
export type Interval = (typeof INTERVALS)[number];
// The timeframes the site offers, for the chart and the strategy. (The others
// above stay for what the site reads itself: one-minute candles to follow
// open trades, a higher timeframe for the AI review.)
export const TIMEFRAMES = ["1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "1d"] as const;
export const isTimeframe = (interval: unknown): boolean => (TIMEFRAMES as readonly string[]).includes(String(interval));
// An account that has not chosen its own bot timeframes (Settings → Bot
// timeframes) offers these, and its bot trades the ones its browsers chose.
export const DEFAULT_TIMEFRAMES = ["5m", "15m"] as const;

// The timeframes an account offers: the ones its bot trades when it has
// chosen them, else the default two. In the site's order.
export function offeredTimeframes(s: { timeframes?: readonly string[] } | null | undefined): string[] {
  const own = (s?.timeframes ?? []).filter((i) => isTimeframe(i));
  const list: readonly string[] = own.length ? own : DEFAULT_TIMEFRAMES;
  return (TIMEFRAMES as readonly string[]).filter((i) => list.includes(i));
}

export function intervalMs(interval: string): number {
  switch (interval) {
    case "1m": return 60_000;
    case "3m": return 180_000;
    case "5m": return 300_000;
    case "15m": return 900_000;
    case "30m": return 1_800_000;
    case "1h": return 3_600_000;
    case "2h": return 7_200_000;
    case "4h": return 14_400_000;
    case "1d": return 86_400_000;
    default: return 900_000;
  }
}

// The timeframe above, for context (as the desktop application reads it).
export function higherInterval(interval: string): string | null {
  switch (interval) {
    case "1m": return "15m";
    case "3m": return "15m";
    case "5m": return "1h";
    case "15m": return "1h";
    case "30m": return "4h";
    case "1h": return "4h";
    case "2h": return "1d";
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

const CURRENCIES = ["USD", "EUR", "GBP", "JPY", "CHF", "CAD", "AUD", "NZD"];

// The currency a market is priced in: the dollar for the indices and oil,
// else its last three letters (XAU/GBP: the pound).
export function quoteCurrency(symbol: string): string {
  if (symbol === "NAS100" || symbol === "US30" || symbol === "USOIL") return "USD";
  const q = symbol.slice(-3);
  return CURRENCIES.includes(q) ? q : "USD";
}

// A market priced in another currency than the account's dollars, and not a
// dollar-first pair (gold in pounds, XAU/GBP): its profit is in that
// currency, turned into dollars with this pair's price (GBP/USD; for the yen,
// the franc and the Canadian dollar, one over USD/JPY ...). null: priced in
// dollars, or counted in them (USD/JPY).
export function dollarPair(symbol: string): { pair: string; invert: boolean } | null {
  if (inverseOf(symbol)) return null;
  const q = quoteCurrency(symbol);
  if (q === "USD") return null;
  return ["EUR", "GBP", "AUD", "NZD"].includes(q) ? { pair: `${q}USD`, invert: false } : { pair: `USD${q}`, invert: true };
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

// Timeframes a price service does not give, built from a smaller one it
// does: neither OANDA nor Kraken has 3-minute candles, so three 1-minute
// candles make one, starting on the hour and every 3 minutes after it, as
// TradingView draws them.
export const BUILT_INTERVALS: Record<string, { from: string; factor: number }> = { "3m": { from: "1m", factor: 3 } };

// The candles of 'stepMs' that 'parts' (smaller candles, oldest first) make:
// the first part's open, the highest high, the lowest low, the last close,
// the volumes added up. One is closed when all its parts are and its time is
// over. Minutes with no part (the market was shut) are simply not in it.
export function combineCandles(parts: readonly Candle[], stepMs: number, nowMs: number): Candle[] {
  const out: Candle[] = [];
  let partsClosed = true;
  for (const c of parts) {
    const openTime = Math.floor(c.openTime / stepMs) * stepMs;
    const last = out[out.length - 1];
    if (last && last.openTime === openTime) {
      last.high = Math.max(last.high, c.high);
      last.low = Math.min(last.low, c.low);
      last.close = c.close;
      last.volume += c.volume;
      partsClosed = partsClosed && c.closed;
      last.closed = partsClosed && openTime + stepMs <= nowMs;
    } else {
      partsClosed = c.closed;
      out.push({ openTime, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume,
                 closed: partsClosed && openTime + stepMs <= nowMs });
    }
  }
  return out;
}

// 'count' candles of a built timeframe (see BUILT_INTERVALS), the newest
// last; with 'beforeMs', those that started before it. 'read' gives the
// newest n candles of the smaller timeframe that start before a time (or the
// newest n when there is none).
export async function builtCandles(
  interval: string, count: number, beforeMs: number | undefined,
  read: (from: string, n: number, beforeMs?: number) => Promise<Candle[]>, nowMs = Date.now(),
  built: { from: string; factor: number } | undefined = BUILT_INTERVALS[interval],
): Promise<Candle[]> {
  if (!built) throw new MarketError(`No ${interval} candles.`, "unlisted");
  const step = intervalMs(interval);
  // Whole candles: up to the end of the one 'beforeMs' falls in.
  const limit = beforeMs && beforeMs > 0 ? Math.ceil(beforeMs / step) * step : 0;
  let parts = await read(built.from, Math.max(1, count) * built.factor + built.factor - 1, limit || undefined);
  if (limit) parts = parts.filter((c) => c.openTime < limit);
  let candles = combineCandles(parts, step, nowMs);
  // The oldest one can lack its first minutes (they are older than what was
  // read): its open is not known, so it is left out.
  if (candles.length > 1 && parts[0].openTime !== candles[0].openTime) candles = candles.slice(1);
  return candles.slice(-Math.max(1, count));
}
