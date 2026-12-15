// SPDX-License-Identifier: GPL-3.0-or-later
// The QML model (Structure Base Trading: breaker block and Fibonacci retest),
// an account's own strategy (Settings → Strategy: "QML model"), beside the SBT
// models and without any of their conditions.
//
// Bearish rules (the bullish ones are the mirror image):
//  1. confirm an up-trend with a break above a swing high: a candle closes
//     above the swing high before the left shoulder (or above the shoulder);
//  2. wait for a close below the last higher low (the MSS, market structure
//     shift): the low the highest high (the head) was made from;
//  3. find the breaker inside the 50 – 61.8 % retracement: the breaker block
//     (the last up-move's origin, the last down-close candle at that higher
//     low) has to overlap the Fib zone, 0.5 – 0.618 of the move from the head
//     down to the impulse low (the lowest low since the head, until the
//     pullback reaches the zone);
//  4. sell at the next open after a bearish close below the zone: the pullback
//     reaches the breaker / Fib zone, then a down candle closes below it;
//  5. stop above the highest high (the head), plus the stop buffer in ATRs;
//     target the impulse low.
// A close above the head ends the setup, as does waiting longer than the
// limit. The QML (Quasimodo level, the left shoulder) is kept with the setup
// and named in the log. Only closed candles decide.
//
// All of it on the EXTERNAL structure, as the SBT engine reads it: a leg's
// high is a point only once a real pullback followed it (a candle closes below
// the low of the candle that made the high, and the pullback reaches
// 'depthAtr' ATRs, Settings → minimum correction); a new high before that
// moves the point on (the leg goes on). The swings inside a leg (internal
// structure) are never a higher low, a shoulder, a head or a swing high.
import type { Candle } from "./market";
import type { Swing } from "./qml";
import type { QmlDraw } from "./view";

export interface QmlZone { kind: "breaker" | "qml" | "double"; top: number; bottom: number; time: number }

export interface QmlSetup {
  id: string;
  bullish: boolean; // a buy (the mirror: a shift up after a down-trend)
  head: number; // the highest high before the shift (a buy: the lowest low): the stop is beyond it
  headTime: number;
  shiftLevel: number; // the higher low closed below (a buy: the lower high closed above)
  shiftLevelTime: number;
  shiftTime: number; // the candle that closed beyond it (the MSS)
  qml: number; // the Quasimodo level: the left shoulder's high (a buy: low)
  zones: QmlZone[]; // the breaker block, and the QML for the chart and the log
  status: "waiting" | "entered" | "invalidated" | "expired";
  touched: boolean; // the pullback reached the breaker / Fib zone
  extreme: number; // the impulse low since the head (a buy: high): the target
  golden: { top: number; bottom: number } | null; // the 50 – 61.8 % retracement
  aligned: { top: number; bottom: number; kinds: QmlZone["kind"][] } | null; // the breaker inside it
  triggerTime: number; // the candle that closed beyond the zone after the touch (0: none yet)
  entryTime: number; // the next candle: the entry (0: none yet)
  entry: number; // its open, when it has one
  stop: number;
  target: number;
  note: string;
}

export interface QmlOptions {
  k: number; // swing strength (no longer used: the points are the external structure)
  depthAtr?: number; // a real pullback reaches this many ATRs (1: the SBT minimum correction)
  bufferAtr: number; // the stop beyond the head, in ATRs
  maxWait: number; // candles the setup waits after the shift
  golden?: [number, number]; // the Fib zone (0.5, 0.618)
  step: number; // the candle's length in ms (for the next candle's time)
}

// The ATR as the SBT engine keeps it (the plain average of the first 14, then Wilder's), at every candle.
export function atrSeries(c: readonly Candle[], period = 14): number[] {
  const out: number[] = [];
  let atr = 0;
  for (let i = 0; i < c.length; i++) {
    let tr = c[i].high - c[i].low;
    if (i > 0) tr = Math.max(tr, Math.abs(c[i].high - c[i - 1].close), Math.abs(c[i].low - c[i - 1].close));
    atr = i < period ? atr + (tr - atr) / (i + 1) : (atr * (period - 1) + tr) / period;
    out.push(atr);
  }
  return out;
}

// The external structure: the top (bottom) of each leg, once a real pullback
// followed it: a candle closes beyond the far side of the candle that made the
// extreme (a high: below its low) and the pullback reaches 'depthAtr' ATRs (at
// the extreme). Highs and lows in turn; a new extreme before the next point is
// real moves the point on. Only candles before 'upTo'.
export function externalSwings(c: readonly Candle[], upTo: number, depthAtr: number, atr: readonly number[]): Swing[] {
  const out: Swing[] = [];
  const n = Math.min(upTo, c.length);
  const point = (i: number, high: boolean): Swing => ({ index: i, time: c[i].openTime, price: high ? c[i].high : c[i].low, high });
  let last: "high" | "low" | null = null;
  let hi = 0, lo = 0; // the leg's highest high and lowest low
  let loAfterHi = -1, hiAfterLo = -1; // the lowest low after 'hi', the highest high after 'lo'
  const lowestAfter = (from: number, to: number) => { let k = -1; for (let i = from; i <= to; i++) if (k < 0 || c[i].low < c[k].low) k = i; return k; };
  const highestAfter = (from: number, to: number) => { let k = -1; for (let i = from; i <= to; i++) if (k < 0 || c[i].high > c[k].high) k = i; return k; };
  for (let i = 1; i < n; i++) {
    const x = c[i];
    const top = out[out.length - 1];
    // The leg goes on beyond its last point: the point moves with it.
    if (last === "high" && x.high > top.price) { out[out.length - 1] = point(i, true); hi = i; lo = i; loAfterHi = -1; hiAfterLo = -1; continue; }
    if (last === "low" && x.low < top.price) { out[out.length - 1] = point(i, false); lo = i; hi = i; loAfterHi = -1; hiAfterLo = -1; continue; }
    if (x.high > c[hi].high) { hi = i; loAfterHi = -1; } else if (loAfterHi < 0 || x.low < c[loAfterHi].low) loAfterHi = i;
    if (x.low < c[lo].low) { lo = i; hiAfterLo = -1; } else if (hiAfterLo < 0 || x.high > c[hiAfterLo].high) hiAfterLo = i;
    const highOk = last !== "high" && loAfterHi >= 0 && x.close < c[hi].low && c[hi].high - c[loAfterHi].low >= depthAtr * atr[hi];
    const lowOk = last !== "low" && hiAfterLo >= 0 && x.close > c[lo].high && c[hiAfterLo].high - c[lo].low >= depthAtr * atr[lo];
    if (highOk && (!lowOk || hi < lo)) {
      out.push(point(hi, true));
      last = "high";
      lo = loAfterHi; // the leg down so far
      hiAfterLo = lo < i ? highestAfter(lo + 1, i) : -1;
    } else if (lowOk) {
      out.push(point(lo, false));
      last = "low";
      hi = hiAfterLo; // the leg up so far
      loAfterHi = hi < i ? lowestAfter(hi + 1, i) : -1;
    }
  }
  return out;
}

function overlap(z: { top: number; bottom: number }, g: { top: number; bottom: number }): { top: number; bottom: number } | null {
  const bottom = Math.max(z.bottom, g.bottom), top = Math.min(z.top, g.top);
  return bottom <= top ? { top, bottom } : null;
}

// Every QML setup in the candles, the oldest first.
export function findQmlSetups(c: readonly Candle[], o: QmlOptions): QmlSetup[] {
  const n = c.length;
  const closedN = n && c[n - 1].closed === false ? n - 1 : n; // the forming candle decides nothing
  if (closedN < 2 * o.k + 4) return [];
  const atr = atrSeries(c);
  const alt = externalSwings(c, closedN, o.depthAtr ?? 1, atr);
  const [gLow, gHigh] = o.golden ?? [0.5, 0.618];
  const out: QmlSetup[] = [];
  const seen = new Set<string>();
  const closesBeyond = (from: number, to: number, level: number, up: boolean) => {
    for (let i = Math.max(0, from); i <= to && i < closedN; i++) if (up ? c[i].close > level : c[i].close < level) return true;
    return false;
  };

  for (let j = 2; j < alt.length; j++) {
    const pivot = alt[j]; // a sell: the higher low; a buy: the lower high
    const before = alt[j - 1]; // a sell: the left shoulder (the swing high before it)
    const older = alt[j - 2]; // a sell: the low before that
    const bull = pivot.high; // a lower high broken upwards: a buy
    if (bull ? !(pivot.price < older.price) : !(pivot.price > older.price)) continue; // a lower high / a higher low
    // 2. The MSS: the first close beyond the pivot.
    let shift = -1;
    for (let i = pivot.index + 1; i < closedN && i - pivot.index <= o.maxWait; i++) {
      if (bull ? c[i].close > pivot.price : c[i].close < pivot.price) { shift = i; break; }
    }
    if (shift < 0) continue;
    // The head: the extreme between the pivot and the shift, beyond the shoulder.
    let head = bull ? Infinity : -Infinity, headIdx = -1;
    for (let i = pivot.index + 1; i < shift; i++) {
      const v = bull ? c[i].low : c[i].high;
      if (bull ? v < head : v > head) { head = v; headIdx = i; }
    }
    if (headIdx < 0 || (bull ? !(head < before.price) : !(head > before.price))) continue;
    // The MSS is measured from the last higher low (a buy: lower high) the head
    // was made from: a newer one before the head is the structure instead. A low
    // after the head (the dip of a double top) is not.
    if (alt.some((s) => s.high === pivot.high && s.index > pivot.index && s.index < headIdx && (bull ? s.price < pivot.price : s.price > pivot.price))) continue;
    // 1. The trend confirmed by a break of structure: a close beyond the swing
    // high (a buy: low) before the shoulder, or beyond the shoulder itself.
    const prior = alt[j - 3];
    const bos = (prior && closesBeyond(older.index + 1, before.index, prior.price, !bull)) || closesBeyond(pivot.index + 1, headIdx, before.price, !bull);
    if (!bos) continue;
    const key = `${bull ? "b" : "s"}|${shift}`;
    if (seen.has(key)) continue;
    seen.add(key);

    // ---- the breaker block and the QML ---------------------------------------------
    let breaker: QmlZone | null = null;
    // The last down-close candle (a buy: up-close) at the pivot: the origin of the move to the head.
    for (let i = pivot.index; i >= Math.max(0, pivot.index - 10); i--) {
      if (bull ? c[i].close > c[i].open : c[i].close < c[i].open) {
        breaker = { kind: "breaker", top: c[i].high, bottom: c[i].low, time: c[i].openTime };
        break;
      }
    }
    if (!breaker) continue;
    const zones: QmlZone[] = [breaker, { kind: "qml", top: c[before.index].high, bottom: c[before.index].low, time: c[before.index].openTime }];

    const q: QmlSetup = {
      id: `qml:${bull ? "bullish" : "bearish"}:${c[headIdx].openTime}:${c[shift].openTime}`, bullish: bull,
      head, headTime: c[headIdx].openTime, shiftLevel: pivot.price, shiftLevelTime: pivot.time, shiftTime: c[shift].openTime,
      qml: before.price, zones, status: "waiting", touched: false, extreme: 0, golden: null, aligned: null,
      triggerTime: 0, entryTime: 0, entry: 0, stop: 0, target: 0, note: "",
    };
    // ---- after the shift: the pullback into the breaker inside the Fib zone ----------
    let extreme = bull ? -Infinity : Infinity;
    for (let i = headIdx; i <= shift; i++) extreme = bull ? Math.max(extreme, c[i].high) : Math.min(extreme, c[i].low);
    let zone: { top: number; bottom: number } | null = null;
    for (let i = shift + 1; i < closedN; i++) {
      const x = c[i];
      if (bull ? x.close < head : x.close > head) { q.status = "invalidated"; q.note = `a candle closed ${bull ? "below the lowest low" : "above the highest high"}`; break; }
      if (i - shift > o.maxWait) { q.status = "expired"; q.note = "no entry in time"; break; }
      if (!q.touched) {
        // The impulse runs on until the pullback reaches the zone; the Fib is redrawn with it.
        extreme = bull ? Math.max(extreme, x.high) : Math.min(extreme, x.low);
        const range = Math.abs(extreme - head);
        q.golden = bull ? { bottom: extreme - gHigh * range, top: extreme - gLow * range } : { bottom: extreme + gLow * range, top: extreme + gHigh * range };
        zone = overlap(breaker, q.golden);
        q.aligned = zone ? { ...zone, kinds: ["breaker"] } : null;
        q.extreme = extreme;
        if (!zone) continue; // 3. the breaker is not inside the 50 – 61.8 % retracement (yet)
        // The pullback reaches the zone: from here the zone and the impulse stay as they are.
        if (bull ? x.low <= zone.top : x.high >= zone.bottom) q.touched = true;
        else continue;
      }
      // 4. A close back out of the zone, the trade's way: a bearish close below it (a buy: bullish above).
      const out = bull ? x.close > x.open && x.close > zone!.top : x.close < x.open && x.close < zone!.bottom;
      if (!out) continue;
      // 5. Stop beyond the head, plus the buffer; target the impulse extreme.
      const buffer = o.bufferAtr * atr[i];
      q.stop = bull ? head - buffer : head + buffer;
      q.target = extreme;
      q.triggerTime = x.openTime;
      q.entryTime = i + 1 < n ? c[i + 1].openTime : x.openTime + o.step;
      q.entry = i + 1 < n ? c[i + 1].open : 0;
      if (bull ? !(q.target > x.close && q.stop < x.close) : !(q.target < x.close && q.stop > x.close)) {
        q.status = "invalidated";
        q.note = "the close was already past the impulse extreme (no room to the target)";
        break;
      }
      q.status = "entered";
      break;
    }
    out.push(q);
  }
  return out.sort((a, b) => a.shiftTime - b.shiftTime);
}

// A setup as the chart draws it.
export function qmlDraw(q: QmlSetup): QmlDraw {
  const breaker = q.zones.find((z) => z.kind === "breaker") ?? null;
  const shoulder = q.zones.find((z) => z.kind === "qml");
  return {
    bullish: q.bullish, head: q.head, headTime: q.headTime, shiftLevel: q.shiftLevel, shiftLevelTime: q.shiftLevelTime, shiftTime: q.shiftTime,
    qml: q.qml, qmlTime: shoulder?.time ?? q.headTime, breaker: breaker ? { top: breaker.top, bottom: breaker.bottom, time: breaker.time } : null,
    golden: q.golden, target: q.target > 0 ? q.target : q.extreme, status: q.status,
  };
}

// The setup's name for the log: "breaker block".
export function alignedName(kinds: readonly QmlZone["kind"][]): string {
  const name = { breaker: "breaker block", qml: "QML", double: "double top/bottom" } as const;
  return [...new Set(kinds)].map((k) => name[k]).join(" + ");
}
