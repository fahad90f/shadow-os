// SPDX-License-Identifier: GPL-3.0-or-later
// Which price service the site reads: Capital.com when the admin has connected
// it and switched it on (lib/capital.ts), for every account at once; else OANDA
// with the server's token, else Kraken's public data; or the made-up demo prices.
import { capitalOn, capitalSource } from "./capital";
import { demoSource } from "./demo";
import { krakenSource } from "./kraken";
import { oandaSource } from "./oanda";
import type { MarketSource, SourceName } from "./types";

export * from "./types";

export function oandaToken(): string {
  return (process.env.OANDA_TOKEN ?? "").trim();
}

// The one real price service, and demo (made-up prices), which is always
// available. Kraken's public data is the fallback without any key (offline/dev).
export function availableSources(): SourceName[] {
  return [realSource(), "demo"];
}
const realSource = (): SourceName => (capitalOn() ? "capital" : oandaToken() ? "oanda" : "kraken");

// The main source: the real one, unless MARKET_SOURCE=demo forces the demo feed.
export function defaultSource(): SourceName {
  return (process.env.MARKET_SOURCE ?? "").trim().toLowerCase() === "demo" ? "demo" : realSource();
}

// For the tests: a scripted price feed in place of the real services.
let testSource: MarketSource | null = null;
export function setTestSource(source: MarketSource | null): void {
  testSource = source;
}

export function sourceFor(name: SourceName): MarketSource {
  if (testSource) return testSource;
  if (name === "demo") return demoSource();
  if (capitalOn()) return capitalSource();
  return otherSource();
}

// The real source without Capital.com: what the site reads while that is off.
export function otherSource(): MarketSource {
  // With a token the live site uses OANDA for everything real (never Kraken).
  if (oandaToken()) return oandaSource(oandaToken(), process.env.OANDA_ACCOUNT?.trim().toLowerCase() === "live" ? "live" : "practice");
  return krakenSource();
}
