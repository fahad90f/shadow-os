// SPDX-License-Identifier: GPL-3.0-or-later
// Kraken's public market data: the dollar pairs and the gold tokens (PAXG,
// XAUT), no account or key needed. Used when there is no OANDA token.
import { BUILT_INTERVALS, builtCandles, cleanCandles, intervalMs, MarketError, type Candle, type MarketSource, type Ticker } from "./types";

export const KRAKEN_MARKETS = ["PAXGUSD", "XAUTUSD", "EURUSD", "GBPUSD", "AUDUSD", "USDCAD", "USDCHF", "USDJPY"];

const MINUTES: Record<string, number> = { "1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60, "4h": 240, "1d": 1440 };

// The service's own keys carry a class letter before each currency of its
// oldest pairs: ZEURZUSD -> EURUSD.
export function krakenSymbol(name: string): string {
  let symbol = name.toUpperCase().replace("/", "");
  if (symbol.length === 8 && "XZ".includes(symbol[0]) && "XZ".includes(symbol[4]))
    symbol = symbol.slice(1, 4) + symbol.slice(5, 8);
  return symbol;
}

function krakenError(root: { error?: unknown }): string {
  return Array.isArray(root.error) ? root.error.map(String).join("; ").slice(0, 200) : "";
}

export function parseKrakenOhlc(body: unknown, stepMs: number, nowMs: number): Candle[] {
  const root = (body ?? {}) as { error?: unknown; result?: Record<string, unknown> };
  const result = root.result ?? {};
  // The pair's rows; "last" beside them is a number.
  const rows = Object.values(result).find(Array.isArray) as unknown[][] | undefined;
  if (!rows?.length) {
    const said = krakenError(root);
    if (said.includes("Unknown asset pair")) throw new MarketError("Kraken does not list this market.", "unlisted");
    throw new MarketError(said || "no candles in the answer");
  }
  const series: Candle[] = [];
  for (const row of rows) {
    // [time, open, high, low, close, vwap, volume, count]
    if (!Array.isArray(row) || row.length < 7) continue;
    const [t, o, h, l, c, , v] = row.map(Number);
    if (![t, o, h, l, c, v].every(Number.isFinite)) continue;
    const openTime = Math.trunc(t) * 1000;
    series.push({ openTime, open: o, high: h, low: l, close: c, volume: v, closed: openTime + stepMs <= nowMs });
  }
  return cleanCandles(series);
}

export function krakenSource(): MarketSource {
  const base = "https://api.kraken.com";
  async function get(path: string, query: Record<string, string>): Promise<unknown> {
    let reply: Response;
    try {
      reply = await fetch(`${base}${path}?${new URLSearchParams(query)}`, {
        signal: AbortSignal.timeout(15_000),
        cache: "no-store",
      });
    } catch (e) {
      throw new MarketError(`Kraken could not be reached: ${(e as Error).message}`, "network");
    }
    if (reply.status !== 200) throw new MarketError(`Kraken answered with error ${reply.status}`);
    return reply.json();
  }
  async function read(symbol: string, interval: string, count: number, beforeMs?: number): Promise<Candle[]> {
    const minutes = MINUTES[interval];
    if (!minutes) throw new MarketError(`No ${interval} candles on Kraken.`, "unlisted");
    const step = intervalMs(interval);
    // Kraken keeps the newest 720 candles of each interval.
    let series = parseKrakenOhlc(await get("/0/public/OHLC", { pair: symbol, interval: String(minutes) }), step, Date.now());
    if (beforeMs) series = series.filter((c) => c.openTime < beforeMs);
    return series.slice(-count);
  }
  return {
    name: "kraken",
    label: "Kraken (public)",
    markets: () => KRAKEN_MARKETS,
    page: 720, // all Kraken keeps of an interval (3m: 240, built from its 720 1-minute candles)
    older: false,
    async candles(symbol, interval, count, beforeMs) {
      if (BUILT_INTERVALS[interval])
        return builtCandles(interval, count, beforeMs, (from, n, before) => read(symbol, from, n, before));
      return read(symbol, interval, count, beforeMs);
    },
    async ticker(symbol): Promise<Ticker> {
      const body = (await get("/0/public/Ticker", { pair: symbol })) as { error?: unknown; result?: Record<string, Record<string, unknown>> };
      const first = Object.values(body.result ?? {})[0];
      if (!first) throw new MarketError(krakenError(body) || `no price of ${symbol}`);
      const price = Number((first.c as unknown[])?.[0]);
      const open = Number(first.o);
      return {
        symbol,
        price,
        high: Number((first.h as unknown[])?.[1]) || price,
        low: Number((first.l as unknown[])?.[1]) || price,
        changePct: open > 0 ? ((price - open) / open) * 100 : 0,
      };
    },
  };
}
