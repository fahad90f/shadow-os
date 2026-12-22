// SPDX-License-Identifier: GPL-3.0-or-later
// OANDA's v20 REST API: gold (in dollars and in pounds), silver, the dollar
// pairs, the US indices and US oil, with the user's own token (a free practice account is enough). The token lives in the
// server's environment (OANDA_TOKEN) and is sent only to OANDA.
import { BUILT_INTERVALS, builtCandles, cleanCandles, MarketError, type Candle, type MarketSource, type Ticker } from "./types";

export const OANDA_MARKETS = ["XAUUSD", "XAUGBP", "XAGUSD", "EURUSD", "GBPUSD", "AUDUSD", "NZDUSD", "USDJPY", "USDCHF", "USDCAD",
  "NAS100", "US30", "USOIL"];

// The Nasdaq 100, the Dow Jones 30 and West Texas crude: OANDA's CFDs, in dollars.
const CFD_INSTRUMENTS: Record<string, string> = { NAS100: "NAS100_USD", US30: "US30_USD", USOIL: "WTICO_USD" };

const GRANULARITY: Record<string, string> = {
  "1m": "M1", "5m": "M5", "15m": "M15", "30m": "M30", "1h": "H1", "2h": "H2", "4h": "H4", "1d": "D",
};

export function instrument(symbol: string): string {
  if (!OANDA_MARKETS.includes(symbol)) throw new MarketError(`OANDA does not offer ${symbol} here.`, "unlisted");
  return CFD_INSTRUMENTS[symbol] ?? `${symbol.slice(0, 3)}_${symbol.slice(3)}`;
}

interface OandaRow {
  time?: string | number;
  complete?: boolean;
  volume?: number;
  mid?: { o?: string; h?: string; l?: string; c?: string };
}

export function parseOandaCandles(body: unknown): Candle[] {
  const rows = (body as { candles?: OandaRow[] })?.candles;
  if (!Array.isArray(rows)) throw new MarketError((body as { errorMessage?: string })?.errorMessage || "unexpected answer");
  const series: Candle[] = [];
  for (const o of rows) {
    const seconds = Number(o.time);
    const open = Number(o.mid?.o), high = Number(o.mid?.h), low = Number(o.mid?.l), close = Number(o.mid?.c);
    if (![seconds, open, high, low, close].every(Number.isFinite)) continue; // a malformed row is left out
    series.push({ openTime: Math.round(seconds * 1000), open, high, low, close, volume: Number(o.volume) || 0,
                  closed: o.complete === true });
  }
  return cleanCandles(series);
}

export function oandaSource(token: string, account: "practice" | "live"): MarketSource {
  const base = account === "live" ? "https://api-fxtrade.oanda.com" : "https://api-fxpractice.oanda.com";
  async function get(path: string, query: Record<string, string>): Promise<unknown> {
    const url = `${base}${path}?${new URLSearchParams(query)}`;
    let reply: Response;
    try {
      reply = await fetch(url, {
        headers: { Authorization: `Bearer ${token}`, "Accept-Datetime-Format": "UNIX" },
        signal: AbortSignal.timeout(15_000),
        cache: "no-store",
      });
    } catch (e) {
      throw new MarketError(`OANDA could not be reached: ${(e as Error).message}`, "network");
    }
    const body = await reply.json().catch(() => ({}));
    if (reply.status === 401 || reply.status === 403)
      throw new MarketError(`OANDA did not accept the token (error ${reply.status}). Check OANDA_TOKEN and that it belongs to the ${account} account type (OANDA_ACCOUNT).`, "token");
    if (reply.status !== 200) {
      const said = String((body as { errorMessage?: string }).errorMessage || "").slice(0, 160);
      throw new MarketError(`OANDA answered with error ${reply.status}${said ? `: ${said}` : ""}`);
    }
    return body;
  }
  // One request: the newest 'count' candles (at most 5,000), before 'beforeMs'.
  async function read(symbol: string, granularity: string, count: number, beforeMs?: number): Promise<Candle[]> {
    const query: Record<string, string> = { granularity, price: "M", count: String(Math.max(1, Math.min(5000, count))) };
    if (beforeMs && beforeMs > 0) query.to = String(Math.floor(beforeMs / 1000));
    return parseOandaCandles(await get(`/v3/instruments/${instrument(symbol)}/candles`, query));
  }
  // More than one request where more than 5,000 are needed (a built
  // timeframe: 5,000 3-minute candles are 15,000 1-minute ones).
  async function readMany(symbol: string, interval: string, count: number, beforeMs?: number): Promise<Candle[]> {
    const granularity = GRANULARITY[interval];
    if (!granularity) throw new MarketError(`No ${interval} candles on OANDA.`, "unlisted");
    let all: Candle[] = [];
    let before = beforeMs && beforeMs > 0 ? beforeMs : 0;
    while (all.length < count) {
      const ask = Math.min(5000, count - all.length);
      const page = await read(symbol, granularity, ask, before);
      const older = before ? page.filter((c) => c.openTime < before) : page;
      all = [...older, ...all];
      if (page.length < ask || !older.length) break; // no older candles
      before = older[0].openTime;
    }
    return all;
  }
  return {
    name: "oanda",
    label: `OANDA (${account})`,
    markets: () => OANDA_MARKETS,
    page: 5000,
    older: true,
    async candles(symbol, interval, count, beforeMs) {
      if (BUILT_INTERVALS[interval])
        return builtCandles(interval, count, beforeMs, (from, n, before) => readMany(symbol, from, n, before));
      const granularity = GRANULARITY[interval];
      if (!granularity) throw new MarketError(`No ${interval} candles on OANDA.`, "unlisted");
      return read(symbol, granularity, count, beforeMs);
    },
    async ticker(symbol): Promise<Ticker> {
      const days = parseOandaCandles(await get(`/v3/instruments/${instrument(symbol)}/candles`,
                                               { granularity: "D", price: "M", count: "2" }));
      if (!days.length) throw new MarketError(`OANDA has no price of ${symbol} yet.`);
      const today = days[days.length - 1];
      // Against yesterday's close (the forex day starts at 17:00 New York).
      const before = days.length > 1 ? days[days.length - 2].close : today.open;
      return { symbol, price: today.close, high: today.high, low: today.low,
               changePct: before > 0 ? ((today.close - before) / before) * 100 : 0 };
    },
  };
}
