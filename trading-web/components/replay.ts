// SPDX-License-Identifier: GPL-3.0-or-later
// Bar replay, as on TradingView: the chart goes back to a chosen candle, hides
// what came after it, and plays the candles again one by one. One session per
// page: every Strategy chart on it (one per timeframe) can take part, all at
// the same moment. This file is what the charts share and the arithmetic; the
// drawing is in Chart.tsx, the buttons in ReplayBar.tsx.
import { useSyncExternalStore } from "react";
import type { Candle } from "@/lib/market/types";
import { endOf } from "@/lib/tradeend";
import type { PositionView, ReplayPoint, ReplayTrade, TradeView } from "@/lib/view";

// Candles a second.
export const SPEEDS = [10, 7, 5, 3, 1, 0.5, 0.3, 0.2, 0.1] as const;
export const speedText = (s: number) => (s >= 1 ? `${s} candle${s === 1 ? "" : "s"} a second` : `1 candle in ${Math.round(1 / s)} seconds`);

// ---- candles ---------------------------------------------------------------------

// The candles that had closed by 'at' ('list' oldest first).
export function closedBy(list: Candle[], at: number, step: number): Candle[] {
  let lo = 0, hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].openTime + step <= at && list[mid].closed) lo = mid + 1;
    else hi = mid;
  }
  return list.slice(0, lo);
}

// Reads up to 'count' candles that opened before 'before'.
export type ReadCandles = (count: number, before: number) => Promise<Candle[]>;

const PAGE = 1000;
const STRIDE = 900; // of a page: the next one always reaches back to the last candle known

// The closed candles after 'last', without a hole: past a weekend or a
// holiday too. Empty: there are none yet.
export async function candlesAfter(read: ReadCandles, last: Candle, step: number, now: number): Promise<Candle[]> {
  for (let before = last.openTime + STRIDE * step; ; before += STRIDE * step) {
    const to = Math.min(before, now);
    const fresh = (await read(PAGE, to)).filter((c) => c.closed && c.openTime > last.openTime);
    if (fresh.length || to >= now) return fresh;
  }
}

const EARLIEST = Date.UTC(2000, 0, 1);

// The first candles there are: halving the time since 2000 until the day the prices begin.
export async function firstCandles(read: ReadCandles, step: number, now: number): Promise<Candle[]> {
  let none = EARLIEST, some = now;
  while (some - none > Math.max(86_400_000, step)) {
    const mid = Math.floor((none + some) / 2);
    if ((await read(1, mid)).length) some = mid;
    else none = mid;
  }
  const list = await read(PAGE, Math.min(now, some + 500 * step));
  return list.filter((c) => c.closed);
}

// A random candle to start from: with candles before it to look at, and some
// after it to play.
export function randomCandle(list: Candle[], random = Math.random()): Candle | null {
  const closed = list.filter((c) => c.closed);
  if (!closed.length) return null;
  const from = Math.min(200, Math.floor(closed.length / 4)), to = Math.max(from + 1, closed.length - Math.min(100, Math.ceil(closed.length / 4)));
  return closed[from + Math.floor(random * (to - from))];
}

// ---- what was known then -----------------------------------------------------------

export function pointAt(points: ReplayPoint[], at: number): ReplayPoint | null {
  let found: ReplayPoint | null = null;
  for (const p of points) {
    if (p.at > at) break;
    found = p;
  }
  return found;
}

export type OpenThen = Pick<PositionView, "id" | "symbol" | "interval" | "side" | "entry" | "stop" | "takeProfit" | "openedAt" | "model" | "locked" | "breakEven" | "trail" | "qml">;

// The account's trades as they stood at 'at': a trade that had not opened is
// left out, one that had not closed is open, at the stop it opened with.
export function tradesThen(trades: TradeView[], positions: PositionView[], at: number): { trades: TradeView[]; positions: OpenThen[] } {
  const open = (t: Omit<OpenThen, "locked" | "breakEven" | "trail" | "stop"> & { firstStop: number }): OpenThen => ({
    id: t.id, symbol: t.symbol, interval: t.interval, side: t.side, entry: t.entry, stop: t.firstStop, takeProfit: t.takeProfit,
    openedAt: t.openedAt, model: t.model, qml: t.qml, locked: null, breakEven: null, trail: null,
  });
  return {
    trades: trades.filter((t) => t.closedAt <= at),
    positions: [...trades.filter((t) => t.openedAt <= at && t.closedAt > at), ...positions.filter((p) => p.openedAt <= at)].map(open),
  };
}

// Two answers joined at 'from', where the newer one begins: what the first one
// showed stays as it was.
export function joinTrades(before: ReplayTrade[], more: ReplayTrade[], from: number): ReplayTrade[] {
  return [...before.filter((t) => t.entryTime < from), ...more.filter((t) => t.entryTime >= from)];
}

// The setups entered by the newest of 'shown' (the closed candles on the chart),
// as they stood then: the end only of one whose last candle is shown. One whose
// entry candle is not on the chart is left out.
export function setupsThen(setups: ReplayTrade[], shown: Candle[], step: number): ReplayTrade[] {
  if (!shown.length) return [];
  const first = shown[0].openTime, last = shown[shown.length - 1].openTime;
  return setups.filter((t) => t.entryTime >= first && t.entryTime <= last).map((t): ReplayTrade => {
    if (t.result) return t.end <= last ? t : { ...t, result: "", end: last + step };
    return { ...t, ...(endOf(t, shown, Math.max(t.end, t.entryTime)) ?? { end: last + step }) };
  });
}

// ---- the session ----------------------------------------------------------------------

// A chart that can take part. 'next': the close of its first candle after 'at'.
export interface ReplayChart {
  symbol: string;
  step: number;
  next: (at: number) => number | "loading" | "end";
}

export interface ReplayState {
  on: boolean; // the replay's buttons are shown
  owner: string; // on this chart (its timeframe)
  all: boolean; // every chart on the page takes part, not only the owner
  picking: boolean; // the next click on a chart is the starting point
  at: number; // the moment replayed: candles closed by then are shown (0: not started, the live chart)
  playing: boolean;
  speed: number;
  note: string;
  charts: string[]; // the charts on the page
}

const OFF: ReplayState = { on: false, owner: "", all: true, picking: false, at: 0, playing: false, speed: 1, note: "", charts: [] };
export interface SavedReplay { symbol: string; at: number; speed: number; all: boolean }
const SAVED = "st_replay";

export class ReplaySession {
  private state: ReplayState = OFF;
  private readonly charts = new Map<string, ReplayChart>();
  private readonly listeners = new Set<() => void>();
  private readonly pointers = new Set<(time: number, from: string) => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private leaving: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly store: Pick<Storage, "getItem" | "setItem"> | null = null) {}

  get = (): ReplayState => this.state;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };

  private set(change: Partial<ReplayState>): void {
    this.state = { ...this.state, ...change };
    for (const fn of [...this.listeners]) fn();
  }

  // A chart on the page, by its timeframe; gone when the returned function is called.
  join(key: string, chart: ReplayChart): () => void {
    this.charts.set(key, chart);
    if (this.leaving) clearTimeout(this.leaving);
    this.leaving = null;
    this.set({ charts: [...this.charts.keys()] });
    return () => {
      if (this.charts.get(key) === chart) this.charts.delete(key);
      this.set({ charts: [...this.charts.keys()] });
      // Another timeframe puts another chart in its place at once; none does: the page was left.
      if (!this.charts.size) this.leaving = setTimeout(() => { if (!this.charts.size) this.close(); }, 1000);
    };
  }

  // The chart that shows the buttons: the owner, or another when its timeframe was changed.
  owner(): string {
    return this.charts.has(this.state.owner) ? this.state.owner : this.state.charts[0] ?? "";
  }

  takesPart(key: string): boolean {
    return this.state.on && (this.state.all || this.owner() === key);
  }

  // The smallest timeframe taking part gives the steps; a larger one shows its
  // next candle once enough of them have passed.
  private driver(): ReplayChart | null {
    let found: ReplayChart | null = null;
    for (const [key, c] of this.charts) if (this.takesPart(key) && (!found || c.step < found.step)) found = c;
    return found;
  }

  open(owner: string): void {
    const kept = this.saved(this.charts.get(owner)?.symbol ?? "");
    this.set({ on: true, owner, picking: true, at: 0, playing: false, note: "", speed: kept?.speed ?? this.state.speed, all: kept?.all ?? this.state.all });
  }

  close(): void {
    this.save();
    this.run(false);
    this.set({ on: false, picking: false, at: 0, note: "" });
  }

  // Back to the live chart; the buttons stay.
  live(): void {
    this.save();
    this.run(false);
    this.set({ picking: false, at: 0, note: "" });
  }

  pick(on = true): void {
    if (on) this.run(false);
    this.set({ picking: on, note: "" });
  }

  start(at: number, note = ""): void {
    this.set({ at, picking: false, note });
    this.save();
  }

  // One candle forward. False: there is none (yet).
  forward(): boolean {
    if (!this.state.at) return false;
    const next = this.driver()?.next(this.state.at) ?? "end";
    if (next === "loading") return false;
    if (next === "end") {
      this.run(false);
      this.set({ note: "This is the newest closed candle." });
      return false;
    }
    this.set({ at: next, note: "" });
    this.save();
    return true;
  }

  play(on = !this.state.playing): void {
    if (on && !this.state.at) return;
    this.run(on);
    if (on) this.set({ note: "", picking: false });
  }

  setSpeed(speed: number): void {
    this.set({ speed });
    if (this.state.playing) this.run(true);
    this.save();
  }

  setAll(all: boolean): void {
    this.set({ all });
    this.save();
  }

  private run(on: boolean): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = on ? setInterval(() => this.forward(), 1000 / this.state.speed) : null;
    if (this.state.playing !== on) this.set({ playing: on });
  }

  // Where the pointer is while the starting point is chosen (0: on no chart):
  // the line shows on every chart taking part.
  onPointer(fn: (time: number, from: string) => void): () => void {
    this.pointers.add(fn);
    return () => { this.pointers.delete(fn); };
  }

  point(time: number, from: string): void {
    for (const fn of this.pointers) fn(time, from);
  }

  // ---- the last session, in this browser ----
  private save(): void {
    const symbol = this.charts.get(this.owner())?.symbol;
    if (!symbol || !this.state.at) return;
    try {
      this.store?.setItem(SAVED, JSON.stringify({ symbol, at: this.state.at, speed: this.state.speed, all: this.state.all } satisfies SavedReplay));
    } catch { /* storage is off in this browser */ }
  }

  saved(symbol: string): SavedReplay | null {
    try {
      const o = JSON.parse(this.store?.getItem(SAVED) ?? "null") as Partial<SavedReplay> | null;
      if (!o || o.symbol !== symbol || !(Number(o.at) > 0)) return null;
      return { symbol, at: Number(o.at), speed: (SPEEDS as readonly number[]).includes(Number(o.speed)) ? Number(o.speed) : 1, all: o.all !== false };
    } catch {
      return null;
    }
  }
}

function browserStore(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export const replay = new ReplaySession(browserStore());
export const useReplay = (): ReplayState => useSyncExternalStore(replay.subscribe, replay.get, () => OFF);

// "24 Dec 2026, 07:05": in UTC, as the chart's time axis.
export function replayTime(ms: number): string {
  return new Date(ms).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
}
