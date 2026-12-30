// SPDX-License-Identifier: GPL-3.0-or-later
// Which price service the site reads: OANDA with the server's token, else
// Kraken's public data, or the made-up demo prices. The broker's own candles
// (mt5.ts) are only for the chart that shows them: no account can choose them.
import { demoSource } from "./demo";
import { krakenSource } from "./kraken";
import { mt5Source } from "./mt5";
import { oandaSource } from "./oanda";
import type { MarketSource, SourceName } from "./types";

export * from "./types";

export function oandaToken(): string {
  return (process.env.OANDA_TOKEN ?? "").trim();
}

// With an OANDA token (the live site) OANDA is the only real price service;
// Kraken is not offered. Without a token (offline/dev) Kraken's public data is
// the fallback. Demo (made-up prices) is always available.
export function availableSources(): SourceName[] {
  return oandaToken() ? ["oanda", "demo"] : ["kraken", "demo"];
}

// The main source: OANDA whenever a token is set (MARKET_SOURCE=demo forces the
// demo feed); without a token, Kraken, or demo if MARKET_SOURCE asks for it.
export function defaultSource(): SourceName {
  const wanted = (process.env.MARKET_SOURCE ?? "").trim().toLowerCase();
  if (oandaToken()) return wanted === "demo" ? "demo" : "oanda";
  return wanted === "demo" ? "demo" : "kraken";
}

// For the tests: a scripted price feed in place of the real services.
let testSource: MarketSource | null = null;
export function setTestSource(source: MarketSource | null): void {
  testSource = source;
}

export function sourceFor(name: SourceName): MarketSource {
  if (name === "mt5") return mt5Source(); // never another service's prices in its name
  if (testSource) return testSource;
  // With a token the live site uses OANDA for everything real (never Kraken);
  // demo is the one exception. Without a token, Kraken is the fallback.
  if (oandaToken() && name !== "demo")
    return oandaSource(oandaToken(), process.env.OANDA_ACCOUNT?.trim().toLowerCase() === "live" ? "live" : "practice");
  if (name === "demo") return demoSource();
  return krakenSource();
}
