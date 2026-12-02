// SPDX-License-Identifier: GPL-3.0-or-later
// The "TA Indicators" skill (port of applications/trading/skills/indicators):
// classic technical indicators computed from a candle series. Every function
// returns a series as long as its input; a position that cannot be computed
// yet (not enough history) holds NaN. Nothing here predicts anything: these
// are measurements of past prices.

import type { Candle } from "@/lib/market/types";

export type { Candle };

// summarize() reads the histogram one candle back and the close 24 candles
// back, and the limit of 60 closed candles covers both, as well as every
// default period except the 200 of the long average.
const MINIMUM_CANDLES = 60;
const CHANGE_LOOKBACK = 24;

function allNaN(size: number): number[] {
  return new Array<number>(size).fill(NaN);
}

// The candles to read: everything but a forming tail. Only the end of a series
// can still be forming, so dropping from the back keeps positions.
function closedCount(candles: readonly Candle[]): number {
  let count = candles.length;
  while (count > 0 && !candles[count - 1].closed) --count;
  return count;
}

// The exponential average of values[first..]. 'first' exists for the MACD
// signal line, which smooths a series that starts with NaN.
function emaFrom(values: readonly number[], period: number, first: number): number[] {
  const out = allNaN(values.length);
  if (period <= 0) return out;
  const window = period;
  if (values.length < first || values.length - first < window) return out;

  let value = 0;
  for (let i = first; i < first + window; ++i) value += values[i];
  value /= period;
  out[first + window - 1] = value;

  const smoothing = 2.0 / (period + 1.0);
  for (let i = first + window; i < values.length; ++i) {
    // A step towards the new value rather than a weighted sum of the two:
    // when the input equals the average the step is exactly zero, so a flat
    // market reads as flat and not as rounding noise.
    value += smoothing * (values[i] - value);
    out[i] = value;
  }
  return out;
}

function rsiValue(averageGain: number, averageLoss: number): number {
  // Without losses the ratio gain / loss has no value: no losses gives 100,
  // nothing at all 50.
  if (averageLoss === 0) return averageGain === 0 ? 50.0 : 100.0;
  return 100.0 - 100.0 / (1.0 + averageGain / averageLoss);
}

// A division whose divisor can be zero on flat or empty data (a band with no
// width, a market with no volume): 'otherwise' keeps inf and NaN out of the
// summary.
function divided(numerator: number, denominator: number, otherwise: number): number {
  return denominator === 0 ? otherwise : numerator / denominator;
}

// Simple moving average over 'period' values.
export function sma(values: readonly number[], period: number): number[] {
  const out = allNaN(values.length);
  if (period <= 0) return out;
  const window = period;
  for (let i = window - 1; i < values.length; ++i) {
    // Every window is summed afresh: a running sum drifts over a long series
    // and one NaN would spoil all that follows.
    let sum = 0;
    for (let j = i + 1 - window; j <= i; ++j) sum += values[j];
    out[i] = sum / period;
  }
  return out;
}

// Exponential moving average, smoothing 2 / (period + 1), seeded with the
// simple average of the first 'period' values (index period-1 is the first
// number).
export function ema(values: readonly number[], period: number): number[] {
  return emaFrom(values, period, 0);
}

// Wilder's relative strength index, 0..100. The first value is at index
// 'period' (it needs 'period' price changes); the averages are seeded with the
// simple mean of the first 'period' gains and losses and then smoothed with
// Wilder's method. A window with no losses gives 100, one with no gains 0, a
// completely flat one 50.
export function rsi(closes: readonly number[], period = 14): number[] {
  const out = allNaN(closes.length);
  if (period <= 0) return out;
  const window = period;
  if (closes.length <= window) return out;

  let averageGain = 0;
  let averageLoss = 0;
  for (let i = 1; i <= window; ++i) {
    const change = closes[i] - closes[i - 1];
    averageGain += Math.max(change, 0.0);
    averageLoss += Math.max(-change, 0.0);
  }
  averageGain /= period;
  averageLoss /= period;
  out[window] = rsiValue(averageGain, averageLoss);

  for (let i = window + 1; i < closes.length; ++i) {
    const change = closes[i] - closes[i - 1];
    averageGain = (averageGain * (period - 1) + Math.max(change, 0.0)) / period;
    averageLoss = (averageLoss * (period - 1) + Math.max(-change, 0.0)) / period;
    out[i] = rsiValue(averageGain, averageLoss);
  }
  return out;
}

export interface Macd {
  macd: number[]; // ema(fast) - ema(slow)
  signal: number[]; // ema(signalPeriod) of the macd line
  histogram: number[]; // macd - signal
}

export function macd(closes: readonly number[], fast = 12, slow = 26, signalPeriod = 9): Macd {
  const size = closes.length;
  const out: Macd = { macd: allNaN(size), signal: allNaN(size), histogram: allNaN(size) };
  if (fast <= 0 || slow <= 0 || signalPeriod <= 0) return out;

  const fastAverage = ema(closes, fast);
  const slowAverage = ema(closes, slow);
  // NaN minus anything is NaN, so the positions where either average or the
  // signal line is still missing stay NaN without being singled out.
  for (let i = 0; i < size; ++i) out.macd[i] = fastAverage[i] - slowAverage[i];
  // The line starts where the slower of the two averages does, and the signal
  // line must be seeded from there, not from the NaN before it.
  out.signal = emaFrom(out.macd, signalPeriod, Math.max(fast, slow) - 1);
  for (let i = 0; i < size; ++i) out.histogram[i] = out.macd[i] - out.signal[i];
  return out;
}

export interface Bands {
  middle: number[]; // sma(period)
  upper: number[]; // middle + k * population standard deviation
  lower: number[]; // middle - k * population standard deviation
}

export function bollinger(closes: readonly number[], period = 20, k = 2.0): Bands {
  const size = closes.length;
  const out: Bands = { middle: sma(closes, period), upper: allNaN(size), lower: allNaN(size) };
  if (period <= 0) return out;
  const window = period;
  for (let i = window - 1; i < size; ++i) {
    const mean = out.middle[i];
    let squares = 0;
    for (let j = i + 1 - window; j <= i; ++j) squares += (closes[j] - mean) * (closes[j] - mean);
    // Divided by N, not N - 1: the bands describe these 'period' closes
    // themselves, they do not estimate the spread of a larger population.
    const deviation = Math.sqrt(squares / period);
    out.upper[i] = mean + k * deviation;
    out.lower[i] = mean - k * deviation;
  }
  return out;
}

// True range: max(high - low, |high - previous close|, |low - previous
// close|); the first candle has only high - low.
export function trueRange(candles: readonly Candle[]): number[] {
  const out = new Array<number>(candles.length);
  for (let i = 0; i < candles.length; ++i) {
    const candle = candles[i];
    out[i] = candle.high - candle.low;
    if (i > 0) {
      // A gap between candles is movement too: measure from the previous
      // close when it lies outside this candle's own range.
      const previousClose = candles[i - 1].close;
      out[i] = Math.max(out[i], Math.abs(candle.high - previousClose), Math.abs(candle.low - previousClose));
    }
  }
  return out;
}

// Wilder's average true range. The first value is at index period-1 (the
// simple mean of the first 'period' true ranges), then
// atr = (previous * (period - 1) + tr) / period.
export function atr(candles: readonly Candle[], period = 14): number[] {
  const ranges = trueRange(candles);
  const out = allNaN(ranges.length);
  if (period <= 0) return out;
  const window = period;
  if (ranges.length < window) return out;

  let value = 0;
  for (let i = 0; i < window; ++i) value += ranges[i];
  value /= period;
  out[window - 1] = value;

  for (let i = window; i < ranges.length; ++i) {
    value = (value * (period - 1) + ranges[i]) / period;
    out[i] = value;
  }
  return out;
}

export function closes(candles: readonly Candle[]): number[] {
  return candles.map((candle) => candle.close);
}

// The latest reading of everything, for the analysts and the UI. Computed
// from CLOSED candles only (a forming last candle is ignored). 'valid' is
// false, and 'reason' says why, when there are fewer than 60 closed candles.
export interface Summary {
  valid: boolean;
  reason: string;

  price: number; // close of the last closed candle
  ema20: number;
  ema50: number;
  ema200: number; // NaN with < 200 candles
  rsi14: number;
  macd: number;
  macdSignal: number;
  macdHistogram: number;
  macdHistogramPrevious: number;
  bandUpper: number;
  bandMiddle: number;
  bandLower: number;
  bandPosition: number; // 0 = at the lower band, 1 = at the upper band
  bandWidthPct: number; // (upper - lower) / middle * 100
  atr14: number;
  atrPct: number; // atr14 / price * 100
  volume: number; // of the last closed candle
  volumeAverage20: number;
  volumeRatio: number; // volume / volumeAverage20
  change24Pct: number; // close vs the close 24 candles back (not 24 hours)

  // "bullish" when price > ema20 > ema50, "bearish" when price < ema20 <
  // ema50, otherwise "mixed".
  trend: string;
  // "overbought" (rsi >= 70), "oversold" (rsi <= 30), otherwise "neutral".
  momentum: string;
  // "rising" when the histogram is above its previous value, "falling" when
  // below, "flat" when equal.
  macdState: string;
  // "high" when volumeRatio >= 1.5, "low" when <= 0.5, otherwise "normal".
  volumeState: string;
}

function emptySummary(): Summary {
  return {
    valid: false, reason: "", price: 0, ema20: 0, ema50: 0, ema200: 0, rsi14: 0, macd: 0, macdSignal: 0,
    macdHistogram: 0, macdHistogramPrevious: 0, bandUpper: 0, bandMiddle: 0, bandLower: 0, bandPosition: 0,
    bandWidthPct: 0, atr14: 0, atrPct: 0, volume: 0, volumeAverage20: 0, volumeRatio: 0, change24Pct: 0,
    trend: "", momentum: "", macdState: "", volumeState: "",
  };
}

export function summarize(candles: readonly Candle[]): Summary {
  const summary = emptySummary();
  const closed = candles.slice(0, closedCount(candles));
  if (closed.length < MINIMUM_CANDLES) {
    summary.reason = `Need at least ${MINIMUM_CANDLES} closed candles, have ${closed.length}.`;
    return summary;
  }
  summary.valid = true;

  const last = closed.length - 1;
  const prices = closes(closed);
  summary.price = prices[last];
  summary.ema20 = ema(prices, 20)[last];
  summary.ema50 = ema(prices, 50)[last];
  summary.ema200 = ema(prices, 200)[last];
  summary.rsi14 = rsi(prices, 14)[last];

  const lines = macd(prices);
  summary.macd = lines.macd[last];
  summary.macdSignal = lines.signal[last];
  summary.macdHistogram = lines.histogram[last];
  summary.macdHistogramPrevious = lines.histogram[last - 1];

  const bands = bollinger(prices);
  summary.bandUpper = bands.upper[last];
  summary.bandMiddle = bands.middle[last];
  summary.bandLower = bands.lower[last];
  const bandWidth = summary.bandUpper - summary.bandLower;
  // With no width the price sits on all three lines at once: the middle.
  summary.bandPosition = divided(summary.price - summary.bandLower, bandWidth, 0.5);
  summary.bandWidthPct = divided(bandWidth, summary.bandMiddle, 0) * 100.0;

  summary.atr14 = atr(closed, 14)[last];
  summary.atrPct = divided(summary.atr14, summary.price, 0) * 100.0;

  const volumes = closed.map((candle) => candle.volume);
  summary.volume = volumes[last];
  summary.volumeAverage20 = sma(volumes, 20)[last];
  // No volume at all in the window: the last candle is exactly average.
  summary.volumeRatio = divided(summary.volume, summary.volumeAverage20, 1.0);

  const earlier = prices[last - CHANGE_LOOKBACK];
  summary.change24Pct = divided(summary.price - earlier, earlier, 0) * 100.0;

  if (summary.price > summary.ema20 && summary.ema20 > summary.ema50) summary.trend = "bullish";
  else if (summary.price < summary.ema20 && summary.ema20 < summary.ema50) summary.trend = "bearish";
  else summary.trend = "mixed";

  if (summary.rsi14 >= 70) summary.momentum = "overbought";
  else if (summary.rsi14 <= 30) summary.momentum = "oversold";
  else summary.momentum = "neutral";

  if (summary.macdHistogram > summary.macdHistogramPrevious) summary.macdState = "rising";
  else if (summary.macdHistogram < summary.macdHistogramPrevious) summary.macdState = "falling";
  else summary.macdState = "flat";

  if (summary.volumeRatio >= 1.5) summary.volumeState = "high";
  else if (summary.volumeRatio <= 0.5) summary.volumeState = "low";
  else summary.volumeState = "normal";

  return summary;
}
