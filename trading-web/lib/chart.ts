// SPDX-License-Identifier: GPL-3.0-or-later
// What this browser has on its chart: the market and the timeframe. Kept in
// the browser's own cookie (st_chart), never in the database, so a tap on one
// laptop or browser profile changes that browser only, not the other devices
// that have the site open. The bot, the paper account and the strategy's
// settings (its timeframe among them) are the site's own and shared.
import { INTERVALS } from "./market/types";

export const CHART_COOKIE = "st_chart";

export interface ChartChoice {
  symbol: string;
  interval: string;
}

const SYMBOL = /^[A-Z0-9]{2,12}$/;

// "NAS100:5m" -> { symbol: "NAS100", interval: "5m" }; anything else is left out.
export function parseChart(value: string | null | undefined): Partial<ChartChoice> {
  const [symbol = "", interval = ""] = String(value ?? "").split(":");
  const out: Partial<ChartChoice> = {};
  if (SYMBOL.test(symbol)) out.symbol = symbol;
  if ((INTERVALS as readonly string[]).includes(interval)) out.interval = interval;
  return out;
}

export function chartCookieValue(c: ChartChoice): string {
  return `${c.symbol}:${c.interval}`;
}

// The browser's choice from a request's Cookie header.
export function chartOfCookies(header: string | null | undefined): Partial<ChartChoice> {
  for (const part of String(header ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === CHART_COOKIE) return parseChart(decodeURIComponent(part.slice(at + 1).trim()));
  }
  return {};
}

export function chartOfRequest(req: Request): Partial<ChartChoice> {
  return chartOfCookies(req.headers.get("cookie"));
}

// The choice made good: a market of the watchlist (the markets the bot reads)
// and a timeframe it offers; otherwise the site's default market and the
// strategy's timeframe.
export function resolveChart(watchlist: string[], fallback: ChartChoice, wanted: Partial<ChartChoice> = {}): ChartChoice {
  const symbol = wanted.symbol && watchlist.includes(wanted.symbol) ? wanted.symbol
    : watchlist.includes(fallback.symbol) ? fallback.symbol : (watchlist[0] ?? fallback.symbol);
  const interval = wanted.interval && (INTERVALS as readonly string[]).includes(wanted.interval) ? wanted.interval : fallback.interval;
  return { symbol, interval };
}

// In the browser: keep the choice for a year, for this site only.
export function saveChartChoice(c: ChartChoice): void {
  if (typeof document === "undefined") return;
  document.cookie = `${CHART_COOKIE}=${encodeURIComponent(chartCookieValue(c))}; path=/; max-age=31536000; SameSite=Lax`;
}
