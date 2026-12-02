// SPDX-License-Identifier: GPL-3.0-or-later
// The "SMC Patterns" skill (port of applications/trading/skills/smc): market
// structure read in the "smart money concepts" vocabulary: swing points,
// breaks of structure, order blocks, fair value gaps and liquidity sweeps.
// These are mechanical definitions applied to past candles; they describe
// what price did, they do not say what it will do. Only CLOSED candles are
// read (a forming last candle is ignored). Indexes refer to positions in the
// series that was passed in.

import type { Candle } from "@/lib/market/types";

const MINIMUM_CANDLES = 30;

// A swing high is a candle whose high is strictly above the highs of the
// 'strength' candles before it and at or above the highs of the 'strength'
// candles after it; a swing low mirrors that with lows. A swing is only known
// once 'strength' closed candles follow it.
export interface Swing {
  index: number;
  time: number;
  price: number;
  high: boolean;
}

export type Trend = "ranging" | "bullish" | "bearish";

// A close beyond the most recent unbroken swing: above a swing high (bullish)
// or below a swing low (bearish). It is a "BOS" (break of structure) when it
// continues the trend in force at that moment, or when no trend was set yet,
// and a "CHoCH" (change of character) when it goes against it. Each swing can
// be broken once. After an event the trend is the direction of the break.
export interface StructureEvent {
  index: number; // the candle that closed beyond the level
  time: number;
  bullish: boolean;
  changeOfCharacter: boolean; // false: BOS
  level: number; // the swing price that was broken
  swingIndex: number; // where that swing was
}

// The last opposite-coloured candle before the move that produced a structure
// event: for a bullish event the last bearish candle (close < open) between
// the broken swing and the breaking candle, for a bearish event the last
// bullish candle. The zone is that candle's full range (low..high).
// 'mitigated' is true once a later closed candle traded back into the zone.
export interface OrderBlock {
  index: number;
  time: number;
  bullish: boolean;
  top: number;
  bottom: number;
  mitigated: boolean;
}

// A three-candle imbalance. Bullish: the low of candle i+1 is above the high
// of candle i-1 (the gap is between them, created by candle i). Bearish: the
// high of candle i+1 is below the low of candle i-1. 'index' is i. Gaps
// smaller than minGapPct of the middle candle's close are ignored. 'filled' is
// true once a later closed candle traded through the whole gap.
export interface FairValueGap {
  index: number;
  time: number;
  bullish: boolean;
  top: number;
  bottom: number;
  filled: boolean;
}

// A candle that traded beyond a prior unbroken swing but closed back inside:
// its low went below a swing low and it closed above it (bullish: sell-side
// liquidity taken), or its high went above a swing high and it closed below
// it (bearish). The swing stays unbroken.
export interface Sweep {
  index: number;
  time: number;
  bullish: boolean;
  level: number;
}

export interface Analysis {
  valid: boolean; // false with fewer than 30 closed candles
  reason: string;
  // How many closed candles were read. The newest one has index
  // closedCandles - 1, so a finding at 'index' is closedCandles - 1 - index
  // candles old (see age()).
  closedCandles: number;
  trend: Trend;
  swings: Swing[];
  events: StructureEvent[];
  orderBlocks: OrderBlock[];
  gaps: FairValueGap[];
  sweeps: Sweep[];
  // The dealing range: the most recent swing high and swing low. With no
  // swing of a kind yet, the highest high / lowest low of the series.
  rangeHigh: number;
  rangeLow: number;
  equilibrium: number; // midpoint of the range
  // Where the last close sits in the range: "premium" (upper half, above
  // 55 %), "discount" (below 45 %), otherwise "equilibrium".
  zone: string;
  rangePosition: number; // 0 = at rangeLow, 1 = at rangeHigh; may leave 0..1
}

// The candles to read: everything but a forming tail.
function closedCount(candles: readonly Candle[]): number {
  let count = candles.length;
  while (count > 0 && !candles[count - 1].closed) --count;
  return count;
}

// How far 'price' lies beyond 'level' in the direction that takes out a swing
// of that kind: above a swing high, below a swing low. Positive means beyond.
function beyond(price: number, level: number, high: boolean): number {
  return high ? price - level : level - price;
}

// Reads one candle against the swings of one kind that are known and unbroken
// ('open', positions in out.swings, oldest first).
function readCandle(candle: Candle, index: number, high: boolean, open: number[], out: Analysis): void {
  if (open.length > 0) {
    const recent = out.swings[open[open.length - 1]];
    if (beyond(candle.close, recent.price, high) > 0) {
      const direction: Trend = high ? "bullish" : "bearish";
      out.events.push({
        index,
        time: candle.openTime,
        bullish: high,
        changeOfCharacter: out.trend !== "ranging" && out.trend !== direction,
        level: recent.price,
        swingIndex: recent.index,
      });
      out.trend = direction;
    }
  }

  const extreme = high ? candle.high : candle.low;
  // Newest first: the sweeps of one candle are listed from the most recent
  // swing back, and erasing does not disturb the positions still to visit.
  for (let i = open.length; i-- > 0; ) {
    const level = out.swings[open[i]].price;
    const closedBeyond = beyond(candle.close, level, high);
    if (closedBeyond > 0) {
      // A close beyond a level takes the swing out whether or not it was the
      // most recent one and gave the event: each swing can be broken once.
      open.splice(i, 1);
    } else if (closedBeyond < 0 && beyond(extreme, level, high) > 0) {
      out.sweeps.push({ index, time: candle.openTime, bullish: !high, level }); // taking the lows is the bullish sweep
    }
  }
}

function findStructure(candles: readonly Candle[], count: number, strength: number, out: Analysis): void {
  const openHighs: number[] = [];
  const openLows: number[] = [];
  let next = 0;
  for (let i = 0; i < count; ++i) {
    // A swing is known once 'strength' closed candles follow it, so the first
    // candle that can act on it is the one after those.
    while (next < out.swings.length && out.swings[next].index + strength < i) {
      (out.swings[next].high ? openHighs : openLows).push(next);
      ++next;
    }
    readCandle(candles[i], i, true, openHighs, out);
    readCandle(candles[i], i, false, openLows, out);
  }
}

function findOrderBlocks(candles: readonly Candle[], count: number, out: Analysis): void {
  for (const event of out.events) {
    // Backwards from the candle before the break (the break is the move
    // itself) down to the swing candle, which can be the opposite candle the
    // whole move started from.
    for (let i = event.index - 1; i >= event.swingIndex; --i) {
      const candle = candles[i];
      const opposite = event.bullish ? candle.close < candle.open : candle.close > candle.open;
      if (!opposite) continue;
      // Two breaks in one run lead back to the same candle; it is still one zone.
      if (!out.orderBlocks.some((block) => block.index === i)) {
        const block: OrderBlock = {
          index: i, time: candle.openTime, bullish: event.bullish, top: candle.high, bottom: candle.low, mitigated: false,
        };
        // "Later" counts from the break: the candles between the block and the
        // break are price leaving the zone.
        for (let j = event.index + 1; j < count && !block.mitigated; ++j)
          block.mitigated = candles[j].low <= block.top && candles[j].high >= block.bottom;
        out.orderBlocks.push(block);
      }
      break;
    }
  }
}

function findGaps(candles: readonly Candle[], count: number, minGapPct: number): FairValueGap[] {
  const out: FairValueGap[] = [];
  for (let i = 1; i + 1 < count; ++i) {
    const before = candles[i - 1];
    const after = candles[i + 1];
    const bullish = after.low > before.high;
    const bearish = after.high < before.low;
    if (!bullish && !bearish) continue;

    const gap: FairValueGap = {
      index: i,
      time: candles[i].openTime,
      bullish,
      top: bullish ? after.low : before.low,
      bottom: bullish ? before.high : after.high,
      filled: false,
    };
    if (gap.top - gap.bottom < (candles[i].close * minGapPct) / 100.0) continue;

    // Price leaves a bullish gap upwards and a bearish one downwards, so it
    // has traded through the whole gap once it reaches the far edge.
    for (let j = i + 2; j < count && !gap.filled; ++j)
      gap.filled = bullish ? candles[j].low <= gap.bottom : candles[j].high >= gap.top;
    out.push(gap);
  }
  return out;
}

function setRange(candles: readonly Candle[], count: number, out: Analysis): void {
  // Without a swing of a kind the whole series is the range on that side.
  let high = candles[0].high;
  let low = candles[0].low;
  for (let i = 1; i < count; ++i) {
    high = Math.max(high, candles[i].high);
    low = Math.min(low, candles[i].low);
  }
  let haveHigh = false;
  let haveLow = false;
  for (let s = out.swings.length - 1; s >= 0 && !(haveHigh && haveLow); --s) {
    const swing = out.swings[s];
    if (swing.high && !haveHigh) {
      high = swing.price;
      haveHigh = true;
    } else if (!swing.high && !haveLow) {
      low = swing.price;
      haveLow = true;
    }
  }

  // A newer swing low can stand above the last swing high in a rally; the
  // range is still the span between the two levels, ordered.
  out.rangeHigh = Math.max(high, low);
  out.rangeLow = Math.min(high, low);
  out.equilibrium = (out.rangeHigh + out.rangeLow) / 2.0;

  const width = out.rangeHigh - out.rangeLow;
  // A range with no width has no upper or lower half: call it the middle.
  out.rangePosition = width > 0 ? (candles[count - 1].close - out.rangeLow) / width : 0.5;
  if (out.rangePosition > 0.55) out.zone = "premium";
  else if (out.rangePosition < 0.45) out.zone = "discount";
  else out.zone = "equilibrium";
}

export function swings(candles: readonly Candle[], strength = 3): Swing[] {
  const out: Swing[] = [];
  // With no neighbours to compare against every candle would be a swing:
  // a strength below 1 finds none.
  if (strength < 1) return out;

  const count = closedCount(candles);
  for (let i = strength; i < count - strength; ++i) {
    const candle = candles[i];
    let isHigh = true;
    let isLow = true;
    for (let k = 1; k <= strength; ++k) {
      const before = candles[i - k];
      const after = candles[i + k];
      // Strict on the left, loose on the right: of several equal highs (or
      // lows) in a row only the first is the swing.
      isHigh = isHigh && before.high < candle.high && after.high <= candle.high;
      isLow = isLow && before.low > candle.low && after.low >= candle.low;
    }
    if (isHigh) out.push({ index: i, time: candle.openTime, price: candle.high, high: true });
    if (isLow) out.push({ index: i, time: candle.openTime, price: candle.low, high: false });
  }
  return out;
}

export function analyze(candles: readonly Candle[], swingStrength = 3, minGapPct = 0.05): Analysis {
  const out: Analysis = {
    valid: false, reason: "", closedCandles: 0, trend: "ranging", swings: [], events: [], orderBlocks: [], gaps: [],
    sweeps: [], rangeHigh: 0, rangeLow: 0, equilibrium: 0, zone: "", rangePosition: 0,
  };
  const count = closedCount(candles);
  if (count < MINIMUM_CANDLES) {
    out.reason = `Need at least ${MINIMUM_CANDLES} closed candles, have ${count}.`;
    return out;
  }
  out.valid = true;
  out.closedCandles = count;
  out.swings = swings(candles, swingStrength);
  findStructure(candles, count, swingStrength, out);
  findOrderBlocks(candles, count, out);
  out.gaps = findGaps(candles, count, minGapPct);
  setRange(candles, count, out);
  return out;
}

// Closed candles since the one at 'index': 0 for the newest closed candle.
export function age(analysis: Analysis, index: number): number {
  return analysis.closedCandles - 1 - index;
}

// Sweeps on the newest 'candles' closed candles. On a real market wicks
// through old levels are common, so only fresh ones say anything.
export function recentSweeps(analysis: Analysis, candles: number): { total: number; bullish: number; bearish: number } {
  let bullish = 0;
  let bearish = 0;
  // Sweeps are in candle order, so the fresh ones are at the end.
  for (let s = analysis.sweeps.length - 1; s >= 0 && age(analysis, analysis.sweeps[s].index) < candles; --s) {
    if (analysis.sweeps[s].bullish) ++bullish;
    else ++bearish;
  }
  return { total: bullish + bearish, bullish, bearish };
}
