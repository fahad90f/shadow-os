// SPDX-License-Identifier: GPL-3.0-or-later
// Made-up prices for trying the site without any price service: a
// deterministic path (the same candles at the same time on every server
// instance), with trends, pullbacks and breaks so the strategy has
// structures to find. Never real prices: the site says so wherever they show.
import { intervalMs, type Candle, type MarketSource, type Ticker } from "./types";

export const DEMO_MARKETS = ["XAUUSD", "XAUGBP", "XAGUSD", "EURUSD", "GBPUSD", "USDJPY", "NAS100", "US30", "USOIL"];
const BASE: Record<string, number> = {
  XAUUSD: 4050, XAUGBP: 3086, XAGUSD: 51.2, EURUSD: 1.0982, GBPUSD: 1.3124, USDJPY: 157.2, NAS100: 21480, US30: 44210, USOIL: 68.42,
};

// A hash of (symbol, index) in [0, 1).
function unit(seed: string, k: number): number {
  let h = 2166136261 ^ k;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// Smooth random values: hashed points every 'scale' minutes, eased between.
function noise(seed: string, minute: number, scale: number): number {
  const x = minute / scale;
  const i = Math.floor(x);
  const f = x - i;
  const ease = f * f * (3 - 2 * f);
  const a = unit(`${seed}:${scale}`, i) * 2 - 1;
  const b = unit(`${seed}:${scale}`, i + 1) * 2 - 1;
  return a + (b - a) * ease;
}

// The price at minute m: random moves at every scale from a minute to a few
// days (larger at the longer scales, as in a real market), plus slow waves,
// so every timeframe shows legs, pullbacks and breaks of structure.
function level(symbol: string, minute: number): number {
  const base = BASE[symbol] ?? 100;
  let move = 0;
  for (const scale of [1, 3, 9, 27, 81, 243, 729, 2187, 6561]) move += noise(symbol, minute, scale) * 0.00032 * Math.sqrt(scale);
  const waves = 0.01 * Math.sin(minute / 5100) + 0.004 * Math.sin(minute / 1300 + 1.3);
  return base * (1 + waves + move);
}

function candleAt(symbol: string, openTime: number, step: number, now: number): Candle {
  const minutes = step / 60_000;
  const m0 = openTime / 60_000;
  const end = Math.min(openTime + step, now);
  const samples = Math.max(2, Math.min(60, Math.round(minutes)));
  const open = level(symbol, m0);
  let high = open, low = open, close = open;
  for (let i = 1; i <= samples; i++) {
    const t = openTime + ((end - openTime) * i) / samples;
    const p = level(symbol, t / 60_000);
    // A little noise inside the candle makes wicks.
    const wick = (unit(symbol + ":w", Math.floor(t / 60_000)) - 0.5) * 0.0008 * p;
    high = Math.max(high, p, p + wick);
    low = Math.min(low, p, p + wick);
    close = p;
  }
  return { openTime, open, high, low, close, volume: 100 + 400 * unit(symbol + ":v", m0), closed: openTime + step <= now };
}

export function demoSource(): MarketSource {
  return {
    name: "demo",
    label: "Demo prices (made up)",
    markets: () => DEMO_MARKETS,
    page: 5000,
    older: true,
    async candles(symbol, interval, count, beforeMs) {
      const step = intervalMs(interval);
      const now = Date.now();
      const lastOpen = Math.floor(((beforeMs ? Math.min(beforeMs - 1, now) : now)) / step) * step;
      const out: Candle[] = [];
      for (let k = count - 1; k >= 0; k--) out.push(candleAt(symbol, lastOpen - k * step, step, now));
      return out;
    },
    async ticker(symbol): Promise<Ticker> {
      const now = Date.now();
      const day = candleAt(symbol, Math.floor(now / 86_400_000) * 86_400_000, 86_400_000, now);
      const price = level(symbol, now / 60_000);
      return { symbol, price, high: Math.max(day.high, price), low: Math.min(day.low, price),
               changePct: ((price - day.open) / day.open) * 100 };
    },
  };
}
