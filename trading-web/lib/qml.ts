// SPDX-License-Identifier: GPL-3.0-or-later
// The Quasimodo level (QML), and the rule that an SBT setup is not traded when
// an opposite QML lies inside its entry zone (Settings → Strategy: "No trade at
// an opposite QML"; on by default). The rule is the website's own, beside the
// SBT engine (lib/sbt, the desktop's code, is unchanged).
//
// The pattern, on the swing highs and lows of the strategy's own candles:
//  - bearish QM: a high (the left shoulder), a low, a HIGHER high (the head)
//    and a LOWER low (below the first low). Its QML is the left shoulder's
//    high: a sell level;
//  - bullish QM: a low (the left shoulder), a high, a LOWER low (the head) and
//    a HIGHER high (above the first high). Its QML is the left shoulder's
//    low: a buy level.
// A QML counts from the candle its last swing is known on (the swing strength
// later) until a candle closes beyond its head (a bearish QM: above the head;
// a bullish one: below it).
//
// A BUY setup is not traded when a bearish QML (a sell level) lies inside its
// zone, and a SELL setup when a bullish QML (a buy level) does, if the QML is
// known and still standing when the entry candle opens.
import type { Candle } from "./market";

export interface Swing { index: number; time: number; price: number; high: boolean }

export interface Qml {
  bullish: boolean; // a buy level (bullish QM) or a sell level (bearish QM)
  level: number; // the left shoulder's high (bearish) or low (bullish)
  time: number; // the left shoulder's candle
  head: number; // the head's price: a close beyond it ends the QML
  headTime: number;
  known: number; // the index of the candle its last swing is known on
  ended: number; // the index of the candle that closed beyond the head (Infinity: still standing)
}

// Swing highs and lows of the candles before 'upTo': a candle whose high is
// above those of the 'k' candles before it and not below those of the 'k'
// after it (a low the other way round). Known 'k' candles later. A candle that
// is both (an outside candle) gives its high first when it closed down.
export function swings(c: readonly Candle[], k: number, upTo = c.length): Swing[] {
  const out: Swing[] = [];
  const n = Math.min(upTo, c.length);
  for (let i = k; i + k < n; i++) {
    let high = true, low = true;
    for (let j = i - k; j < i; j++) {
      if (!(c[i].high > c[j].high)) high = false;
      if (!(c[i].low < c[j].low)) low = false;
    }
    for (let j = i + 1; j <= i + k; j++) {
      if (c[j].high > c[i].high) high = false;
      if (c[j].low < c[i].low) low = false;
    }
    const h: Swing = { index: i, time: c[i].openTime, price: c[i].high, high: true };
    const l: Swing = { index: i, time: c[i].openTime, price: c[i].low, high: false };
    if (high && low) out.push(...(c[i].close < c[i].open ? [h, l] : [l, h]));
    else if (high) out.push(h);
    else if (low) out.push(l);
  }
  return out;
}

// Highs and lows in turn: of two highs (lows) in a row the higher (lower).
export function alternate(list: readonly Swing[]): Swing[] {
  const out: Swing[] = [];
  for (const s of list) {
    const last = out[out.length - 1];
    if (last && last.high === s.high) {
      if (s.high ? s.price > last.price : s.price < last.price) out[out.length - 1] = s;
    } else out.push(s);
  }
  return out;
}

// Every QM in the candles before 'upTo', on swings of strength 'k'.
export function findQmls(c: readonly Candle[], k: number, upTo = c.length): Qml[] {
  const n = Math.min(upTo, c.length);
  const alt = alternate(swings(c, k, n));
  const out: Qml[] = [];
  for (let i = 0; i + 3 < alt.length; i++) {
    const [a, b, h, d] = [alt[i], alt[i + 1], alt[i + 2], alt[i + 3]];
    const bearish = a.high && !b.high && h.high && !d.high && h.price > a.price && d.price < b.price;
    const bullish = !a.high && b.high && !h.high && d.high && h.price < a.price && d.price > b.price;
    if (!bearish && !bullish) continue;
    let ended = Infinity;
    for (let j = d.index + 1; j < n; j++) {
      if (bearish ? c[j].close > h.price : c[j].close < h.price) { ended = j; break; }
    }
    out.push({ bullish, level: a.price, time: a.time, head: h.price, headTime: h.time, known: d.index + k, ended });
  }
  return out;
}

// The opposite QML inside a setup's zone when its entry candle opens (the
// newest of them), or null. Only candles before the entry candle count.
export function blockingQml(c: readonly Candle[], k: number,
                            s: { direction: "bullish" | "bearish"; zoneTop: number; zoneBottom: number; entryTime: number }): Qml | null {
  let upTo = c.findIndex((x) => x.openTime >= s.entryTime);
  if (upTo < 0) upTo = c.length;
  const top = Math.max(s.zoneTop, s.zoneBottom), bottom = Math.min(s.zoneTop, s.zoneBottom);
  if (!(top > 0)) return null;
  let found: Qml | null = null;
  for (const q of findQmls(c, k, upTo)) {
    if (q.bullish === (s.direction === "bullish")) continue; // the same side: no conflict
    if (!(q.known < upTo) || q.ended < upTo) continue; // not known yet, or ended before the entry
    if (q.level < bottom || q.level > top) continue;
    if (!found || q.time > found.time) found = q;
  }
  return found;
}

// A setup's Level 2 (the higher low of a buy, the lower high of a sell) broken
// before the entry: two candles in a row, both of the other side, both closing
// beyond Level 2, after the break of structure and before the entry candle.
// This is the engine's two-candle shift (Settings → Strategy) applied as a
// pre-entry guard, so a model that arms fresh on a test AFTER the break — when
// it was not a pending setup for the engine to invalidate, and the opposite
// QML has not been confirmed yet — is still not traded into a broken structure.
export function level2BrokenBefore(c: readonly Candle[],
    s: { direction: "bullish" | "bearish"; level2: number; bosTime: number; entryTime: number }): boolean {
  if (!(s.level2 > 0)) return false;
  const bull = s.direction === "bullish";
  const against = (x: Candle) => bull ? (x.close < x.open && x.close < s.level2) : (x.close > x.open && x.close > s.level2);
  for (let i = 1; i < c.length; i++) {
    if (c[i].openTime >= s.entryTime) break; // only candles before the entry candle
    if (c[i - 1].openTime <= s.bosTime) continue; // both candles after the break of structure
    if (against(c[i - 1]) && against(c[i])) return true;
  }
  return false;
}

// What the log and the panel say.
export function qmlText(q: Qml, setupBullish: boolean, price: (x: number) => string, clock: (ms: number) => string): string {
  return `a ${q.bullish ? "bullish QML (a buy level)" : "bearish QML (a sell level)"} at ${price(q.level)} (left shoulder ${clock(q.time)}, `
    + `head ${price(q.head)}) lies inside the zone, against this ${setupBullish ? "buy" : "sell"}`;
}
