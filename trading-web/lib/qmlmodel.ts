// SPDX-License-Identifier: GPL-3.0-or-later
// The QML model: an account's own strategy (Settings → Strategy: "QML model"),
// beside the SBT models and without any of their conditions.
//
// A sell (a buy is the mirror image):
//  1. the momentum structure shift: in an up-trend (a higher low after a
//     higher high), a candle closes below the last higher low;
//  2. its zones, from the structure before the shift:
//     - the breaker block: the last down-close candle at that higher low,
//     - the QML: the left shoulder, the swing high before that higher low
//       (the top went above it: the head),
//     - a double top: two swing highs of the top within half an ATR;
//  3. the Fib golden zone: 0.5 – 0.618 of the move from the top down to the
//     lowest low since the shift (redrawn while the price makes new lows);
//  4. aligned: the golden zone overlaps at least one of the three zones;
//  5. the entry: a correction candle (an up candle) closes inside the aligned
//     zone; the trade opens at the very next candle's open;
//  6. the stop: beyond the far edge of the zone(s) that met the golden zone
//     (a sell: above the highest top of those breaker blocks / QMLs / double
//     tops, not of the overlap, whose edge is only a Fib level), plus the stop
//     buffer in ATRs; the target: the lowest low since the shift (the nearest
//     lower low);
//  7. a close above the top ends it; so does waiting longer than the limit.
// Only closed candles decide. Swings are those of lib/qml.ts (a candle beyond
// the 'k' candles on each side), highs and lows in turn.
import type { Candle } from "./market";
import { alternate, swings, type Swing } from "./qml";

export interface QmlZone { kind: "breaker" | "qml" | "double"; top: number; bottom: number; time: number }

export interface QmlSetup {
  id: string;
  bullish: boolean; // a buy (the mirror: a shift up after a down-trend)
  head: number; // the top before the shift (a buy: the bottom)
  headTime: number;
  shiftLevel: number; // the higher low closed below (a buy: the lower high closed above)
  shiftLevelTime: number;
  shiftTime: number; // the candle that closed beyond it
  zones: QmlZone[];
  status: "waiting" | "entered" | "invalidated" | "expired";
  extreme: number; // the lowest low since the shift (a buy: the highest high): the target
  golden: { top: number; bottom: number } | null;
  aligned: { top: number; bottom: number; kinds: QmlZone["kind"][] } | null;
  triggerTime: number; // the correction candle that closed in the aligned zone (0: none yet)
  entryTime: number; // the next candle: the entry (0: none yet)
  entry: number; // its open, when it has one
  stop: number;
  target: number;
  note: string;
}

export interface QmlOptions {
  k: number; // swing strength
  bufferAtr: number; // the stop beyond the zone, in ATRs
  maxWait: number; // candles the setup waits after the shift
  golden?: [number, number]; // the Fib golden zone (0.5, 0.618)
  doubleTolAtr?: number; // two tops within this many ATRs (0.5)
  step: number; // the candle's length in ms (for the next candle's time)
}

const NONE = 0;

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

function overlap(z: { top: number; bottom: number }, g: { top: number; bottom: number }): { top: number; bottom: number } | null {
  const bottom = Math.max(z.bottom, g.bottom), top = Math.min(z.top, g.top);
  return bottom <= top ? { top, bottom } : null;
}

// Every QML setup in the candles, the oldest first.
export function findQmlSetups(c: readonly Candle[], o: QmlOptions): QmlSetup[] {
  const n = c.length;
  const closedN = n && c[n - 1].closed === false ? n - 1 : n; // the forming candle decides nothing
  if (closedN < 2 * o.k + 4) return [];
  const raw = swings(c, o.k, closedN);
  const alt = alternate(raw);
  const atr = atrSeries(c);
  const [gLow, gHigh] = o.golden ?? [0.5, 0.618];
  const tolAtr = o.doubleTolAtr ?? 0.5;
  const out: QmlSetup[] = [];
  const seen = new Set<string>();

  for (let j = 2; j < alt.length; j++) {
    const pivot = alt[j]; // a sell: the higher low; a buy: the lower high
    const before = alt[j - 1]; // a sell: the high before it (the left shoulder)
    const older = alt[j - 2]; // a sell: the low before that
    const bull = pivot.high; // a lower high broken upwards: a buy
    if (bull ? !(pivot.price < older.price) : !(pivot.price > older.price)) continue; // a lower high / a higher low
    // The shift: the first close beyond the pivot.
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
    // The shift is measured from the last higher low (a buy: lower high) the head
    // was made from: a newer one before the head is the structure instead. A low
    // after the head (the dip of a double top) is not.
    if (alt.some((s) => s.high === pivot.high && s.index > pivot.index && s.index < headIdx && (bull ? s.price < pivot.price : s.price > pivot.price))) continue;
    const key = `${bull ? "b" : "s"}|${shift}`;
    if (seen.has(key)) continue;
    seen.add(key);

    // ---- the zones -------------------------------------------------------------
    const zones: QmlZone[] = [];
    // The breaker block: the last down-close candle (a buy: up-close) at the pivot.
    for (let i = pivot.index; i >= Math.max(0, pivot.index - 10); i--) {
      if (bull ? c[i].close > c[i].open : c[i].close < c[i].open) {
        zones.push({ kind: "breaker", top: c[i].high, bottom: c[i].low, time: c[i].openTime });
        break;
      }
    }
    // The QML: the left shoulder's candle.
    zones.push({ kind: "qml", top: c[before.index].high, bottom: c[before.index].low, time: c[before.index].openTime });
    // A double top (bottom): two swing highs (lows) of the head within the tolerance.
    const tol = tolAtr * atr[shift];
    const tops: Swing[] = raw.filter((s) => s.high === !bull && s.index > pivot.index && s.index < shift && Math.abs(s.price - head) <= tol);
    if (tops.length >= 2) {
      const bodyEdge = (i: number) => (bull ? Math.min(c[i].open, c[i].close) : Math.max(c[i].open, c[i].close));
      zones.push(bull
        ? { kind: "double", bottom: Math.min(...tops.map((s) => c[s.index].low)), top: Math.max(...tops.map((s) => bodyEdge(s.index))), time: c[tops[0].index].openTime }
        : { kind: "double", top: Math.max(...tops.map((s) => c[s.index].high)), bottom: Math.min(...tops.map((s) => bodyEdge(s.index))), time: c[tops[0].index].openTime });
    }

    const q: QmlSetup = {
      id: `qml:${bull ? "bullish" : "bearish"}:${c[headIdx].openTime}:${c[shift].openTime}`, bullish: bull,
      head, headTime: c[headIdx].openTime, shiftLevel: pivot.price, shiftLevelTime: pivot.time, shiftTime: c[shift].openTime,
      zones, status: "waiting", extreme: NONE, golden: null, aligned: null, triggerTime: 0, entryTime: 0, entry: 0, stop: 0, target: 0, note: "",
    };
    // ---- after the shift: the pullback ---------------------------------------------
    let extreme = bull ? -Infinity : Infinity;
    for (let i = headIdx; i <= shift; i++) extreme = bull ? Math.max(extreme, c[i].high) : Math.min(extreme, c[i].low);
    for (let i = shift + 1; i < closedN; i++) {
      const x = c[i];
      extreme = bull ? Math.max(extreme, x.high) : Math.min(extreme, x.low);
      q.extreme = extreme;
      if (bull ? x.close < head : x.close > head) { q.status = "invalidated"; q.note = `a candle closed ${bull ? "below the bottom" : "above the top"}`; break; }
      if (i - shift > o.maxWait) { q.status = "expired"; q.note = "no entry in time"; break; }
      const range = Math.abs(extreme - head);
      const g = bull ? { bottom: extreme - gHigh * range, top: extreme - gLow * range } : { bottom: extreme + gLow * range, top: extreme + gHigh * range };
      q.golden = g;
      const parts = zones.map((z) => ({ z, o: overlap(z, g) })).filter((p) => p.o);
      q.aligned = parts.length
        ? { bottom: Math.min(...parts.map((p) => p.o!.bottom)), top: Math.max(...parts.map((p) => p.o!.top)), kinds: parts.map((p) => p.z.kind) }
        : null;
      const correction = bull ? x.close < x.open : x.close > x.open;
      if (!q.aligned || !correction || x.close < q.aligned.bottom || x.close > q.aligned.top) continue;
      // The correction candle closed in the aligned zone: the next candle is the entry.
      // The stop beyond the far edge of the zones themselves (the overlap's edge is a Fib level).
      const buffer = o.bufferAtr * atr[i];
      const used = parts.map((p) => p.z);
      q.stop = bull ? Math.min(...used.map((z) => z.bottom)) - buffer : Math.max(...used.map((z) => z.top)) + buffer;
      q.target = extreme;
      q.triggerTime = x.openTime;
      q.entryTime = i + 1 < n ? c[i + 1].openTime : x.openTime + o.step;
      q.entry = i + 1 < n ? c[i + 1].open : 0;
      if (bull ? !(q.target > x.close && q.stop < x.close) : !(q.target < x.close && q.stop > x.close)) {
        q.status = "invalidated";
        q.note = "the target is not beyond the price";
        break;
      }
      q.status = "entered";
      break;
    }
    out.push(q);
  }
  return out.sort((a, b) => a.shiftTime - b.shiftTime);
}

// The setup's name for the log: "breaker block + QML".
export function alignedName(kinds: readonly QmlZone["kind"][]): string {
  const name = { breaker: "breaker block", qml: "QML", double: "double top/bottom" } as const;
  return [...new Set(kinds)].map((k) => name[k]).join(" + ");
}
