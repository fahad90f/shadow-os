// SPDX-License-Identifier: GPL-3.0-or-later
// What this browser has on its chart: the market and the timeframe. Kept in
// the browser's own cookie (st_chart), never in the database, so a tap on one
// laptop or browser profile changes that browser only, not the other devices
// that have the site open. The strategy's timeframe (Settings → Strategy
// timeframe) is each browser's own too (st_strategy). The paper account and
// the strategy's other settings are the site's own and shared.
import { isTimeframe } from "./market/types";

export const CHART_COOKIE = "st_chart";
export const STRATEGY_COOKIE = "st_strategy";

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
  if (isTimeframe(interval)) out.interval = interval;
  return out;
}

export function chartCookieValue(c: ChartChoice): string {
  return `${c.symbol}:${c.interval}`;
}

function cookie(header: string | null | undefined, name: string): string | null {
  for (const part of String(header ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) {
      try {
        return decodeURIComponent(part.slice(at + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

// The browser's choice from a request's Cookie header.
export function chartOfCookies(header: string | null | undefined): Partial<ChartChoice> {
  const value = cookie(header, CHART_COOKIE);
  return value === null ? {} : parseChart(value);
}

// This browser's strategy timeframe: "<device>.<interval>", the interval left
// empty while it follows the site's default. The device is a random name that
// only lets a scheduler run every timeframe the browsers chose; it says
// nothing about the device.
export interface StrategyChoice {
  device?: string;
  strategy?: string;
}

const DEVICE = /^[a-z0-9]{8,32}$/;

export function parseStrategy(value: string | null | undefined): StrategyChoice {
  const [device = "", interval = ""] = String(value ?? "").split(".");
  const out: StrategyChoice = {};
  if (DEVICE.test(device)) out.device = device;
  if (isTimeframe(interval)) out.strategy = interval;
  return out;
}

export function strategyOfCookies(header: string | null | undefined): StrategyChoice {
  return parseStrategy(cookie(header, STRATEGY_COOKIE));
}

// Everything a request says about its browser: its chart and its strategy timeframe.
export type BrowserChoice = Partial<ChartChoice> & StrategyChoice;

export function chartOfRequest(req: Request): BrowserChoice {
  const header = req.headers.get("cookie");
  return { ...chartOfCookies(header), ...strategyOfCookies(header) };
}

// The choice made good: a market of the watchlist (the markets the bot reads)
// and a timeframe it offers; otherwise the site's default market and the
// strategy's timeframe.
// 'offered': the account's timeframes (lib/market/types.ts offeredTimeframes).
export function resolveChart(watchlist: string[], fallback: ChartChoice, wanted: Partial<ChartChoice> = {}, offered?: readonly string[]): ChartChoice {
  const symbol = wanted.symbol && watchlist.includes(wanted.symbol) ? wanted.symbol
    : watchlist.includes(fallback.symbol) ? fallback.symbol : (watchlist[0] ?? fallback.symbol);
  const interval = wanted.interval && isTimeframe(wanted.interval) && (!offered || offered.includes(wanted.interval)) ? wanted.interval : fallback.interval;
  return { symbol, interval };
}

// In the browser: keep the choice for a year, for this site only.
export function saveChartChoice(c: ChartChoice): void {
  if (typeof document === "undefined") return;
  document.cookie = `${CHART_COOKIE}=${encodeURIComponent(chartCookieValue(c))}; path=/; max-age=31536000; SameSite=Lax`;
}

function newDevice(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => (b % 36).toString(36)).join("");
}

// In the browser: this browser's strategy timeframe ("" follows the site's
// default), kept for a year. Its device name is made once and kept.
export function saveStrategyChoice(interval: string): void {
  if (typeof document === "undefined") return;
  const own = strategyOfCookies(document.cookie);
  const device = own.device ?? newDevice();
  const value = isTimeframe(interval) ? interval : "";
  document.cookie = `${STRATEGY_COOKIE}=${device}.${value}; path=/; max-age=31536000; SameSite=Lax`;
}

// In the browser: a device name for a browser that has none yet (its
// timeframe stays the site's default until it chooses one).
export function ensureDevice(): void {
  if (typeof document === "undefined") return;
  const own = strategyOfCookies(document.cookie);
  if (!own.device) saveStrategyChoice(own.strategy ?? "");
}
