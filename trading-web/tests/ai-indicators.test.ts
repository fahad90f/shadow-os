// SPDX-License-Identifier: GPL-3.0-or-later
// The analysis skills (TA indicators, SMC patterns): every check of the
// desktop's applications/trading/tests/test_skills.cpp, ported one for one.
// The expected values are worked out by hand in the comments; the few that
// are too long for that ("reference") come from an exact-fraction
// calculation of the definitions, never from the functions under test.

import { describe, expect, it } from "vitest";
import type { Candle } from "@/lib/market/types";
import * as Indicators from "@/lib/ai/indicators";
import * as Smc from "@/lib/ai/smc";

const NaN_ = NaN;
const TOLERANCE = 1e-9;
const INT_MIN = -2147483648;
const INT_MAX = 2147483647;

// ---- checks ------------------------------------------------------------------------

function near(actual: number, expected: number): void {
  if (!(Math.abs(actual - expected) <= TOLERANCE)) expect(actual).toBe(expected);
}

function isNaNValue(value: number): void {
  expect(Number.isNaN(value)).toBe(true);
}

// A whole series against what it should be; NaN in the expected values means
// "no number here yet".
function series(actual: number[], ...expected: number[]): void {
  expect(actual.length).toBe(expected.length);
  expected.forEach((want, i) => {
    if (Number.isNaN(want)) expect(Number.isNaN(actual[i]), `[${i}] is ${actual[i]}, expected NaN`).toBe(true);
    else if (!(Math.abs(actual[i] - want) <= TOLERANCE)) expect(actual[i], `[${i}]`).toBe(want);
  });
}

// How many positions at the start hold NaN: the index of the first number.
function leadingNaNs(values: number[]): number {
  let count = 0;
  while (count < values.length && Number.isNaN(values[count])) ++count;
  return count;
}

function finiteFrom(values: number[], first: number): boolean {
  return values.slice(Math.min(first, values.length)).every((v) => Number.isFinite(v));
}

function allNaN(values: number[]): boolean {
  return leadingNaNs(values) === values.length;
}

// ---- candles -----------------------------------------------------------------------

function timeOf(index: number): number {
  return index * 60000;
}

function bar(index: number, open: number, high: number, low: number, close: number, volume = 10): Candle {
  return { openTime: timeOf(index), open, high, low, close, volume, closed: true };
}

function forming(candle: Candle): Candle {
  return { ...candle, closed: false };
}

// 'count' identical candles around one price, half a point of wick each way.
function flat(count: number, price: number, volume: number): Candle[] {
  return Array.from({ length: count }, (_, i) => bar(i, price, price + 0.5, price - 0.5, price, volume));
}

// A straight line: every candle closes one 'step' beyond its open and has half
// a point of wick each way, so every true range is |step| + 1.
function ramp(count: number, start: number, step: number): Candle[] {
  return Array.from({ length: count }, (_, i) => {
    const close = start + step * i;
    const open = close - step;
    return bar(i, open, Math.max(open, close) + 0.5, Math.min(open, close) - 0.5, close);
  });
}

// Candles for a list of closes: each opens at the previous close (the first at
// its own) and has half a point of wick each way.
function fromCloses(closes: number[]): Candle[] {
  return closes.map((close, i) => {
    const open = i === 0 ? close : closes[i - 1];
    return bar(i, open, Math.max(open, close) + 0.5, Math.min(open, close) - 0.5, close);
  });
}

// A series with no pattern to it, all in small whole numbers: closes between
// 89 and 111, uneven wicks, volumes between 100 and 149.
function irregular(count: number): Candle[] {
  const candles: Candle[] = [];
  for (let i = 0; i < count; ++i) {
    const close = 100 + ((7 * i * i + 3 * i) % 23) - 11;
    const open = i === 0 ? close : candles[candles.length - 1].close;
    candles.push(bar(i, open, Math.max(open, close) + 1 + (i % 3), Math.min(open, close) - 1 - (i % 2), close, 100 + ((i * 37) % 50)));
  }
  return candles;
}

// A quiet market for the structure tests: identical dojis, open = close = 100,
// high 101, low 99. Equal highs and lows never make a swing, a doji is neither
// bullish nor bearish and nothing gaps, so whatever an analysis finds comes
// from the candles a test sets.
function quiet(count: number): Candle[] {
  return Array.from({ length: count }, (_, i) => bar(i, 100, 101, 99, 100));
}

function set(candles: Candle[], index: number, open: number, high: number, low: number, close: number): void {
  candles[index] = bar(index, open, high, low, close);
}

// Candles that differ in their highs only (or lows only).
function withHighs(highs: number[]): Candle[] {
  return highs.map((high, i) => bar(i, 1, high, 0, 1));
}

function withLows(lows: number[]): Candle[] {
  return lows.map((low, i) => bar(i, 99, 100, low, 99));
}

function swing(s: Smc.Swing, at: number, level: number, isHigh: boolean): void {
  expect(s.index).toBe(at);
  expect(s.time).toBe(timeOf(at));
  near(s.price, level);
  expect(s.high).toBe(isHigh);
}

function event(e: Smc.StructureEvent, at: number, isBullish: boolean, isChange: boolean, price: number, swingAt: number): void {
  expect(e.index).toBe(at);
  expect(e.time).toBe(timeOf(at));
  expect(e.bullish).toBe(isBullish);
  expect(e.changeOfCharacter).toBe(isChange);
  near(e.level, price);
  expect(e.swingIndex).toBe(swingAt);
}

// Order blocks and fair value gaps have the same shape.
function zone(z: Smc.OrderBlock | Smc.FairValueGap, at: number, isBullish: boolean, upper: number, lower: number): void {
  expect(z.index).toBe(at);
  expect(z.time).toBe(timeOf(at));
  expect(z.bullish).toBe(isBullish);
  near(z.top, upper);
  near(z.bottom, lower);
}

function sweep(s: Smc.Sweep, at: number, isBullish: boolean, price: number): void {
  expect(s.index).toBe(at);
  expect(s.time).toBe(timeOf(at));
  expect(s.bullish).toBe(isBullish);
  near(s.level, price);
}

// ---------------------------------------------------------------- indicators

describe("indicators", () => {
  it("sma", () => {
    // Windows of three: (1 + 2 + 3) / 3 = 2, then 3, 4, 5.
    series(Indicators.sma([1, 2, 3, 4, 5, 6], 3), NaN_, NaN_, 2, 3, 4, 5);
    // Pairs of an uneven series.
    series(Indicators.sma([2, 4, 9, 1, 6], 2), NaN_, 3, 6.5, 5, 3.5);
    // A period of one is the series itself; the whole length leaves one value.
    series(Indicators.sma([2, 4, 9], 1), 2, 4, 9);
    series(Indicators.sma([2, 4, 9], 3), NaN_, NaN_, 5);
    // Longer than the series, or no period at all: same length, no numbers.
    series(Indicators.sma([2, 4, 9], 4), NaN_, NaN_, NaN_);
    series(Indicators.sma([2, 4, 9], 0), NaN_, NaN_, NaN_);
    series(Indicators.sma([2, 4, 9], -1), NaN_, NaN_, NaN_);
    expect(Indicators.sma([], 3)).toEqual([]);
  });

  it("ema", () => {
    // Period 3 smooths by 0.5: seed 4 at index 2, then halfway to each new value.
    series(Indicators.ema([2, 4, 6, 8, 12, 14, 16], 3), NaN_, NaN_, 4, 6, 9, 11.5, 13.75);
    // Period 4 smooths by 0.4: seed 11.5, then 12.9, 11.74.
    series(Indicators.ema([10, 11, 12, 13, 15, 10], 4), NaN_, NaN_, NaN_, 11.5, 12.9, 11.74);
    series(Indicators.ema([2, 4, 9], 1), 2, 4, 9);
    series(Indicators.ema([2, 4, 9], 3), NaN_, NaN_, 5);
    series(Indicators.ema([2, 4, 9], 4), NaN_, NaN_, NaN_);
    series(Indicators.ema([2, 4, 9], 0), NaN_, NaN_, NaN_);
    series(Indicators.ema([2, 4, 9], -1), NaN_, NaN_, NaN_);
    expect(Indicators.ema([], 3)).toEqual([]);

    // On a straight line of slope 1 the average trails the line by
    // (period - 1) / 2.
    const line = Array.from({ length: 60 }, (_, i) => 100 + i);
    const trailing = Indicators.ema(line, 20);
    expect(trailing.length).toBe(60);
    expect(leadingNaNs(trailing)).toBe(19);
    near(trailing[19], 119 - 9.5);
    near(trailing[40], 140 - 9.5);
    near(trailing[59], 159 - 9.5);
  });

  it("rsi", () => {
    // Wilder's worked example, closes rounded to cents.
    const wilder = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28,
      46.0, 46.03, 46.41, 46.22, 45.64];
    const classic = Indicators.rsi(wilder); // the default period is 14
    expect(classic.length).toBe(20);
    expect(leadingNaNs(classic)).toBe(14);
    // Gains of 3.34 and losses of 1.40 over the first 14 changes.
    near(classic[14], 100 - 100 / (1 + 3.34 / 1.4));
    expect(Math.round(classic[14] * 100)).toBe(7046.0);
    // The next change is a loss of 0.28.
    near(classic[15], 100 - 100 / (1 + (3.34 * 13) / 14 / ((1.4 * 13) / 14 + 0.28)));
    // The rest from the reference.
    near(classic[15], 66.24961855355508);
    near(classic[16], 66.48094183471267);
    near(classic[17], 69.3468531629087);
    near(classic[18], 66.29471265892626);
    near(classic[19], 57.91502067008556);

    // Period 3 on changes +1, -1, +2, -1, +2: 75, 600/11, 75.
    series(Indicators.rsi([10, 11, 10, 12, 11, 13], 3), NaN_, NaN_, NaN_, 75, 600.0 / 11, 75);

    // The readings for windows without a ratio.
    series(Indicators.rsi([1, 2, 3, 4, 5, 6], 3), NaN_, NaN_, NaN_, 100, 100, 100);
    series(Indicators.rsi([6, 5, 4, 3, 2, 1], 3), NaN_, NaN_, NaN_, 0, 0, 0);
    series(Indicators.rsi([7, 7, 7, 7, 7, 7], 3), NaN_, NaN_, NaN_, 50, 50, 50);
    // Gains only, then a loss of 1: gains 2/3 against losses 1/3.
    series(Indicators.rsi([1, 2, 3, 4, 3], 3), NaN_, NaN_, NaN_, 100, 100 - 100.0 / 3);

    // 'period' changes need period + 1 closes.
    series(Indicators.rsi([1, 2, 3], 3), NaN_, NaN_, NaN_);
    series(Indicators.rsi([1, 2, 3, 4], 3), NaN_, NaN_, NaN_, 100);
    series(Indicators.rsi([1, 2, 3], 0), NaN_, NaN_, NaN_);
    series(Indicators.rsi([1, 2, 3], -1), NaN_, NaN_, NaN_);
    expect(Indicators.rsi([], 3)).toEqual([]);
  });

  it("macd", () => {
    // Fast 2, slow 3, signal 2 (see the table in test_skills.cpp).
    const closes = [2, 4, 6, 8, 12, 14, 16];
    const small = Indicators.macd(closes, 2, 3, 2);
    series(small.macd, NaN_, NaN_, 1, 1, 4.0 / 3, 23.0 / 18, 127.0 / 108);
    series(small.signal, NaN_, NaN_, NaN_, 1, 11.0 / 9, 34.0 / 27, 65.0 / 54);
    series(small.histogram, NaN_, NaN_, NaN_, 0, 1.0 / 9, 1.0 / 54, -1.0 / 36);

    // With the periods the other way round the line is the same with the sign
    // flipped, and still starts where the slower average does.
    const swapped = Indicators.macd(closes, 3, 2, 2);
    series(swapped.macd, NaN_, NaN_, -1, -1, -4.0 / 3, -23.0 / 18, -127.0 / 108);
    series(swapped.signal, NaN_, NaN_, NaN_, -1, -11.0 / 9, -34.0 / 27, -65.0 / 54);

    // The defaults, 12 / 26 / 9: the line starts at index 25, the signal line
    // eight later. Values from the reference.
    const prices = Indicators.closes(irregular(40));
    const lines = Indicators.macd(prices);
    expect(lines.macd.length).toBe(40);
    expect(lines.signal.length).toBe(40);
    expect(lines.histogram.length).toBe(40);
    expect(leadingNaNs(lines.macd)).toBe(25);
    expect(leadingNaNs(lines.signal)).toBe(33);
    expect(leadingNaNs(lines.histogram)).toBe(33);
    expect(finiteFrom(lines.macd, 25) && finiteFrom(lines.signal, 33) && finiteFrom(lines.histogram, 33)).toBe(true);
    near(lines.macd[25], -0.5378277282060353);
    near(lines.macd[26], -0.9858761469654838);
    near(lines.macd[33], 1.5343124583755585);
    near(lines.signal[33], 0.05948027488064685);
    near(lines.histogram[33], 1.4748321834949116);
    near(lines.signal[34], 0.22052064321877735);
    near(lines.macd[39], -0.8961300448116614);
    near(lines.signal[39], -0.09781222001450207);
    near(lines.histogram[39], -0.7983178247971593);

    // One close short of the slow average: nothing. Exactly enough: the line
    // has its first value and the signal line none.
    const shortOne = Indicators.macd(prices.slice(0, 25));
    expect(allNaN(shortOne.macd) && allNaN(shortOne.signal) && allNaN(shortOne.histogram)).toBe(true);
    const justEnough = Indicators.macd(prices.slice(0, 26));
    expect(leadingNaNs(justEnough.macd)).toBe(25);
    near(justEnough.macd[25], -0.5378277282060353);
    expect(allNaN(justEnough.signal) && allNaN(justEnough.histogram)).toBe(true);

    for (const none of [Indicators.macd(closes, 0, 3, 2), Indicators.macd(closes, 2, -1, 2), Indicators.macd(closes, 2, 3, 0)]) {
      expect(none.macd.length).toBe(7);
      expect(none.signal.length).toBe(7);
      expect(none.histogram.length).toBe(7);
      expect(allNaN(none.macd) && allNaN(none.signal) && allNaN(none.histogram)).toBe(true);
    }
    const empty = Indicators.macd([]);
    expect(empty.macd.length + empty.signal.length + empty.histogram.length).toBe(0);
  });

  it("bollinger", () => {
    // The textbook set: mean 5, deviation exactly 2 (divided by N).
    const textbook = [2, 4, 4, 4, 5, 5, 7, 9];
    const whole = Indicators.bollinger(textbook, 8, 2.0);
    series(whole.middle, NaN_, NaN_, NaN_, NaN_, NaN_, NaN_, NaN_, 5);
    series(whole.upper, NaN_, NaN_, NaN_, NaN_, NaN_, NaN_, NaN_, 9);
    series(whole.lower, NaN_, NaN_, NaN_, NaN_, NaN_, NaN_, NaN_, 1);
    const narrower = Indicators.bollinger(textbook, 8, 1.5);
    near(narrower.middle[7], 5);
    near(narrower.upper[7], 8);
    near(narrower.lower[7], 2);

    // Windows of four, mean and mean squared distance of each.
    const four = Indicators.bollinger(textbook, 4, 2.0);
    series(four.middle, NaN_, NaN_, NaN_, 3.5, 4.25, 4.5, 5.25, 6.5);
    series(four.upper, NaN_, NaN_, NaN_, 3.5 + 2 * Math.sqrt(0.75), 4.25 + 2 * Math.sqrt(0.1875), 5.5,
      5.25 + 2 * Math.sqrt(1.1875), 6.5 + 2 * Math.sqrt(2.75));
    series(four.lower, NaN_, NaN_, NaN_, 3.5 - 2 * Math.sqrt(0.75), 4.25 - 2 * Math.sqrt(0.1875), 3.5,
      5.25 - 2 * Math.sqrt(1.1875), 6.5 - 2 * Math.sqrt(2.75));

    // The defaults, 20 and 2: the first twenty irregular closes have mean
    // 494/5 and mean squared distance 1953/50.
    const bands = Indicators.bollinger(Indicators.closes(irregular(40)));
    expect(bands.middle.length).toBe(40);
    expect(leadingNaNs(bands.middle)).toBe(19);
    expect(leadingNaNs(bands.upper)).toBe(19);
    expect(leadingNaNs(bands.lower)).toBe(19);
    expect(finiteFrom(bands.middle, 19) && finiteFrom(bands.upper, 19) && finiteFrom(bands.lower, 19)).toBe(true);
    near(bands.middle[19], 98.8);
    near(bands.upper[19], 98.8 + 2 * Math.sqrt(39.06));
    near(bands.lower[19], 98.8 - 2 * Math.sqrt(39.06));

    // No spread, no width.
    const level = Indicators.bollinger([7, 7, 7, 7], 2, 2.0);
    series(level.upper, NaN_, 7, 7, 7);
    series(level.lower, NaN_, 7, 7, 7);

    for (const period of [0, -1, 9]) {
      const none = Indicators.bollinger(textbook, period, 2.0);
      expect(none.middle.length).toBe(8);
      expect(none.upper.length).toBe(8);
      expect(none.lower.length).toBe(8);
      expect(allNaN(none.middle) && allNaN(none.upper) && allNaN(none.lower)).toBe(true);
    }
    const empty = Indicators.bollinger([]);
    expect(empty.middle.length + empty.upper.length + empty.lower.length).toBe(0);
  });

  it("true range and atr", () => {
    const candles = [
      bar(0, 9, 10, 8, 9), // nothing before it: 10 - 8 = 2
      bar(1, 9, 11, 9, 10), // the close of 9 is inside 9..11: 2
      bar(2, 14, 15, 13, 14), // gapped up from 10: 15 - 10 = 5
      bar(3, 11, 11, 10, 10.5), // gapped down from 14: 14 - 10 = 4
      bar(4, 11, 12, 10, 11), // 10.5 is inside 10..12: 2
    ];
    series(Indicators.trueRange(candles), 2, 2, 5, 4, 2);

    // Period 3: 3, then 10/3 and 26/9 (Wilder's smoothing, not a plain average).
    series(Indicators.atr(candles, 3), NaN_, NaN_, 3, 10.0 / 3, 26.0 / 9);
    series(Indicators.atr(candles, 1), 2, 2, 5, 4, 2);
    series(Indicators.atr(candles, 5), NaN_, NaN_, NaN_, NaN_, 3);
    series(Indicators.atr(candles, 6), NaN_, NaN_, NaN_, NaN_, NaN_);
    series(Indicators.atr(candles, 0), NaN_, NaN_, NaN_, NaN_, NaN_);
    series(Indicators.atr(candles, -1), NaN_, NaN_, NaN_, NaN_, NaN_);

    // The default period, 14: the first fourteen true ranges add up to 125.
    const average = Indicators.atr(irregular(70));
    expect(average.length).toBe(70);
    expect(leadingNaNs(average)).toBe(13);
    expect(finiteFrom(average, 13)).toBe(true);
    near(average[13], 125.0 / 14);
    near(average[69], 11.59437896974203);
    expect(allNaN(Indicators.atr(irregular(13)))).toBe(true);

    expect(Indicators.trueRange([])).toEqual([]);
    expect(Indicators.atr([])).toEqual([]);
  });

  it("closes", () => {
    series(Indicators.closes(ramp(4, 10, 2)), 10, 12, 14, 16);
    // A plain accessor: it does not judge which candles are closed.
    const candles = ramp(3, 10, 2);
    candles[2] = forming(candles[2]);
    series(Indicators.closes(candles), 10, 12, 14);
    expect(Indicators.closes([])).toEqual([]);
  });
});

// ------------------------------------------------------------------ summary

describe("summary", () => {
  it("flat", () => {
    const s = Indicators.summarize(flat(60, 100, 10));
    expect(s.valid).toBe(true);
    expect(s.reason).toBe("");
    near(s.price, 100);
    near(s.ema20, 100);
    near(s.ema50, 100);
    isNaNValue(s.ema200);
    near(s.rsi14, 50);
    near(s.macd, 0);
    near(s.macdSignal, 0);
    near(s.macdHistogram, 0);
    near(s.macdHistogramPrevious, 0);
    near(s.bandUpper, 100);
    near(s.bandMiddle, 100);
    near(s.bandLower, 100);
    near(s.bandPosition, 0.5); // bands of no width: the price is on all three
    near(s.bandWidthPct, 0);
    near(s.atr14, 1);
    near(s.atrPct, 1);
    near(s.volume, 10);
    near(s.volumeAverage20, 10);
    near(s.volumeRatio, 1);
    near(s.change24Pct, 0);
    expect(s.trend).toBe("mixed"); // the price is not above its averages, it is on them
    expect(s.momentum).toBe("neutral");
    expect(s.macdState).toBe("flat");
    expect(s.volumeState).toBe("normal");

    // At a price of zero with no volume: no ratio may turn into inf or NaN.
    const zero = Indicators.summarize(flat(60, 0, 0));
    expect(zero.valid).toBe(true);
    near(zero.price, 0);
    near(zero.bandPosition, 0.5);
    near(zero.bandWidthPct, 0);
    near(zero.atr14, 1);
    near(zero.atrPct, 0);
    near(zero.volumeRatio, 1);
    near(zero.change24Pct, 0);
    expect(zero.volumeState).toBe("normal");
  });

  it("rising", () => {
    // Closes 100 .. 299: each average trails by (period - 1) / 2, so the MACD
    // line is 12.5 - 5.5 = 7 and its signal line too.
    const s = Indicators.summarize(ramp(200, 100, 1));
    expect(s.valid).toBe(true);
    near(s.price, 299);
    near(s.ema20, 299 - 9.5);
    near(s.ema50, 299 - 24.5);
    near(s.ema200, 299 - 99.5);
    near(s.rsi14, 100);
    near(s.macd, 7);
    near(s.macdSignal, 7);
    near(s.macdHistogram, 0);
    near(s.macdHistogramPrevious, 0);
    const deviation = Math.sqrt(399.0 / 12);
    near(s.bandMiddle, 289.5);
    near(s.bandUpper, 289.5 + 2 * deviation);
    near(s.bandLower, 289.5 - 2 * deviation);
    near(s.bandPosition, (9.5 + 2 * deviation) / (4 * deviation));
    near(s.bandWidthPct, ((4 * deviation) / 289.5) * 100);
    near(s.atr14, 2);
    near(s.atrPct, (2.0 / 299) * 100);
    near(s.change24Pct, ((299.0 - 275) / 275) * 100); // 24 candles back, not 25
    expect(s.trend).toBe("bullish");
    expect(s.momentum).toBe("overbought");
    expect(s.volumeState).toBe("normal");

    // One candle less: everything but the 200-candle average.
    const shorter = Indicators.summarize(ramp(199, 100, 1));
    expect(shorter.valid).toBe(true);
    near(shorter.price, 298);
    near(shorter.ema50, 298 - 24.5);
    isNaNValue(shorter.ema200);
    expect(shorter.trend).toBe("bullish");
  });

  it("falling", () => {
    const s = Indicators.summarize(ramp(60, 200, -1));
    expect(s.valid).toBe(true);
    near(s.price, 141);
    near(s.ema20, 141 + 9.5);
    near(s.ema50, 141 + 24.5);
    isNaNValue(s.ema200);
    near(s.rsi14, 0);
    near(s.macd, -7);
    near(s.macdSignal, -7);
    const deviation = Math.sqrt(399.0 / 12);
    near(s.bandMiddle, 150.5);
    near(s.bandPosition, (2 * deviation - 9.5) / (4 * deviation));
    near(s.atr14, 2);
    near(s.atrPct, (2.0 / 141) * 100);
    near(s.change24Pct, ((141.0 - 165) / 165) * 100);
    expect(s.trend).toBe("bearish");
    expect(s.momentum).toBe("oversold");
  });

  it("jump", () => {
    // 59 closes of 100, then one of 110: ema(n) = 100 + 10 * 2 / (n + 1).
    const closes = [...Array<number>(59).fill(100), 110];
    const up = Indicators.summarize(fromCloses(closes));
    expect(up.valid).toBe(true);
    near(up.price, 110);
    near(up.ema20, 100 + 20.0 / 21);
    near(up.ema50, 100 + 20.0 / 51);
    near(up.rsi14, 100); // one gain, no loss
    const line = 20.0 / 13 - 20.0 / 27;
    near(up.macd, line);
    near(up.macdSignal, (line * 2) / 10); // from 0, one step of 2 / (9 + 1)
    near(up.macdHistogram, (line * 8) / 10);
    near(up.macdHistogramPrevious, 0);
    // The last twenty closes: mean 100.5, mean squared distance 4.75.
    near(up.bandMiddle, 100.5);
    near(up.bandUpper, 100.5 + 2 * Math.sqrt(4.75));
    near(up.bandLower, 100.5 - 2 * Math.sqrt(4.75));
    near(up.bandPosition, (9.5 + 2 * Math.sqrt(4.75)) / (4 * Math.sqrt(4.75))); // above the upper band
    // True ranges of 1, then 110.5 - 99.5 = 11.
    near(up.atr14, (13 * 1 + 11) / 14.0);
    near(up.atrPct, (24.0 / 14 / 110) * 100);
    near(up.change24Pct, 10);
    expect(up.trend).toBe("bullish");
    expect(up.momentum).toBe("overbought");
    expect(up.macdState).toBe("rising");

    closes[closes.length - 1] = 90;
    const down = Indicators.summarize(fromCloses(closes));
    near(down.ema20, 100 - 20.0 / 21);
    near(down.ema50, 100 - 20.0 / 51);
    near(down.rsi14, 0);
    near(down.macd, -line);
    near(down.macdSignal, (-line * 2) / 10);
    near(down.macdHistogram, (-line * 8) / 10);
    near(down.macdHistogramPrevious, 0);
    near(down.atr14, 24.0 / 14);
    near(down.change24Pct, -10);
    expect(down.trend).toBe("bearish");
    expect(down.momentum).toBe("oversold");
    expect(down.macdState).toBe("falling");
  });

  it("mixed", () => {
    // Down a line from 200 to 142, then one candle up to 160.
    let closes = [...Array.from({ length: 59 }, (_, i) => 200 - i), 160];
    const s = Indicators.summarize(fromCloses(closes));
    expect(s.valid).toBe(true);
    near(s.ema20, 151.5 + ((160 - 151.5) * 2) / 21);
    near(s.ema50, 166.5 + ((160 - 166.5) * 2) / 51);
    expect(s.trend).toBe("mixed");
    near(s.rsi14, 100 - 100 / (1 + 18.0 / 13));
    expect(s.momentum).toBe("neutral");
    const line = 147.5 + ((160 - 147.5) * 2) / 13 - (154.5 + ((160 - 154.5) * 2) / 27);
    near(s.macd, line);
    near(s.macdSignal, -7 + ((line + 7) * 2) / 10);
    near(s.macdHistogram, ((line + 7) * 8) / 10);
    near(s.macdHistogramPrevious, 0);
    expect(s.macdState).toBe("rising");

    // The mirror image: up a line from 100 to 158, then one candle down to 140.
    closes = [...Array.from({ length: 59 }, (_, i) => 100 + i), 140];
    const t = Indicators.summarize(fromCloses(closes));
    near(t.ema20, 148.5 + ((140 - 148.5) * 2) / 21);
    near(t.ema50, 133.5 + ((140 - 133.5) * 2) / 51);
    expect(t.trend).toBe("mixed");
    near(t.rsi14, 100 - 100 / (1 + 13.0 / 18));
    expect(t.momentum).toBe("neutral");
    const falling = 152.5 + ((140 - 152.5) * 2) / 13 - (145.5 + ((140 - 145.5) * 2) / 27);
    near(t.macd, falling);
    near(t.macdHistogram, ((falling - 7) * 8) / 10);
    expect(t.macdState).toBe("falling");
  });

  it("momentum", () => {
    // Zigzags from 100 that alternate a step up with a step down.
    const zigzag = (up: number, down: number) => {
      const closes = [100];
      for (let i = 1; i < 60; ++i) closes.push(closes[closes.length - 1] + (i % 2 === 1 ? up : -down));
      return Indicators.summarize(fromCloses(closes));
    };
    const strong = zigzag(3, 1);
    near(strong.price, 161);
    near(strong.rsi14, 76.41129457309556);
    expect(strong.momentum).toBe("overbought");
    const weak = zigzag(1, 3);
    near(weak.price, 43);
    near(weak.rsi14, 26.466485036385613);
    expect(weak.momentum).toBe("oversold");
    const firm = zigzag(2, 1);
    near(firm.rsi14, 68.34986984445503);
    expect(firm.momentum).toBe("neutral");
    const soft = zigzag(1, 2);
    near(soft.rsi14, 35.06013487885414);
    expect(soft.momentum).toBe("neutral");
  });

  it("volume", () => {
    // Sixty flat candles: forty with a volume the 20-candle average must not
    // see, nineteen with 'recent' and the last with 'last'.
    const volumes = (earlier: number, recent: number, last: number) => {
      const candles = flat(60, 100, recent);
      for (let i = 0; i < 40; ++i) candles[i].volume = earlier;
      candles[59].volume = last;
      return Indicators.summarize(candles);
    };

    // The average includes the last candle: (19 * 10 + 40) / 20 = 11.5.
    const busy = volumes(1000, 10, 40);
    near(busy.volume, 40);
    near(busy.volumeAverage20, 11.5);
    near(busy.volumeRatio, 40 / 11.5);
    expect(busy.volumeState).toBe("high");

    // 57 / 38 is exactly 1.5: still "high".
    const justHigh = volumes(1000, 37, 57);
    near(justHigh.volumeAverage20, 38);
    expect(justHigh.volumeRatio).toBe(1.5);
    expect(justHigh.volumeState).toBe("high");
    expect(volumes(1000, 37, 56).volumeState).toBe("normal");

    // 19 / 38 is exactly 0.5: already "low".
    const justLow = volumes(1000, 39, 19);
    near(justLow.volumeAverage20, 38);
    expect(justLow.volumeRatio).toBe(0.5);
    expect(justLow.volumeState).toBe("low");
    expect(volumes(1000, 39, 20).volumeState).toBe("normal");

    const thin = volumes(1000, 10, 2);
    near(thin.volumeAverage20, 9.6);
    near(thin.volumeRatio, 2 / 9.6);
    expect(thin.volumeState).toBe("low");

    // A feed without volume: the last candle is as average as the others.
    const silent = volumes(0, 0, 0);
    near(silent.volumeAverage20, 0);
    near(silent.volumeRatio, 1);
    expect(silent.volumeState).toBe("normal");
  });

  it("irregular", () => {
    // Every number of the summary on a series with no pattern, against the reference.
    const s = Indicators.summarize(irregular(70));
    expect(s.valid).toBe(true);
    near(s.price, 89);
    near(s.ema20, 98.24993838089522);
    near(s.ema50, 98.79915926711254);
    isNaNValue(s.ema200);
    near(s.rsi14, 45.588886101526796);
    near(s.macd, -0.7328494460985848);
    near(s.macdSignal, -0.12567183690952746);
    near(s.macdHistogram, -0.6071776091890574);
    near(s.macdHistogramPrevious, 0.0690674806313322);
    near(s.bandMiddle, 99.3);
    near(s.bandUpper, 99.3 + 2 * Math.sqrt(45.71));
    near(s.bandLower, 99.3 - 2 * Math.sqrt(45.71));
    near(s.bandPosition, 0.11913451047468995);
    near(s.bandWidthPct, 27.234308550067066);
    near(s.atr14, 11.59437896974203);
    near(s.atrPct, 13.02739210083374);
    near(s.volume, 103);
    near(s.volumeAverage20, 124);
    near(s.volumeRatio, 103.0 / 124);
    near(s.change24Pct, ((89.0 - 93) / 93) * 100);
    expect(s.trend).toBe("bearish");
    expect(s.momentum).toBe("neutral");
    expect(s.macdState).toBe("falling");
    expect(s.volumeState).toBe("normal");
  });

  it("validity", () => {
    const tooFew = Indicators.summarize(flat(59, 100, 10));
    expect(tooFew.valid).toBe(false);
    expect(tooFew.reason).not.toBe("");
    expect(tooFew.reason).toBe("Need at least 60 closed candles, have 59.");
    expect(tooFew.trend).toBe("");
    expect(Indicators.summarize(flat(60, 100, 10)).valid).toBe(true);

    // A forming candle does not count towards the sixty ...
    let candles = [...flat(59, 100, 10), forming(bar(59, 100, 100.5, 99.5, 100))];
    const stillTooFew = Indicators.summarize(candles);
    expect(stillTooFew.valid).toBe(false);
    expect(stillTooFew.reason).not.toBe("");

    // ... and is not read: with a wild one after sixty flat candles the
    // summary is that of the flat market.
    candles = [...flat(60, 100, 10), forming(bar(60, 100, 500, 50, 400, 1e6))];
    const s = Indicators.summarize(candles);
    expect(s.valid).toBe(true);
    near(s.price, 100);
    near(s.ema20, 100);
    near(s.rsi14, 50);
    near(s.macdHistogram, 0);
    near(s.bandUpper, 100);
    near(s.atr14, 1);
    near(s.volume, 10);
    near(s.volumeAverage20, 10);
    near(s.change24Pct, 0);
    expect(s.trend).toBe("mixed");
    expect(s.momentum).toBe("neutral");
    expect(s.macdState).toBe("flat");
    expect(s.volumeState).toBe("normal");

    // The same candle once it has closed is read like any other.
    candles[60] = { ...candles[60], closed: true };
    const closed = Indicators.summarize(candles);
    near(closed.price, 400);
    expect(closed.trend).toBe("bullish");
    expect(closed.volumeState).toBe("high");

    // Should a feed ever deliver two unclosed candles, neither is read.
    candles[60] = { ...candles[60], closed: false };
    candles.push(forming(bar(61, 400, 500, 50, 450, 1e6)));
    const twoForming = Indicators.summarize(candles);
    expect(twoForming.valid).toBe(true);
    near(twoForming.price, 100);
  });
});

// ------------------------------------------------------------------- swings

describe("smc swings and structure", () => {
  it("swings", () => {
    // Strength 2: 15 is above the two highs before it and the two after it.
    let found = Smc.swings(withHighs([10, 11, 12, 15, 12, 11, 10]), 2);
    expect(found.length).toBe(1);
    swing(found[0], 3, 15, true);

    // The default strength is 3 and the same candle passes it.
    found = Smc.swings(withHighs([10, 11, 12, 15, 12, 11, 10]));
    expect(found.length).toBe(1);
    swing(found[0], 3, 15, true);

    // Not known before 'strength' candles follow; a forming one is not one of them.
    expect(Smc.swings(withHighs([10, 11, 12, 15, 12]), 2)).toEqual([]);
    let candles = withHighs([10, 11, 12, 15, 12, 11]);
    expect(Smc.swings(candles, 2).length).toBe(1);
    candles[5] = forming(candles[5]);
    expect(Smc.swings(candles, 2)).toEqual([]);
    // Nor is a candle a swing without 'strength' candles before it.
    expect(Smc.swings(withHighs([15, 10, 9, 8, 7]), 2)).toEqual([]);
    expect(Smc.swings(withHighs([10, 15, 9, 8, 7]), 2)).toEqual([]);

    // Equal highs: the first of the two is the swing.
    found = Smc.swings(withHighs([10, 11, 15, 15, 11, 10, 9]), 2);
    expect(found.length).toBe(1);
    swing(found[0], 2, 15, true);
    // The same on a plateau of three.
    found = Smc.swings(withHighs([10, 11, 15, 15, 15, 9, 8]), 2);
    expect(found.length).toBe(1);
    swing(found[0], 2, 15, true);
    // A higher high among the candles after it disqualifies a candle.
    found = Smc.swings(withHighs([10, 11, 15, 14, 16, 9, 8]), 2);
    expect(found.length).toBe(1);
    swing(found[0], 4, 16, true);

    // Lows mirror all of it.
    found = Smc.swings(withLows([10, 9, 8, 5, 8, 9, 10]), 2);
    expect(found.length).toBe(1);
    swing(found[0], 3, 5, false);
    expect(Smc.swings(withLows([10, 9, 8, 5, 8]), 2)).toEqual([]);
    found = Smc.swings(withLows([10, 9, 5, 5, 9, 10, 11]), 2);
    expect(found.length).toBe(1);
    swing(found[0], 2, 5, false);
    found = Smc.swings(withLows([10, 9, 5, 6, 4, 11, 12]), 2);
    expect(found.length).toBe(1);
    swing(found[0], 4, 4, false);

    // Two swings in index order; one candle can be both, high first.
    candles = quiet(9);
    set(candles, 2, 100, 104, 99, 100);
    set(candles, 5, 100, 106, 94, 100);
    found = Smc.swings(candles, 2);
    expect(found.length).toBe(3);
    swing(found[0], 2, 104, true);
    swing(found[1], 5, 106, true);
    swing(found[2], 5, 94, false);

    // Strength 1 compares with one neighbour on each side; less finds nothing.
    found = Smc.swings(withHighs([1, 3, 2]), 1);
    expect(found.length).toBe(1);
    swing(found[0], 1, 3, true);
    expect(Smc.swings(withHighs([1, 3, 2]), 0)).toEqual([]);
    expect(Smc.swings(withHighs([1, 3, 2]), -1)).toEqual([]);
    expect(Smc.swings(withHighs([1, 3, 2]), 2)).toEqual([]);
    expect(Smc.swings([], 3)).toEqual([]);
  });

  it("trend names", () => {
    // The trend is kept as its name (trendName in C++).
    const ranging: Smc.Trend = "ranging";
    expect(Smc.analyze(quiet(40)).trend).toBe(ranging);
  });

  it("bullish break", () => {
    const candles = quiet(40);
    set(candles, 10, 100, 105, 99, 100); // swing high 105
    set(candles, 13, 100, 105, 99, 100); // an equal high, so that 14 is no swing of its own
    set(candles, 14, 100, 105, 99, 105); // closes on the level: not beyond it
    set(candles, 20, 100, 107, 99, 106); // closes above it
    const a = Smc.analyze(candles);
    expect(a.valid).toBe(true);
    expect(a.reason).toBe("");
    expect(a.swings.length).toBe(2);
    swing(a.swings[0], 10, 105, true);
    swing(a.swings[1], 20, 107, true);
    // No trend was set yet, so the first break is a BOS.
    expect(a.events.length).toBe(1);
    event(a.events[0], 20, true, false, 105, 10);
    expect(a.trend).toBe("bullish");
    expect(a.orderBlocks).toEqual([]); // no bearish candle between swing and break
    expect(a.gaps).toEqual([]);
    expect(a.sweeps).toEqual([]);
    // The range: the last swing high, and with no swing low the lowest low.
    near(a.rangeHigh, 107);
    near(a.rangeLow, 99);
    near(a.equilibrium, 103);
    near(a.rangePosition, 1.0 / 8);
    expect(a.zone).toBe("discount");
  });

  it("bearish break", () => {
    const candles = quiet(40);
    set(candles, 10, 100, 101, 95, 100); // swing low 95
    set(candles, 13, 100, 101, 95, 100);
    set(candles, 14, 100, 101, 95, 95); // closes on the level
    set(candles, 20, 100, 101, 93, 94); // closes below it
    const a = Smc.analyze(candles);
    expect(a.valid).toBe(true);
    expect(a.swings.length).toBe(2);
    swing(a.swings[0], 10, 95, false);
    swing(a.swings[1], 20, 93, false);
    expect(a.events.length).toBe(1);
    event(a.events[0], 20, false, false, 95, 10);
    expect(a.trend).toBe("bearish");
    expect(a.orderBlocks).toEqual([]);
    expect(a.gaps).toEqual([]);
    expect(a.sweeps).toEqual([]);
    near(a.rangeHigh, 101);
    near(a.rangeLow, 93);
    near(a.equilibrium, 97);
    near(a.rangePosition, 7.0 / 8);
    expect(a.zone).toBe("premium");
  });

  it("change of character", () => {
    const candles = quiet(50);
    set(candles, 8, 100, 105, 99, 100); // swing high 105
    set(candles, 14, 100, 107, 99, 106); // closes above it; its own high is the next swing high
    set(candles, 20, 100, 109, 99, 108); // closes above 107
    set(candles, 26, 100, 101, 95, 100); // swing low 95
    set(candles, 32, 100, 101, 93, 94); // closes below it; its own low is the next swing low
    set(candles, 38, 100, 101, 91, 92); // closes below 93
    set(candles, 46, 100, 111, 99, 110); // closes above the high of candle 20
    const a = Smc.analyze(candles);
    expect(a.valid).toBe(true);
    expect(a.swings.length).toBe(7);
    swing(a.swings[0], 8, 105, true);
    swing(a.swings[1], 14, 107, true);
    swing(a.swings[2], 20, 109, true);
    swing(a.swings[3], 26, 95, false);
    swing(a.swings[4], 32, 93, false);
    swing(a.swings[5], 38, 91, false);
    swing(a.swings[6], 46, 111, true);
    expect(a.events.length).toBe(5);
    event(a.events[0], 14, true, false, 105, 8); // no trend yet: BOS
    event(a.events[1], 20, true, false, 107, 14); // with the bullish trend: BOS
    event(a.events[2], 32, false, true, 95, 26); // against it: CHoCH
    event(a.events[3], 38, false, false, 93, 32); // with the now bearish trend: BOS
    event(a.events[4], 46, true, true, 109, 20); // against it again: CHoCH
    expect(a.trend).toBe("bullish");
    expect(a.sweeps).toEqual([]);
    // Only the last break has a candle of the other colour behind it.
    expect(a.orderBlocks.length).toBe(1);
    zone(a.orderBlocks[0], 38, true, 101, 91);
    expect(a.orderBlocks[0].mitigated).toBe(true); // candle 47 trades at 99..101
  });

  it("a swing is broken once", () => {
    const candles = quiet(40);
    set(candles, 10, 100, 105, 99, 100); // swing high 105
    set(candles, 16, 100, 106.5, 99, 106); // the break
    set(candles, 17, 100, 106.5, 99, 106.2);
    set(candles, 18, 100, 107.5, 99, 107); // two more closes above 105
    set(candles, 30, 100, 106.5, 99, 106); // and one much later
    const a = Smc.analyze(candles);
    expect(a.events.length).toBe(1);
    event(a.events[0], 16, true, false, 105, 10);
    expect(a.sweeps).toEqual([]);
  });

  it("the older swing breaks next", () => {
    const candles = quiet(40);
    set(candles, 8, 100, 110, 99, 100); // swing high 110
    set(candles, 16, 100, 105, 99, 100); // swing high 105
    set(candles, 20, 100.5, 101, 99, 99.5); // the only bearish candle
    set(candles, 24, 100, 107, 99, 106); // closes above 105 only
    set(candles, 25, 100, 109, 99, 108);
    set(candles, 26, 100, 112, 99, 111); // closes above 110
    const a = Smc.analyze(candles);
    expect(a.events.length).toBe(2);
    event(a.events[0], 24, true, false, 105, 16);
    event(a.events[1], 26, true, false, 110, 8);
    expect(a.sweeps).toEqual([]);
    // Both breaks lead back to candle 20: one zone, not two.
    expect(a.orderBlocks.length).toBe(1);
    zone(a.orderBlocks[0], 20, true, 101, 99);
  });

  it("one close through two swings", () => {
    const candles = quiet(40);
    set(candles, 8, 100, 110, 99, 100);
    set(candles, 16, 100, 105, 99, 100);
    set(candles, 24, 100, 113, 99, 112);
    set(candles, 26, 100, 113, 99, 112.5);
    const a = Smc.analyze(candles);
    expect(a.events.length).toBe(1);
    event(a.events[0], 24, true, false, 105, 16);
    expect(a.sweeps).toEqual([]);
  });

  it("an older, lower swing", () => {
    const candles = quiet(40);
    set(candles, 8, 100, 103, 99, 100); // swing high 103
    set(candles, 16, 100, 105, 99, 100); // swing high 105; its wick sweeps 103
    set(candles, 24, 100, 104.5, 99, 104); // closes above 103, under 105
    set(candles, 30, 100, 103.5, 99, 100); // wick above 103
    const a = Smc.analyze(candles);
    expect(a.events).toEqual([]);
    expect(a.trend).toBe("ranging");
    expect(a.sweeps.length).toBe(1);
    sweep(a.sweeps[0], 16, false, 103);
  });

  it("swing strength and timing", () => {
    let candles = quiet(40);
    set(candles, 10, 100, 105, 99, 100);
    set(candles, 13, 100, 106, 99, 100);
    let a = Smc.analyze(candles);
    expect(a.swings.length).toBe(1);
    swing(a.swings[0], 13, 106, true);
    expect(a.sweeps).toEqual([]);
    a = Smc.analyze(candles, 2);
    expect(a.swings.length).toBe(2);
    swing(a.swings[0], 10, 105, true);
    swing(a.swings[1], 13, 106, true);
    expect(a.sweeps.length).toBe(1);
    sweep(a.sweeps[0], 13, false, 105);

    // A swing cannot be broken before it is known.
    candles = quiet(40);
    set(candles, 10, 100, 105, 99, 100);
    set(candles, 12, 100, 101, 99, 106);
    a = Smc.analyze(candles);
    expect(a.swings.length).toBe(1);
    expect(a.events).toEqual([]);
    expect(a.trend).toBe("ranging");
  });
});

// ------------------------------------------------------------- order blocks

// A swing high of 105 at candle 10, bearish candles at 13 and 16, a bullish one
// at 17, the break at candle 20 and then a market at 110. 'retestLow' is the
// low of candle 30.
function bullishBlockSeries(retestLow: number): Candle[] {
  const candles = quiet(40);
  set(candles, 10, 100, 105, 99, 100);
  set(candles, 13, 100.5, 101, 99, 99.5);
  set(candles, 16, 100.4, 101, 99, 99.6);
  set(candles, 17, 99.6, 101, 99, 100.4);
  set(candles, 20, 100, 109.5, 99, 109);
  for (let i = 21; i < 40; ++i) set(candles, i, 110, 111, 109, 110);
  set(candles, 30, 110, 111, retestLow, 110);
  return candles;
}

function bearishBlockSeries(retestHigh: number): Candle[] {
  const candles = quiet(40);
  set(candles, 10, 100, 101, 95, 100);
  set(candles, 13, 99.5, 101, 99, 100.5);
  set(candles, 16, 99.6, 101, 99, 100.4);
  set(candles, 17, 100.4, 101, 99, 99.6);
  set(candles, 20, 100, 101, 90.5, 91);
  for (let i = 21; i < 40; ++i) set(candles, i, 90, 91, 89, 90);
  set(candles, 30, 90, retestHigh, 89, 90);
  return candles;
}

describe("smc order blocks", () => {
  it("bullish", () => {
    // The last bearish candle before the break is 16, not 13.
    let a = Smc.analyze(bullishBlockSeries(109));
    expect(a.events.length).toBe(1);
    event(a.events[0], 20, true, false, 105, 10);
    expect(a.orderBlocks.length).toBe(1);
    zone(a.orderBlocks[0], 16, true, 101, 99);
    expect(a.orderBlocks[0].mitigated).toBe(false);

    // A dip that stops short of the zone, one that touches its top, one that goes into it.
    a = Smc.analyze(bullishBlockSeries(101.5));
    expect(a.orderBlocks.length).toBe(1);
    expect(a.orderBlocks[0].mitigated).toBe(false);
    a = Smc.analyze(bullishBlockSeries(101));
    expect(a.orderBlocks.length).toBe(1);
    zone(a.orderBlocks[0], 16, true, 101, 99);
    expect(a.orderBlocks[0].mitigated).toBe(true);
    a = Smc.analyze(bullishBlockSeries(100));
    expect(a.orderBlocks.length).toBe(1);
    expect(a.orderBlocks[0].mitigated).toBe(true);
  });

  it("bearish", () => {
    let a = Smc.analyze(bearishBlockSeries(91));
    expect(a.events.length).toBe(1);
    event(a.events[0], 20, false, false, 95, 10);
    expect(a.orderBlocks.length).toBe(1);
    zone(a.orderBlocks[0], 16, false, 101, 99);
    expect(a.orderBlocks[0].mitigated).toBe(false);

    a = Smc.analyze(bearishBlockSeries(98.5));
    expect(a.orderBlocks.length).toBe(1);
    expect(a.orderBlocks[0].mitigated).toBe(false);
    a = Smc.analyze(bearishBlockSeries(99));
    expect(a.orderBlocks.length).toBe(1);
    expect(a.orderBlocks[0].mitigated).toBe(true);
    a = Smc.analyze(bearishBlockSeries(100));
    expect(a.orderBlocks.length).toBe(1);
    zone(a.orderBlocks[0], 16, false, 101, 99);
    expect(a.orderBlocks[0].mitigated).toBe(true);
  });

  it("search limits", () => {
    // The breaking candle is the move itself, even when it is bearish.
    let candles = quiet(40);
    set(candles, 10, 100, 105, 99, 100);
    set(candles, 16, 100.4, 101, 99, 99.6);
    set(candles, 20, 108, 108.5, 99, 106);
    let a = Smc.analyze(candles);
    expect(a.events.length).toBe(1);
    expect(a.orderBlocks.length).toBe(1);
    zone(a.orderBlocks[0], 16, true, 101, 99);
    expect(a.orderBlocks[0].mitigated).toBe(true); // the quiet candles after the break trade at 99..101

    // The swing candle itself can be the block.
    candles = quiet(40);
    set(candles, 10, 104, 105, 99, 100);
    set(candles, 20, 100, 107, 99, 106);
    a = Smc.analyze(candles);
    expect(a.events.length).toBe(1);
    expect(a.orderBlocks.length).toBe(1);
    zone(a.orderBlocks[0], 10, true, 105, 99);

    // A bearish candle from before the swing is not between swing and break.
    candles = quiet(40);
    set(candles, 9, 100.5, 101, 99, 99.5);
    set(candles, 10, 100, 105, 99, 100);
    set(candles, 20, 100, 107, 99, 106);
    a = Smc.analyze(candles);
    expect(a.events.length).toBe(1);
    expect(a.orderBlocks).toEqual([]);
  });
});

// ---------------------------------------------------------- fair value gaps

// A jump from the quiet market at 100 to one at 108: candle 21 has its low at
// 107, above the high of candle 19 at 101. 'laterLow' is the low of candle 30.
function bullishGapSeries(laterLow: number): Candle[] {
  const candles = quiet(40);
  set(candles, 20, 100, 108, 100, 107.5);
  for (let i = 21; i < 40; ++i) set(candles, i, 108, 109, 107, 108);
  set(candles, 30, 108, 109, laterLow, 108);
  return candles;
}

function bearishGapSeries(laterHigh: number): Candle[] {
  const candles = quiet(40);
  set(candles, 20, 100, 100, 92, 92.5);
  for (let i = 21; i < 40; ++i) set(candles, i, 92, 93, 91, 92);
  set(candles, 30, 92, laterHigh, 91, 92);
  return candles;
}

describe("smc fair value gaps", () => {
  it("bullish", () => {
    let a = Smc.analyze(bullishGapSeries(107));
    expect(a.gaps.length).toBe(1);
    zone(a.gaps[0], 20, true, 107, 101);
    expect(a.gaps[0].filled).toBe(false);

    // Into the gap but not through it, then down to its bottom, then beyond.
    a = Smc.analyze(bullishGapSeries(103));
    expect(a.gaps.length).toBe(1);
    expect(a.gaps[0].filled).toBe(false);
    a = Smc.analyze(bullishGapSeries(101));
    expect(a.gaps.length).toBe(1);
    zone(a.gaps[0], 20, true, 107, 101);
    expect(a.gaps[0].filled).toBe(true);
    a = Smc.analyze(bullishGapSeries(100));
    expect(a.gaps.length).toBe(1);
    expect(a.gaps[0].filled).toBe(true);

    // The very next candle after the three can already fill it.
    const candles = bullishGapSeries(107);
    set(candles, 22, 108, 109, 101, 108);
    a = Smc.analyze(candles);
    expect(a.gaps.length).toBe(1);
    expect(a.gaps[0].filled).toBe(true);
  });

  it("bearish", () => {
    let a = Smc.analyze(bearishGapSeries(93));
    expect(a.gaps.length).toBe(1);
    zone(a.gaps[0], 20, false, 99, 93);
    expect(a.gaps[0].filled).toBe(false);

    a = Smc.analyze(bearishGapSeries(97));
    expect(a.gaps.length).toBe(1);
    expect(a.gaps[0].filled).toBe(false);
    a = Smc.analyze(bearishGapSeries(99));
    expect(a.gaps.length).toBe(1);
    zone(a.gaps[0], 20, false, 99, 93);
    expect(a.gaps[0].filled).toBe(true);
    a = Smc.analyze(bearishGapSeries(100));
    expect(a.gaps.length).toBe(1);
    expect(a.gaps[0].filled).toBe(true);
  });

  it("size filter", () => {
    // A gap of half a point, from 101 to 101.5, around a middle candle that
    // closes at 'middleClose'.
    const gapSeries = (middleClose: number) => {
      const candles = quiet(40);
      set(candles, 20, 100, Math.max(102.0, middleClose), 99, middleClose);
      for (let i = 21; i < 40; ++i) set(candles, i, 101.75, 102, 101.5, 101.75);
      return candles;
    };

    // Against a close of 100 the gap is 0.5 %; exactly the minimum stays.
    const a = Smc.analyze(gapSeries(100)); // the default minimum, 0.05 %
    expect(a.gaps.length).toBe(1);
    zone(a.gaps[0], 20, true, 101.5, 101);
    expect(Smc.analyze(gapSeries(100), 3, 0.0).gaps.length).toBe(1);
    expect(Smc.analyze(gapSeries(100), 3, 0.5).gaps.length).toBe(1);
    expect(Smc.analyze(gapSeries(100), 3, 0.51).gaps.length).toBe(0);
    expect(Smc.analyze(gapSeries(100), 3, 5.0).gaps.length).toBe(0);

    // The yardstick is the close of the middle candle.
    expect(Smc.analyze(gapSeries(150), 3, 0.3).gaps.length).toBe(1);
    expect(Smc.analyze(gapSeries(150), 3, 0.4).gaps.length).toBe(0);

    // Candles that only touch leave no gap, even without a minimum size.
    let touching = quiet(40);
    set(touching, 20, 100, 102, 99, 100);
    for (let i = 21; i < 40; ++i) set(touching, i, 101.5, 102, 101, 101.5);
    expect(Smc.analyze(touching, 3, 0.0).gaps.length).toBe(0);
    touching = quiet(40);
    set(touching, 20, 100, 101, 98, 100);
    for (let i = 21; i < 40; ++i) set(touching, i, 98.5, 99, 98, 98.5);
    expect(Smc.analyze(touching, 3, 0.0).gaps.length).toBe(0);
  });

  it("at the edges", () => {
    const candles = quiet(40);
    set(candles, 1, 100, 108, 100, 107.5);
    for (let i = 2; i < 38; ++i) set(candles, i, 108, 109, 107, 108);
    set(candles, 38, 108, 108, 100, 100.5);
    const a = Smc.analyze(candles);
    expect(a.gaps.length).toBe(2);
    zone(a.gaps[0], 1, true, 107, 101); // between the high of candle 0 and the low of candle 2
    expect(a.gaps[0].filled).toBe(true); // candle 38 trades down to 100
    zone(a.gaps[1], 38, false, 107, 101); // between the low of candle 37 and the high of candle 39
    expect(a.gaps[1].filled).toBe(false);
  });
});

// ------------------------------------------------------------------- sweeps

describe("smc sweeps", () => {
  it("bullish", () => {
    const candles = quiet(40);
    set(candles, 10, 100, 101, 95, 100); // swing low 95
    set(candles, 18, 100, 101, 94, 100); // wick below it, close back above
    set(candles, 20, 100, 101, 92, 93); // closes below it
    const a = Smc.analyze(candles);
    expect(a.sweeps.length).toBe(1);
    sweep(a.sweeps[0], 18, true, 95);
    // The sweep left the swing unbroken: the later close is its break.
    expect(a.events.length).toBe(1);
    event(a.events[0], 20, false, false, 95, 10);
  });

  it("bearish", () => {
    const candles = quiet(40);
    set(candles, 10, 100, 105, 99, 100); // swing high 105
    set(candles, 18, 100, 106, 99, 100); // wick above it, close back below
    set(candles, 20, 100, 108, 99, 107); // closes above it
    const a = Smc.analyze(candles);
    expect(a.sweeps.length).toBe(1);
    sweep(a.sweeps[0], 18, false, 105);
    expect(a.events.length).toBe(1);
    event(a.events[0], 20, true, false, 105, 10);
  });

  it("age", () => {
    const candles = quiet(40);
    set(candles, 10, 100, 101, 95, 100); // swing low 95
    set(candles, 18, 100, 101, 94, 100); // swept 21 candles before the newest
    set(candles, 30, 100, 106, 99, 100); // swing high 106
    set(candles, 38, 100, 107, 99, 100); // swept 1 candle before the newest
    let a = Smc.analyze(candles);
    expect(a.closedCandles).toBe(40);
    expect(a.sweeps.length).toBe(2);
    sweep(a.sweeps[0], 18, true, 95);
    sweep(a.sweeps[1], 38, false, 106);
    expect(Smc.age(a, 39)).toBe(0);
    expect(Smc.age(a, 38)).toBe(1);
    expect(Smc.age(a, 18)).toBe(21);
    expect(Smc.recentSweeps(a, 1)).toEqual({ total: 0, bullish: 0, bearish: 0 }); // only the newest candle
    expect(Smc.recentSweeps(a, 2)).toEqual({ total: 1, bullish: 0, bearish: 1 });
    expect(Smc.recentSweeps(a, 21).total).toBe(1); // 21 candles ago is just outside
    expect(Smc.recentSweeps(a, 22)).toEqual({ total: 2, bullish: 1, bearish: 1 });
    expect(Smc.recentSweeps(a, 0).total).toBe(0);

    // A forming candle is not read, so it is not counted either.
    candles[39] = forming(candles[39]);
    a = Smc.analyze(candles);
    expect(a.closedCandles).toBe(39);
    expect(Smc.age(a, 38)).toBe(0);
    expect(Smc.recentSweeps(a, 1).total).toBe(1);

    // Too little history: nothing was read.
    const none = Smc.analyze(quiet(10));
    expect(none.valid).toBe(false);
    expect(none.closedCandles).toBe(0);
    expect(Smc.recentSweeps(none, 100).total).toBe(0);
  });

  it("needs a wick and a close", () => {
    // A low exactly on the level did not trade beyond it.
    let candles = quiet(40);
    set(candles, 10, 100, 101, 95, 100);
    set(candles, 18, 100, 101, 95, 100);
    let a = Smc.analyze(candles);
    expect(a.sweeps).toEqual([]);
    expect(a.events).toEqual([]);

    // A close exactly on the level is neither back above it nor below it.
    candles = quiet(40);
    set(candles, 10, 100, 101, 95, 100);
    set(candles, 18, 100, 101, 94, 95);
    a = Smc.analyze(candles);
    expect(a.sweeps).toEqual([]);
    expect(a.events).toEqual([]);
  });

  it("the sweeping wick becomes the swing", () => {
    let candles = quiet(40);
    set(candles, 10, 100, 101, 95, 100);
    set(candles, 18, 100, 101, 94, 100);
    set(candles, 26, 100, 101, 92, 93);
    let a = Smc.analyze(candles);
    expect(a.sweeps.length).toBe(1);
    sweep(a.sweeps[0], 18, true, 95);
    expect(a.events.length).toBe(1);
    event(a.events[0], 26, false, false, 94, 18);

    // A close between the two lows passes the swept level only: no event, and
    // that level is used up, so the wick of candle 34 sweeps nothing.
    candles = quiet(40);
    set(candles, 10, 100, 101, 95, 100);
    set(candles, 18, 100, 101, 94, 100);
    set(candles, 26, 100, 101, 94.2, 94.5);
    set(candles, 34, 100, 101, 94.8, 100);
    a = Smc.analyze(candles);
    expect(a.events).toEqual([]);
    expect(a.sweeps.length).toBe(1);
    sweep(a.sweeps[0], 18, true, 95);
  });

  it("of two swings", () => {
    const candles = quiet(40);
    set(candles, 8, 100, 101, 95, 100); // swing low 95
    set(candles, 16, 100, 101, 96, 100); // swing low 96, does not reach 95
    set(candles, 24, 100, 101, 94, 100); // through both
    const a = Smc.analyze(candles);
    expect(a.events).toEqual([]);
    expect(a.sweeps.length).toBe(2);
    sweep(a.sweeps[0], 24, true, 96);
    sweep(a.sweeps[1], 24, true, 95);
  });
});

// -------------------------------------------------------------------- range

function rangeSeries(lastClose: number): Candle[] {
  const candles = quiet(40);
  set(candles, 10, 100, 110, 99, 100);
  set(candles, 20, 100, 101, 90, 100);
  set(candles, 39, 100, Math.max(101.0, lastClose), Math.min(99.0, lastClose), lastClose);
  return candles;
}

describe("smc range", () => {
  it("zones", () => {
    let a = Smc.analyze(rangeSeries(100));
    near(a.rangeHigh, 110);
    near(a.rangeLow, 90);
    near(a.equilibrium, 100);
    near(a.rangePosition, 0.5);
    expect(a.zone).toBe("equilibrium");

    a = Smc.analyze(rangeSeries(108));
    near(a.rangePosition, 0.9);
    expect(a.zone).toBe("premium");
    a = Smc.analyze(rangeSeries(92));
    near(a.rangePosition, 0.1);
    expect(a.zone).toBe("discount");

    // The middle band runs from 45 % to 55 % with both ends in it.
    expect(Smc.analyze(rangeSeries(101)).zone).toBe("equilibrium");
    expect(Smc.analyze(rangeSeries(101.5)).zone).toBe("premium");
    expect(Smc.analyze(rangeSeries(99)).zone).toBe("equilibrium");
    expect(Smc.analyze(rangeSeries(98.5)).zone).toBe("discount");

    // A close outside the range puts the position outside 0..1.
    a = Smc.analyze(rangeSeries(120));
    near(a.rangeHigh, 110);
    near(a.rangePosition, 1.5);
    expect(a.zone).toBe("premium");
    a = Smc.analyze(rangeSeries(80));
    near(a.rangeLow, 90);
    near(a.rangePosition, -0.5);
    expect(a.zone).toBe("discount");
  });

  it("levels", () => {
    // The most recent swing of each kind, not the most extreme one.
    let candles = quiet(40);
    set(candles, 10, 100, 110, 99, 100);
    set(candles, 16, 100, 101, 90, 100);
    set(candles, 24, 100, 106, 99, 100);
    set(candles, 30, 100, 101, 94, 100);
    let a = Smc.analyze(candles);
    expect(a.swings.length).toBe(4);
    near(a.rangeHigh, 106);
    near(a.rangeLow, 94);
    near(a.equilibrium, 100);
    near(a.rangePosition, 0.5);

    // No swings at all: the highest high and the lowest low of the series.
    candles = quiet(40);
    set(candles, 38, 100, 104, 99, 100);
    set(candles, 39, 100, 103, 96, 103);
    a = Smc.analyze(candles);
    expect(a.swings).toEqual([]);
    near(a.rangeHigh, 104);
    near(a.rangeLow, 96);
    near(a.equilibrium, 100);
    near(a.rangePosition, 7.0 / 8);
    expect(a.zone).toBe("premium");

    // A market that never moved has a range of no width; that is the middle.
    candles = Array.from({ length: 40 }, (_, i) => bar(i, 100, 100, 100, 100));
    a = Smc.analyze(candles);
    expect(a.valid).toBe(true);
    near(a.rangeHigh, 100);
    near(a.rangeLow, 100);
    near(a.rangePosition, 0.5);
    expect(a.zone).toBe("equilibrium");
  });

  it("stays upright", () => {
    // A swing low of 110 above the old swing high of 105: the range is the
    // span between the two levels, lower one at the bottom.
    const candles = quiet(40);
    set(candles, 10, 100, 105, 99, 100);
    for (let i = 14; i < 40; ++i) {
      const close = 87 + i;
      set(candles, i, close, close + 1, close - 1, close);
    }
    set(candles, 30, 117, 118, 110, 117);
    const a = Smc.analyze(candles);
    expect(a.swings.length).toBe(2);
    swing(a.swings[0], 10, 105, true);
    swing(a.swings[1], 30, 110, false);
    near(a.rangeHigh, 110);
    near(a.rangeLow, 105);
    near(a.equilibrium, 107.5);
    near(a.rangePosition, (126.0 - 105) / 5);
    expect(a.zone).toBe("premium");
  });
});

// ----------------------------------------------------------------- validity

describe("smc validity", () => {
  it("needs thirty closed candles", () => {
    const tooFew = Smc.analyze(quiet(29));
    expect(tooFew.valid).toBe(false);
    expect(tooFew.reason).toBe("Need at least 30 closed candles, have 29.");
    expect(tooFew.trend).toBe("ranging");
    expect(tooFew.zone).toBe("");
    expect(tooFew.swings.length + tooFew.events.length + tooFew.orderBlocks.length + tooFew.gaps.length + tooFew.sweeps.length).toBe(0);

    const enough = Smc.analyze(quiet(30));
    expect(enough.valid).toBe(true);
    expect(enough.reason).toBe("");
    expect(enough.zone).toBe("equilibrium");

    // A forming candle does not count towards the thirty.
    expect(Smc.analyze([...quiet(29), forming(bar(29, 100, 101, 99, 100))]).valid).toBe(false);
    expect(Smc.analyze([...quiet(30), forming(bar(30, 100, 101, 99, 100))]).valid).toBe(true);
  });

  it("a forming candle is ignored", () => {
    let candles = quiet(41);
    set(candles, 10, 100, 105, 99, 100);
    set(candles, 39, 100, 101, 99, 100.5);
    set(candles, 40, 103, 107, 102, 106);
    candles[40] = forming(candles[40]);
    let a = Smc.analyze(candles);
    expect(a.valid).toBe(true);
    expect(a.events).toEqual([]);
    expect(a.gaps).toEqual([]);
    expect(a.trend).toBe("ranging");
    expect(a.swings.length).toBe(1);
    near(a.rangeHigh, 105);
    near(a.rangeLow, 99);
    near(a.rangePosition, 1.5 / 6); // from the close of candle 39, 100.5

    candles[40] = { ...candles[40], closed: true };
    a = Smc.analyze(candles);
    expect(a.events.length).toBe(1);
    event(a.events[0], 40, true, false, 105, 10);
    expect(a.gaps.length).toBe(1);
    zone(a.gaps[0], 39, true, 102, 101);
    expect(a.trend).toBe("bullish");
    near(a.rangePosition, 7.0 / 6);

    // Should a feed ever deliver two unclosed candles, neither is read.
    candles[40] = forming(candles[40]);
    candles.push(forming(bar(41, 106, 109, 105, 108)));
    a = Smc.analyze(candles);
    expect(a.valid).toBe(true);
    expect(a.events).toEqual([]);
    expect(a.gaps).toEqual([]);

    // A forming candle neither mitigates an order block nor fills a gap.
    candles = [...bullishBlockSeries(109), forming(bar(40, 110, 111, 100, 110))];
    a = Smc.analyze(candles);
    expect(a.orderBlocks.length).toBe(1);
    expect(a.orderBlocks[0].mitigated).toBe(false);
    expect(a.gaps.length).toBe(1);
    zone(a.gaps[0], 20, true, 109, 101);
    expect(a.gaps[0].filled).toBe(false);
    candles[40] = { ...candles[40], closed: true };
    a = Smc.analyze(candles);
    expect(a.orderBlocks.length).toBe(1);
    expect(a.orderBlocks[0].mitigated).toBe(true);
    expect(a.gaps.length).toBe(1);
    expect(a.gaps[0].filled).toBe(true);

    // Its extremes are not the range of a market without swings.
    candles = quiet(41);
    set(candles, 40, 100, 150, 50, 100);
    candles[40] = forming(candles[40]);
    a = Smc.analyze(candles);
    near(a.rangeHigh, 101);
    near(a.rangeLow, 99);
    candles[40] = { ...candles[40], closed: true };
    a = Smc.analyze(candles);
    near(a.rangeHigh, 150);
    near(a.rangeLow, 50);

    // A swing is not confirmed by a forming candle either.
    candles = quiet(41);
    set(candles, 37, 100, 105, 99, 100);
    candles[40] = forming(candles[40]);
    expect(Smc.analyze(candles).swings).toEqual([]);
    candles[40] = { ...candles[40], closed: true };
    expect(Smc.analyze(candles).swings.length).toBe(1);
  });
});

// --------------------------------------------------------------- robustness

describe("robustness", () => {
  it("empty and tiny", () => {
    const none: Candle[] = [];
    expect(Indicators.trueRange(none)).toEqual([]);
    expect(Indicators.atr(none)).toEqual([]);
    expect(Indicators.closes(none)).toEqual([]);
    const emptySummary = Indicators.summarize(none);
    expect(emptySummary.valid).toBe(false);
    expect(emptySummary.reason).not.toBe("");
    expect(Smc.swings(none)).toEqual([]);
    const emptyAnalysis = Smc.analyze(none);
    expect(emptyAnalysis.valid).toBe(false);
    expect(emptyAnalysis.reason).not.toBe("");

    const one = [bar(0, 10, 12, 9, 11)];
    series(Indicators.closes(one), 11);
    series(Indicators.trueRange(one), 3);
    series(Indicators.atr(one), NaN_);
    series(Indicators.atr(one, 1), 3);
    series(Indicators.sma([11], 20), NaN_);
    series(Indicators.ema([11], 20), NaN_);
    series(Indicators.rsi([11]), NaN_);
    series(Indicators.rsi([11], 1), NaN_);
    series(Indicators.macd([11]).histogram, NaN_);
    series(Indicators.bollinger([11]).upper, NaN_);
    expect(Indicators.summarize(one).valid).toBe(false);
    expect(Smc.swings(one)).toEqual([]);
    expect(Smc.swings(one, 1)).toEqual([]);
    expect(Smc.analyze(one).valid).toBe(false);

    // Nothing but forming candles is nothing at all.
    const unclosed = quiet(70).map(forming);
    expect(Indicators.summarize(unclosed).valid).toBe(false);
    expect(Smc.swings(unclosed)).toEqual([]);
    expect(Smc.analyze(unclosed).valid).toBe(false);

    // Periods and strengths at the ends of int.
    const some = [1, 2, 3, 4, 5];
    for (const extreme of [INT_MIN, INT_MAX]) {
      expect(allNaN(Indicators.sma(some, extreme))).toBe(true);
      expect(allNaN(Indicators.ema(some, extreme))).toBe(true);
      expect(allNaN(Indicators.rsi(some, extreme))).toBe(true);
      expect(allNaN(Indicators.macd(some, extreme, extreme, extreme).histogram)).toBe(true);
      expect(allNaN(Indicators.bollinger(some, extreme).upper)).toBe(true);
      expect(allNaN(Indicators.atr(quiet(5), extreme))).toBe(true);
      expect(Smc.swings(quiet(40), extreme)).toEqual([]);
      const a = Smc.analyze(quiet(40), extreme);
      expect(a.valid).toBe(true);
      expect(a.swings.length + a.events.length).toBe(0);
    }
  });
});

// ------------------------------------------------------------- random walk

// A fixed linear congruential generator (the Numerical Recipes constants):
// the same walk on every run and every machine, and the same as the desktop's.
function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 8) / 16777216.0; // in [0, 1)
  };
}

function randomWalk(count: number, seed: number): Candle[] {
  const random = lcg(seed);
  const candles: Candle[] = [];
  let price = 1000;
  for (let i = 0; i < count; ++i) {
    const open = price;
    const close = open + (random() - 0.5) * 20;
    const high = Math.max(open, close) + random() * 3;
    const low = Math.min(open, close) - random() * 3;
    candles.push(bar(i, open, high, low, close, 100 + random() * 900));
    price = close;
  }
  return candles;
}

const oneOf = (value: string, allowed: string[]) => allowed.includes(value);

// The swing rule again, written with the extremes of the two windows.
function isSwing(candles: Candle[], index: number, strength: number, high: boolean): boolean {
  if (index < strength || index + strength >= candles.length) return false;
  const before = candles.slice(index - strength, index);
  const after = candles.slice(index + 1, index + strength + 1);
  const at = candles[index];
  if (high) return at.high > Math.max(...before.map((c) => c.high)) && at.high >= Math.max(...after.map((c) => c.high));
  return at.low < Math.min(...before.map((c) => c.low)) && at.low <= Math.min(...after.map((c) => c.low));
}

// True when a close in [from, to) lies beyond 'level' on the breaking side.
function closedBeyond(candles: Candle[], from: number, to: number, level: number, high: boolean): boolean {
  for (let i = from; i < to; ++i) if (high ? candles[i].close > level : candles[i].close < level) return true;
  return false;
}

describe("random walk", () => {
  const walk = randomWalk(500, 20260);

  it("is the desktop's walk", () => {
    expect(walk.length).toBe(500);
  });

  it("indicators", () => {
    const size = walk.length;
    const prices = Indicators.closes(walk);
    // Each series: as long as the input, NaN up to its first index and finite from there on.
    const shaped = (values: number[], first: number) =>
      values.length === size && leadingNaNs(values) === first && finiteFrom(values, first);
    expect(shaped(prices, 0)).toBe(true);
    expect(shaped(Indicators.sma(prices, 20), 19)).toBe(true);
    expect(shaped(Indicators.ema(prices, 200), 199)).toBe(true);
    expect(shaped(Indicators.rsi(prices), 14)).toBe(true);
    const lines = Indicators.macd(prices);
    expect(shaped(lines.macd, 25)).toBe(true);
    expect(shaped(lines.signal, 33)).toBe(true);
    expect(shaped(lines.histogram, 33)).toBe(true);
    const bands = Indicators.bollinger(prices);
    expect(shaped(bands.middle, 19)).toBe(true);
    expect(shaped(bands.upper, 19)).toBe(true);
    expect(shaped(bands.lower, 19)).toBe(true);
    expect(shaped(Indicators.trueRange(walk), 0)).toBe(true);
    expect(shaped(Indicators.atr(walk), 13)).toBe(true);

    const s = Indicators.summarize(walk);
    expect(s.valid).toBe(true);
    for (const value of [s.price, s.ema20, s.ema50, s.ema200, s.rsi14, s.macd, s.macdSignal, s.macdHistogram,
      s.macdHistogramPrevious, s.bandUpper, s.bandMiddle, s.bandLower, s.bandPosition, s.bandWidthPct, s.atr14,
      s.atrPct, s.volume, s.volumeAverage20, s.volumeRatio, s.change24Pct])
      expect(Number.isFinite(value)).toBe(true);
    expect(s.price).toBe(walk[walk.length - 1].close);
    expect(s.volume).toBe(walk[walk.length - 1].volume);
    expect(s.rsi14 >= 0 && s.rsi14 <= 100).toBe(true);
    expect(s.bandLower < s.bandMiddle && s.bandMiddle < s.bandUpper).toBe(true);
    expect(s.atr14 > 0 && s.volumeAverage20 > 0).toBe(true);
    expect(oneOf(s.trend, ["bullish", "bearish", "mixed"])).toBe(true);
    expect(oneOf(s.momentum, ["overbought", "oversold", "neutral"])).toBe(true);
    expect(oneOf(s.macdState, ["rising", "falling", "flat"])).toBe(true);
    expect(oneOf(s.volumeState, ["high", "low", "normal"])).toBe(true);
  });

  it("structure", () => {
    const count = walk.length;
    const strength = 3;
    const a = Smc.analyze(walk);
    expect(a.valid).toBe(true);
    const inRange = (index: number) => index >= 0 && index < count;

    // A walk this long has some of everything.
    expect(a.swings.length > 0 && a.events.length > 0 && a.orderBlocks.length > 0 && a.gaps.length > 0 && a.sweeps.length > 0).toBe(true);

    // Swings: exactly the candles that pass the rule, in order.
    let expectedSwings = 0;
    for (let i = 0; i < count; ++i) expectedSwings += (isSwing(walk, i, strength, true) ? 1 : 0) + (isSwing(walk, i, strength, false) ? 1 : 0);
    expect(a.swings.length).toBe(expectedSwings);
    let previous = -1;
    for (const s of a.swings) {
      expect(inRange(s.index) && s.index >= previous).toBe(true);
      previous = s.index;
      expect(isSwing(walk, s.index, strength, s.high)).toBe(true);
      expect(s.price).toBe(s.high ? walk[s.index].high : walk[s.index].low);
      expect(s.time).toBe(walk[s.index].openTime);
    }

    // Events: the first close beyond a known swing, in order, each swing at
    // most once; a change of character exactly when the direction turns.
    previous = -1;
    let before: Smc.StructureEvent | null = null;
    for (const e of a.events) {
      expect(inRange(e.index) && inRange(e.swingIndex) && e.index >= previous).toBe(true);
      previous = e.index;
      expect(e.swingIndex + strength < e.index).toBe(true);
      expect(isSwing(walk, e.swingIndex, strength, e.bullish)).toBe(true);
      expect(e.level).toBe(e.bullish ? walk[e.swingIndex].high : walk[e.swingIndex].low);
      expect(e.time).toBe(walk[e.index].openTime);
      expect(closedBeyond(walk, e.index, e.index + 1, e.level, e.bullish)).toBe(true);
      expect(closedBeyond(walk, e.swingIndex + strength + 1, e.index, e.level, e.bullish)).toBe(false);
      expect(e.changeOfCharacter).toBe(before !== null && before.bullish !== e.bullish);
      before = e;
    }
    expect(a.trend).toBe(a.events[a.events.length - 1].bullish ? "bullish" : "bearish");

    // Order blocks: a candle of the other colour, its whole range.
    for (const block of a.orderBlocks) {
      expect(inRange(block.index)).toBe(true);
      const source = walk[block.index];
      expect(block.bullish ? source.close < source.open : source.close > source.open).toBe(true);
      expect(block.top).toBe(source.high);
      expect(block.bottom).toBe(source.low);
      expect(block.time).toBe(source.openTime);
    }

    // Gaps: exactly the three-candle imbalances of at least 0.05 %.
    let expectedGaps = 0;
    for (let i = 1; i + 1 < count; ++i) {
      const up = walk[i + 1].low - walk[i - 1].high;
      const down = walk[i - 1].low - walk[i + 1].high;
      if (Math.max(up, down) > 0 && Math.max(up, down) >= (walk[i].close * 0.05) / 100) ++expectedGaps;
    }
    expect(a.gaps.length).toBe(expectedGaps);
    for (const gap of a.gaps) {
      expect(gap.index >= 1 && gap.index + 1 < count).toBe(true);
      expect(gap.top > gap.bottom).toBe(true);
      expect(gap.top).toBe(gap.bullish ? walk[gap.index + 1].low : walk[gap.index - 1].low);
      expect(gap.bottom).toBe(gap.bullish ? walk[gap.index - 1].high : walk[gap.index + 1].high);
      expect(gap.time).toBe(walk[gap.index].openTime);
      let through = false;
      for (let i = gap.index + 2; i < count; ++i) through = through || (gap.bullish ? walk[i].low <= gap.bottom : walk[i].high >= gap.top);
      expect(gap.filled).toBe(through);
    }

    // Sweeps: a wick beyond the level of a swing that was known and had not
    // been closed through, and a close back inside.
    previous = -1;
    for (const s of a.sweeps) {
      expect(inRange(s.index) && s.index >= previous).toBe(true);
      previous = s.index;
      const source = walk[s.index];
      expect(s.time).toBe(source.openTime);
      expect(s.bullish ? source.low < s.level && source.close > s.level : source.high > s.level && source.close < s.level).toBe(true);
      const unbrokenSwing = a.swings.some(
        (w) => w.high !== s.bullish && w.price === s.level && w.index + strength < s.index
          && !closedBeyond(walk, w.index + strength + 1, s.index, s.level, w.high),
      );
      expect(unbrokenSwing).toBe(true);
    }

    for (const value of [a.rangeHigh, a.rangeLow, a.equilibrium, a.rangePosition]) expect(Number.isFinite(value)).toBe(true);
    expect(a.rangeHigh > a.rangeLow).toBe(true);
    near(a.equilibrium, (a.rangeHigh + a.rangeLow) / 2);
    near(a.rangePosition, (walk[walk.length - 1].close - a.rangeLow) / (a.rangeHigh - a.rangeLow));
    expect(oneOf(a.zone, ["premium", "discount", "equilibrium"])).toBe(true);

    // A forming candle at the end changes nothing, whatever it holds.
    const longer = [...walk, forming(bar(count, 5000, 9000, 1, 5000))];
    const same = Smc.analyze(longer);
    expect(same.swings.length).toBe(a.swings.length);
    expect(same.events.length).toBe(a.events.length);
    expect(same.orderBlocks.length).toBe(a.orderBlocks.length);
    expect(same.gaps.length).toBe(a.gaps.length);
    expect(same.sweeps.length).toBe(a.sweeps.length);
    expect(same.rangePosition).toBe(a.rangePosition);
    expect(Indicators.summarize(longer).price).toBe(walk[walk.length - 1].close);
  });
});
