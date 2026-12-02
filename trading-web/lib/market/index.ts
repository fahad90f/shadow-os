// SPDX-License-Identifier: GPL-3.0-or-later
// Which price service the site reads: OANDA with the server's token, else
// Kraken's public data, or the made-up demo prices.
import { demoSource } from "./demo";
import { krakenSource } from "./kraken";
import { oandaSource } from "./oanda";
import type { MarketSource, SourceName } from "./types";

export * from "./types";

export function oandaToken(): string {
  return (process.env.OANDA_TOKEN ?? "").trim();
}

export function availableSources(): SourceName[] {
  return oandaToken() ? ["oanda", "kraken", "demo"] : ["kraken", "demo"];
}

// The default: OANDA when a token is set, else what MARKET_SOURCE names, else Kraken.
export function defaultSource(): SourceName {
  const wanted = (process.env.MARKET_SOURCE ?? "").trim().toLowerCase();
  if (wanted === "demo" || wanted === "kraken") return wanted;
  if (wanted === "oanda" && oandaToken()) return "oanda";
  return oandaToken() ? "oanda" : "kraken";
}

// For the tests: a scripted price feed in place of the real services.
let testSource: MarketSource | null = null;
export function setTestSource(source: MarketSource | null): void {
  testSource = source;
}

export function sourceFor(name: SourceName): MarketSource {
  if (testSource) return testSource;
  if (name === "oanda" && oandaToken())
    return oandaSource(oandaToken(), process.env.OANDA_ACCOUNT?.trim().toLowerCase() === "live" ? "live" : "practice");
  if (name === "demo") return demoSource();
  return krakenSource();
}
