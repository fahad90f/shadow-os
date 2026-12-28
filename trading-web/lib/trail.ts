// SPDX-License-Identifier: GPL-3.0-or-later
// The trailing stop of an open trade (the website's own; the desktop app does
// not have it). R is the distance from the entry to the stop the trade opened
// with. Once the price has gone 'r' R the trade's way (Risk Manager → Lock 1:1
// and trailing stop; 1 by default), the stop moves straight to +r R: at r = 1
// the full 1:1, the price at that moment, so a pullback closes the trade with
// that profit (not to the entry: there is no break-even step). From then on it
// follows the best price r R behind and never moves back: at r = 1 it locks
// +1R at 1R, still +1R at 2R, +2R at 3R. The target stays where it was: the
// trade ends at the target or at the stop, whichever the price reaches first.
// 0 switches it off.
//
// Break-even (Risk Manager → Break-even) is a second, separate rule, measured
// by the target and not by R: once the price has gone a set share of the way
// from the entry to the target (50 %: halfway), the stop moves to the entry.
// A trade that turns back from there ends with nothing lost (but for costs)
// instead of at its stop. It also covers a target nearer than r R, where the
// trailing stop never starts. The stop never moves back, and the trailing stop
// takes over where it would lock more. 0 switches it off (the default).
//
// The bot follows each open trade on one-minute candles (lib/bot.ts): each
// minute is checked against the stop as it stood, and only then may that
// minute's high or low move the stop for the next ones (the cautious order).
//
// Set by hand (the admin dashboard, lib/bot.ts changeStop): one trade's stop can
// be put at its first stop, at the entry, or made to follow the price at a
// chosen distance. That holds for the trade until it is changed again or given
// back to the account's own rules ("auto"): the two rules above leave it alone.
import type { PaperAccount } from "./core";

export type StopMode = "auto" | "sl" | "be" | "trail"; // the account's rules, the first stop, the entry, a trailing stop
export const STOP_MODES: readonly StopMode[] = ["auto", "sl", "be", "trail"];
export const TRAIL_R_MIN = 0.1, TRAIL_R_MAX = 10; // how far behind a trailing stop set by hand may follow, in R

export interface Trail {
  first: number; // the stop the trade opened with
  risk: number; // R, in price: |entry - first|
  best: number; // the best price since the entry (a buy: the highest high)
  locked: number; // whole R locked beyond break-even, for the log (-1: not at break-even yet)
  mode?: Exclude<StopMode, "auto">; // set by hand; missing: the account's rules
  r?: number; // mode "trail": this many R behind the best price...
  peak?: number; // ...since it was set
}

export const modeOf = (t: Trail | null | undefined): StopMode => t?.mode ?? "auto";

export function startTrail(p: { entry: number; stop: number }): Trail | null {
  const risk = Math.abs(p.entry - p.stop);
  if (!(risk > 0) || !Number.isFinite(risk)) return null;
  return { first: p.stop, risk, best: p.entry, locked: -1 };
}

export type TrailEvent = "" | "break-even" | "locked"; // "break-even": the stop moved to the entry (breakEvenStop)

// The stop after a minute that reached 'high' and 'low'. Updates t.best and
// t.locked; returns the stop (the same when not moved). '_costPct' is no longer
// used (it was what a break-even stop fill cost).
export function trailStop(isLong: boolean, entry: number, stop: number, t: Trail, high: number, low: number, r: number, _costPct: number):
  { stop: number; event: TrailEvent } {
  t.best = isLong ? Math.max(t.best, high) : Math.min(t.best, low);
  const gain = isLong ? t.best - entry : entry - t.best;
  if (!(r > 0) || gain < r * t.risk - 1e-12) return { stop, event: "" };
  // At r R: the stop to +r R (the full 1:1 at r = 1), then r R behind the best price.
  const lock = isLong ? entry + r * t.risk : entry - r * t.risk;
  const behind = isLong ? t.best - r * t.risk : t.best + r * t.risk;
  let next = isLong ? Math.max(lock, behind) : Math.min(lock, behind);
  next = isLong ? Math.max(stop, next) : Math.min(stop, next); // never back
  const locked = Math.max(0, Math.floor((isLong ? next - entry : entry - next) / t.risk + 1e-9));
  const event: TrailEvent = locked > t.locked ? "locked" : "";
  t.locked = Math.max(t.locked, locked);
  return { stop: next, event };
}

// Break-even: the stop after a minute that reached 'high' and 'low'. When that
// minute is 'pct' percent of the way from the entry to the target (or further),
// the stop moves to the entry (never back: a stop already there, or past it,
// stays). It goes by the minute itself, not by the best price of the past:
// switched on while a trade is open, it acts on what the price does from then
// on, and never closes a trade for a level it reached before the rule was on.
// Updates t.best, and t.locked to 0 (at break-even) when it moves the stop.
export function breakEvenStop(isLong: boolean, entry: number, stop: number, takeProfit: number, t: Trail, high: number, low: number, pct: number):
  { stop: number; event: TrailEvent } {
  t.best = isLong ? Math.max(t.best, high) : Math.min(t.best, low);
  const way = isLong ? takeProfit - entry : entry - takeProfit; // the whole way, in price
  if (!(pct > 0) || !(takeProfit > 0) || !(way > 0)) return { stop, event: "" };
  const gain = isLong ? high - entry : entry - low; // this minute's furthest
  if (gain < (pct / 100) * way - 1e-12) return { stop, event: "" };
  if (isLong ? stop >= entry : stop <= entry) return { stop, event: "" }; // there already, or the trailing stop is past it
  if (t.locked < 0) t.locked = 0;
  return { stop: entry, event: "break-even" };
}

// Both rules for one minute: break-even first, then the trailing stop (which
// starts from the stop break-even left, and wins where it locks more).
export function nextStop(p: { isLong: boolean; entry: number; takeProfit: number }, stop: number, t: Trail, high: number, low: number,
                         rules: { trailR: number; bePct: number }, costPct: number): { stop: number; event: TrailEvent } {
  const be = breakEvenStop(p.isLong, p.entry, stop, p.takeProfit, t, high, low, rules.bePct);
  const trail = trailStop(p.isLong, p.entry, be.stop, t, high, low, rules.trailR, costPct);
  return { stop: trail.stop, event: trail.event || be.event };
}

// A trailing stop set by hand: 'r' R behind the best price since it was set,
// from that moment on (it does not wait for r R), never back.
export function handTrailStop(isLong: boolean, entry: number, stop: number, t: Trail, high: number, low: number): { stop: number; event: TrailEvent } {
  const r = t.r ?? 1;
  t.best = isLong ? Math.max(t.best, high) : Math.min(t.best, low);
  const peak = isLong ? Math.max(t.peak ?? high, high) : Math.min(t.peak ?? low, low);
  t.peak = peak;
  const behind = isLong ? peak - r * t.risk : peak + r * t.risk;
  const next = isLong ? Math.max(stop, behind) : Math.min(stop, behind);
  const gain = (isLong ? next - entry : entry - next) / t.risk;
  const locked = gain < -1e-9 ? -1 : Math.floor(gain + 1e-9);
  const event: TrailEvent = locked > t.locked ? "locked" : "";
  t.locked = Math.max(t.locked, locked);
  return { stop: next, event };
}

// One minute of an open trade, by how its stop is set: by hand, or by the account's rules.
export function stepStop(p: { isLong: boolean; entry: number; takeProfit: number }, stop: number, t: Trail, high: number, low: number,
                         rules: { trailR: number; bePct: number }, costPct: number): { stop: number; event: TrailEvent } {
  if (t.mode === "trail") return handTrailStop(p.isLong, p.entry, stop, t, high, low);
  if (t.mode) {
    t.best = p.isLong ? Math.max(t.best, high) : Math.min(t.best, low);
    return { stop, event: "" }; // it stays where it was put
  }
  return nextStop(p, stop, t, high, low, rules, costPct);
}

// Where a stop set by hand goes at the price now. Gives the new stop and the
// trade's new record, or says why not: a stop on the wrong side of the price
// would close the trade at once.
export function handStop(p: { isLong: boolean; entry: number; stop: number; takeProfit: number }, t: Trail, mode: StopMode, price: number, r = 1):
  { error: string; stop: number; trail: Trail } {
  const refuse = (error: string) => ({ error, stop: p.stop, trail: t });
  const p6 = (x: number) => +x.toPrecision(6);
  const behindPrice = (stop: number) => (p.isLong ? stop < price : stop > price);
  const lockedAt = (stop: number) => {
    const gain = (p.isLong ? stop - p.entry : p.entry - stop) / t.risk;
    return gain < -1e-9 ? -1 : Math.floor(gain + 1e-9);
  };
  const plain: Trail = { first: t.first, risk: t.risk, best: t.best, locked: t.locked };
  if (!(price > 0)) return refuse("There is no price for this market now; try again in a moment.");
  if (mode === "sl") {
    if (!behindPrice(t.first)) return refuse(`The price, ${p6(price)}, is past the first stop, ${p6(t.first)}: the trade would close at once.`);
    return { error: "", stop: t.first, trail: { ...plain, locked: -1, mode: "sl" } };
  }
  if (mode === "be") {
    if (!behindPrice(p.entry))
      return refuse(`Not in profit yet: the price is ${p6(price)}, the entry ${p6(p.entry)}.`);
    return { error: "", stop: p.entry, trail: { ...plain, locked: 0, mode: "be" } };
  }
  if (mode === "trail") {
    if (!(r >= TRAIL_R_MIN && r <= TRAIL_R_MAX)) return refuse(`The trailing distance is between ${TRAIL_R_MIN} and ${TRAIL_R_MAX} R.`);
    const behind = p.isLong ? price - r * t.risk : price + r * t.risk;
    const stop = p.isLong ? Math.max(p.stop, behind) : Math.min(p.stop, behind); // never further from the price than it is
    if (!behindPrice(stop)) return refuse(`The price, ${p6(price)}, is past the stop, ${p6(stop)}: the trade is closing.`);
    return { error: "", stop, trail: { ...plain, locked: lockedAt(stop), mode: "trail", r, peak: price } };
  }
  // The account's rules again, from the price now: what the price did while the stop was set by hand does not count.
  return { error: "", stop: p.stop, trail: { ...plain, best: price, locked: lockedAt(p.stop) } };
}

// Why a trade that reached its stop, 'stop', closed: by how that stop came to be there.
export function stoppedAs(t: Trail | null | undefined, stop: number): "stop_loss" | "break_even" | "trailing_stop" {
  if (!t) return "stop_loss";
  if (t.mode === "trail") return stop === t.first ? "stop_loss" : "trailing_stop";
  return t.locked < 0 ? "stop_loss" : t.locked > 0 ? "trailing_stop" : "break_even";
}

// The price at which break-even will move an open trade's stop to its entry,
// for the chart. Null when the rule is off, the trade has no target, or the
// stop is at the entry (or past it) already.
export interface BreakEvenLine { at: number; pct: number }

export function breakEvenLine(p: { isLong: boolean; entry: number; stop: number; takeProfit: number }, pct: number): BreakEvenLine | null {
  const way = p.isLong ? p.takeProfit - p.entry : p.entry - p.takeProfit;
  if (!(pct > 0) || !(p.takeProfit > 0) || !(way > 0)) return null;
  if (p.isLong ? p.stop >= p.entry : p.stop <= p.entry) return null;
  return { at: p.isLong ? p.entry + (pct / 100) * way : p.entry - (pct / 100) * way, pct };
}

// The setup kept with a position (JSON text), with a field or two changed.
function patched(setup: string, change: (o: Record<string, unknown>) => void): string {
  let o: Record<string, unknown> = {};
  try {
    o = setup ? (JSON.parse(setup) as Record<string, unknown>) : {};
  } catch {
    o = {};
  }
  change(o);
  return JSON.stringify(o);
}

// The stop a trade opened with, kept with its setup once the stop has moved (0: it never moved).
export function firstStopOf(setup: string): number {
  try {
    const o = setup ? (JSON.parse(setup) as Record<string, unknown>) : {};
    const n = Number(o.firstStop);
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

// Where the stop of an open position stands against its first one: null when it
// has not moved, else the R locked (0: break-even, 1.5: +1.5R).
export function lockedOf(p: { isLong: boolean; entry: number; stop: number; setup: string }): number | null {
  const first = firstStopOf(p.setup);
  const risk = Math.abs(p.entry - first);
  if (!(first > 0) || !(risk > 0)) return null;
  const locked = (p.isLong ? p.stop - p.entry : p.entry - p.stop) / risk;
  return locked < -1e-9 ? null : Math.max(0, Math.round(locked * 100) / 100);
}

// The open trade's next stop move, for the chart. Before the trailing stop has
// started: the price at r R, where the stop moves (to that same price). After
// it: the best price so far, past which each new high (a sell: low) pulls the
// stop along r R behind. Null when the trailing stop is off or the trade has no
// risk to measure R by. A target closer than r R comes first: then the line is
// still given, marked beyondTarget (the trade closes at its target before the
// trailing stop could start).
export interface TrailLine {
  at: number;
  active: boolean; // the trailing stop has started
  r: number;
  beyondTarget: boolean; // the target comes first: it never applies to this trade
}

export function trailLine(p: { isLong: boolean; entry: number; stop: number; takeProfit: number; setup: string }, t: Trail | null | undefined, r: number): TrailLine | null {
  if (t?.mode) return t.mode === "trail" ? { at: t.peak ?? t.best, active: true, r: t.r ?? 1, beyondTarget: false } : null; // set by hand
  if (!(r > 0)) return null;
  const first = t?.first ?? (firstStopOf(p.setup) || p.stop);
  const risk = Math.abs(p.entry - first);
  if (!(risk > 0) || !Number.isFinite(risk)) return null;
  const start = p.isLong ? p.entry + r * risk : p.entry - r * risk;
  const best = t?.best ?? p.entry;
  const active = p.isLong ? best >= start - 1e-12 : best <= start + 1e-12;
  const at = active ? best : start;
  const beyondTarget = !active && p.takeProfit > 0 && (p.isLong ? start >= p.takeProfit : start <= p.takeProfit);
  return { at, active, r, beyondTarget };
}

// Moves an open position's stop, and keeps its first stop and the move with
// its setup (the trade's story shows each move). False when there is no such
// position or the stop would not be on the right side of the target.
export function moveStop(account: PaperAccount, id: number, stop: number, first: number, at: number, note: string): boolean {
  const s = account.state();
  const p = s.positions.find((x) => x.id === id);
  if (!p || !Number.isFinite(stop) || stop <= 0) return false;
  if (p.takeProfit > 0 && (p.isLong ? stop >= p.takeProfit : stop <= p.takeProfit)) return false;
  p.stop = stop;
  if (note) {
    p.setup = patched(p.setup, (o) => {
      if (!(Number(o.firstStop) > 0)) o.firstStop = first;
      const moves = Array.isArray(o.stopMoves) ? (o.stopMoves as unknown[]) : [];
      moves.push({ time: at, price: stop, note });
      o.stopMoves = moves.slice(-20);
    });
  } else if (!(firstStopOf(p.setup) > 0)) {
    p.setup = patched(p.setup, (o) => { o.firstStop = first; });
  }
  return account.restore(s);
}

// A closed trade's reason, changed (a stop that had moved: break-even or trailing stop).
export function relabel(account: PaperAccount, tradeId: number, reason: string): boolean {
  const s = account.state();
  const t = s.trades.find((x) => x.id === tradeId);
  if (!t) return false;
  t.reason = reason;
  return account.restore(s);
}
