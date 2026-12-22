// SPDX-License-Identifier: GPL-3.0-or-later
// The market snapshot the AI team reads (port of TradingEngine::snapshot):
// the last 40 closed candles, the indicator summary, the SMC structure, the
// higher timeframe and an open position, with the desktop's keys and its
// rounding to eight significant digits. prepareReview() adds what startReview
// does around it: the history check and the question with the setup.

import type { Candle } from "@/lib/market/types";
import { summarize, type Summary } from "./indicators";
import { numberOrNull, rounded } from "./json";
import { reviewQuestion } from "./prompts";
import { analyze, recentSweeps, type Analysis } from "./smc";

const SNAPSHOT_CANDLES = 40;
const RECENT_CANDLES = 20; // how far back a liquidity sweep is still worth mentioning

// The timeframe above, for context; "" for a day (nothing above it is read).
export function higherInterval(interval: string): string {
  switch (interval) {
    case "1m": return "15m";
    case "3m": return "15m";
    case "5m": return "1h";
    case "15m": return "1h";
    case "30m": return "4h";
    case "1h": return "4h";
    case "2h": return "1d";
    case "4h": return "1d";
    default: return "";
  }
}

export interface OpenPosition {
  isLong: boolean;
  entry: number;
  stop: number;
  takeProfit: number;
}

export interface SnapshotInput {
  candles: readonly Candle[]; // the chart's market, oldest first; the last one may be forming
  higherCandles?: readonly Candle[] | null; // the candles of higherInterval(interval), or null
  symbol: string; // as the desktop sends it: the market's symbol ("XAUUSD"), not its display name
  interval: string; // "15m"
  minRewardRisk?: number; // the risk setting; 1.5 by default
  openPosition?: OpenPosition | null; // the paper account's position on this market
}

type Num = number | null; // null where the reading has no number yet (NaN)

export interface SnapshotIndicators {
  price: number;
  ema20: Num;
  ema50: Num;
  ema200: Num;
  trend: string;
  rsi14: Num;
  momentum: string;
  macd: Num;
  macd_signal: Num;
  macd_histogram: Num;
  macd_state: string;
  bollinger_upper: Num;
  bollinger_middle: Num;
  bollinger_lower: Num;
  bollinger_position: Num;
  bollinger_width_pct: Num;
  atr14: Num;
  atr_pct: Num;
  volume_ratio: Num;
  volume_state: string;
  change_24_candles_pct: Num;
}

export interface SnapshotZone {
  direction: "bullish" | "bearish";
  top: number;
  bottom: number;
  candles_ago: number;
}

export interface SnapshotStructure {
  available: boolean;
  trend?: string;
  zone?: string;
  range_high?: number;
  range_low?: number;
  equilibrium?: number;
  events?: { type: "change_of_character" | "break_of_structure"; direction: "bullish" | "bearish"; level: number; candles_ago: number }[];
  unmitigated_order_blocks?: SnapshotZone[];
  unfilled_fair_value_gaps?: SnapshotZone[];
  liquidity_sweeps?: { direction: "bullish" | "bearish"; level: number; candles_ago: number }[];
}

export interface Snapshot {
  symbol: string;
  interval: string;
  price: number;
  candles: { columns: string[]; rows: (string | number)[][] };
  indicators: SnapshotIndicators;
  structure: SnapshotStructure;
  min_reward_risk: number;
  higher_timeframe?: { interval: string; trend: string; rsi14: Num; ema20: Num; ema50: Num; macd_state: string };
  open_position?: { side: "long" | "short"; entry: number; stop_loss: number; take_profit: number };
}

// The desktop drops only a forming last candle here.
function closedCount(candles: readonly Candle[]): number {
  return candles.length - (candles.length > 0 && !candles[candles.length - 1].closed ? 1 : 0);
}

// Qt::ISODate in UTC: "2026-11-30T12:15:00Z", seconds, no milliseconds.
export function isoTime(ms: number): string {
  if (!Number.isFinite(ms)) return "";
  return new Date(ms).toISOString().slice(0, 19) + "Z";
}

function direction(bullish: boolean): "bullish" | "bearish" {
  return bullish ? "bullish" : "bearish";
}

// The snapshot from readings already made ('higher' null when there is no
// higher timeframe to show).
export function snapshotOf(input: SnapshotInput, ta: Summary, higher: Summary | null, smc: Analysis): Snapshot {
  const candles = input.candles;
  const closed = closedCount(candles);
  const rows: (string | number)[][] = [];
  for (let i = Math.max(0, closed - SNAPSHOT_CANDLES); i < closed; ++i) {
    const c = candles[i];
    rows.push([isoTime(c.openTime), rounded(c.open), rounded(c.high), rounded(c.low), rounded(c.close), rounded(c.volume)]);
  }
  const ago = (index: number) => closed - 1 - index;

  const indicators: SnapshotIndicators = {
    price: rounded(ta.price),
    ema20: numberOrNull(ta.ema20),
    ema50: numberOrNull(ta.ema50),
    ema200: numberOrNull(ta.ema200),
    trend: ta.trend,
    rsi14: numberOrNull(ta.rsi14),
    momentum: ta.momentum,
    macd: numberOrNull(ta.macd),
    macd_signal: numberOrNull(ta.macdSignal),
    macd_histogram: numberOrNull(ta.macdHistogram),
    macd_state: ta.macdState,
    bollinger_upper: numberOrNull(ta.bandUpper),
    bollinger_middle: numberOrNull(ta.bandMiddle),
    bollinger_lower: numberOrNull(ta.bandLower),
    bollinger_position: numberOrNull(ta.bandPosition),
    bollinger_width_pct: numberOrNull(ta.bandWidthPct),
    atr14: numberOrNull(ta.atr14),
    atr_pct: numberOrNull(ta.atrPct),
    volume_ratio: numberOrNull(ta.volumeRatio),
    volume_state: ta.volumeState,
    change_24_candles_pct: numberOrNull(ta.change24Pct),
  };

  const structure: SnapshotStructure = { available: smc.valid };
  if (smc.valid) {
    structure.trend = smc.trend;
    structure.zone = smc.zone;
    structure.range_high = rounded(smc.rangeHigh);
    structure.range_low = rounded(smc.rangeLow);
    structure.equilibrium = rounded(smc.equilibrium);
    // The last four events, oldest first.
    structure.events = smc.events.slice(Math.max(0, smc.events.length - 4)).map((e) => ({
      type: e.changeOfCharacter ? "change_of_character" : "break_of_structure",
      direction: direction(e.bullish),
      level: rounded(e.level),
      candles_ago: ago(e.index),
    }));
    // Up to four untouched order blocks and gaps, newest first.
    const blocks: SnapshotZone[] = [];
    for (let i = smc.orderBlocks.length - 1; i >= 0 && blocks.length < 4; --i) {
      const b = smc.orderBlocks[i];
      if (b.mitigated) continue;
      blocks.push({ direction: direction(b.bullish), top: rounded(b.top), bottom: rounded(b.bottom), candles_ago: ago(b.index) });
    }
    const gaps: SnapshotZone[] = [];
    for (let i = smc.gaps.length - 1; i >= 0 && gaps.length < 4; --i) {
      const g = smc.gaps[i];
      if (g.filled) continue;
      gaps.push({ direction: direction(g.bullish), top: rounded(g.top), bottom: rounded(g.bottom), candles_ago: ago(g.index) });
    }
    // Only fresh sweeps, newest last: on a real market old levels are wicked
    // through all the time.
    const fresh = Math.min(recentSweeps(smc, RECENT_CANDLES).total, 3);
    structure.unmitigated_order_blocks = blocks;
    structure.unfilled_fair_value_gaps = gaps;
    structure.liquidity_sweeps = smc.sweeps.slice(smc.sweeps.length - fresh).map((s) => ({
      direction: direction(s.bullish),
      level: rounded(s.level),
      candles_ago: ago(s.index),
    }));
  }

  const root: Snapshot = {
    symbol: input.symbol,
    interval: input.interval,
    price: rounded(candles.length === 0 ? 0 : candles[candles.length - 1].close),
    candles: { columns: ["time_utc", "open", "high", "low", "close", "volume"], rows },
    indicators,
    structure,
    min_reward_risk: input.minRewardRisk ?? 1.5,
  };
  if (higher && higher.valid) {
    root.higher_timeframe = {
      interval: higherInterval(input.interval),
      trend: higher.trend,
      rsi14: numberOrNull(higher.rsi14),
      ema20: numberOrNull(higher.ema20),
      ema50: numberOrNull(higher.ema50),
      macd_state: higher.macdState,
    };
  }
  const p = input.openPosition;
  if (p) {
    root.open_position = {
      side: p.isLong ? "long" : "short",
      entry: rounded(p.entry),
      stop_loss: rounded(p.stop),
      take_profit: rounded(p.takeProfit),
    };
  }
  return root;
}

// The higher timeframe's reading, when there is one to read: the desktop
// fetches it for every interval below a day.
function higherReading(input: SnapshotInput): Summary | null {
  if (!input.higherCandles || higherInterval(input.interval) === "") return null;
  return summarize(input.higherCandles);
}

// The snapshot, reading the candles itself.
export function snapshot(input: SnapshotInput): Snapshot {
  return snapshotOf(input, summarize(input.candles), higherReading(input), analyze(input.candles));
}

export interface ReviewInput extends SnapshotInput {
  // The setup as the desktop sends it (TradingEngine::setupJson): built by
  // the caller; written with sorted keys like every object here.
  setup: Record<string, unknown>;
  label?: string; // the SBT model's label ("1", "7A"); default: setup.label
  symbolName?: string; // for the message when the history is too short; default: symbol
}

export type PreparedReview =
  | { ok: true; user: string; snapshot: Snapshot; ta: Summary; higher: Summary | null; smc: Analysis }
  | { ok: false; error: string };

// What startReview does before asking anybody: no review without 60 closed
// candles; else the snapshot and the question every model is asked first.
export function prepareReview(input: ReviewInput): PreparedReview {
  const ta = summarize(input.candles);
  if (!ta.valid) return { ok: false, error: `Not enough price history to analyze ${input.symbolName ?? input.symbol} yet.` };
  const smc = analyze(input.candles);
  const higher = higherReading(input);
  const snap = snapshotOf(input, ta, higher, smc);
  return { ok: true, user: reviewQuestion(snap, input.setup, input.label), snapshot: snap, ta, higher, smc };
}
