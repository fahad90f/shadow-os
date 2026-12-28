// SPDX-License-Identifier: GPL-3.0-or-later
// The chart's bar replay: what the strategy saw at a past moment. The
// candles up to that moment are read by the account's own rules, as a run of
// the bot reads them, then the candles after it one by one; the setup in play
// is noted after each close. So the replayed chart shows a setup only from
// the candle that made it, as it stood then, never what came of it later.
//
// With it, every setup that became a trade by those rules (also before that
// moment), its entry, stop and target, and the candle that ended it: the chart
// draws each from its entry candle on, and its end once that candle is shown.
import { closedTrades, currentSetup, loadAccount, marketKey, sbtRules, setupView, signalFor, type MarketState } from "./bot";
import { getJson } from "./db";
import { HISTORY_MAX, HISTORY_MIN } from "./history";
import { intervalMs, type Candle, type MarketSource } from "./market";
import { atrSeries, findQmlSetups, qmlDraw } from "./qmlmodel";
import { Direction, Engine, modelLabel } from "./sbt";
import type { Settings } from "./settings";
import { endOf } from "./tradeend";
import type { QmlDraw, ReplayPoint, ReplayTrade, SetupView } from "./view";

export const REPLAY_AHEAD = 500; // candles after the moment asked for, in one answer
const QML_HISTORY = 1500; // the QML model's structure is local: it needs no more to find the same setups

// The candles that opened before 'before', the newest last: at least 'count',
// and back to 'from' where the bot's own reading starts there.
async function candlesUpTo(src: MarketSource, symbol: string, interval: string, before: number, count: number, from: number): Promise<Candle[]> {
  const page = Math.max(1, src.page ?? count), most = HISTORY_MAX + REPLAY_AHEAD;
  let all = await src.candles(symbol, interval, Math.min(page, count), before);
  while (src.older && all.length && all.length < most && (all.length < count || (from > 0 && all[0].openTime > from))) {
    const goal = all.length < count ? count : most;
    const older = (await src.candles(symbol, interval, Math.min(page, goal - all.length), all[0].openTime)).filter((c) => c.openTime < all[0].openTime);
    if (!older.length) break;
    all = [...older, ...all];
  }
  return all.filter((c) => c.closed);
}

// 'points': the setup in play once each candle from 'at' on had closed; the
// first is how it stood at 'at', the others only where it changed.
// 'trades': the setups entered in these candles, the oldest first.
export function readReplay(settings: Settings, candles: Candle[], at: number, releases: { id: string; time: number; stopped: boolean }[] = []):
  { points: ReplayPoint[]; trades: ReplayTrade[] } {
  const step = intervalMs(settings.interval);
  const points: ReplayPoint[] = [];
  const trades: ReplayTrade[] = [];
  const read = candles.length ? candles[candles.length - 1].openTime + step : at;
  const p8 = (x: number) => +x.toPrecision(8);
  let kept = "";
  const note = (time: number, sbt: SetupView | null, qml: QmlDraw | null, plan: ReplayPoint["plan"]) => {
    if (plan) plan = { entry: p8(plan.entry), stop: p8(plan.stop) };
    // 'updated' alone is no change: nothing drawn depends on it here.
    const now = JSON.stringify([sbt && { ...sbt, updated: 0 }, qml, plan]);
    if (points.length && now === kept) return;
    kept = now;
    points.push({ at: time, sbt, qml, plan });
  };
  let first = candles.findIndex((c) => c.openTime + step > at);
  if (first < 0) first = candles.length;
  first = Math.max(0, first - 1); // the last candle that had closed by then

  if (settings.strategy === "qml") {
    const o = { k: settings.sbt.swing_strength, depthAtr: settings.sbt.min_correction_atr, bufferAtr: settings.sbt.stop_buffer_atr, maxWait: settings.sbt.max_wait_candles, step };
    const start = Math.max(0, first - QML_HISTORY);
    const atr = atrSeries(candles.slice(start));
    const open: ReplayTrade[] = [];
    for (let i = first; i < candles.length; i++) {
      const all = findQmlSetups(candles.slice(start, i + 1), o);
      const found = all.filter((q) => q.status === "waiting" || q.status === "entered");
      const q = found[found.length - 1];
      const buffer = o.bufferAtr * atr[i - start];
      note(candles[i].openTime + step, null, q ? qmlDraw(q) : null,
           q?.status === "waiting" && q.aligned ? { entry: q.bullish ? q.aligned.top : q.aligned.bottom, stop: q.bullish ? q.head - buffer : q.head + buffer } : null);
      // Entered at this candle's open (at the first one read: also those before it).
      for (const e of all) {
        if (e.status !== "entered" || !(e.entry > 0) || (i > first ? e.entryTime !== candles[i].openTime : e.entryTime > candles[i].openTime)) continue;
        if (e.bullish ? !(e.stop < e.entry && e.entry < e.target) : !(e.target < e.entry && e.entry < e.stop)) continue; // opened beyond its stop or target: no trade
        const t: ReplayTrade = { id: e.id, side: e.bullish ? "buy" : "sell", model: "QML", entryTime: e.entryTime, entry: e.entry, stop: e.stop, target: e.target, result: "", end: read };
        trades.push(t);
        open.push(t);
      }
    }
    // Each one's end: the first candle from its entry on that reached its stop or target.
    for (const t of open) Object.assign(t, endOf(t, candles, t.entryTime) ?? {});
    return { points, trades: trades.sort((a, b) => a.entryTime - b.entryTime) };
  }

  const engine = new Engine(sbtRules(settings));
  engine.setIdPrefix(`${marketKey(settings)}:`);
  engine.setLive(true);
  for (const r of releases) engine.release(r.id, r.time, r.stopped);
  const state = { placed: [], outcomes: {} } as unknown as MarketState;
  const open = new Map<string, ReplayTrade>();
  candles.forEach((c, i) => {
    for (const { kind, setup: s } of engine.close(c)) {
      if (kind === "entered") {
        const t: ReplayTrade = {
          id: s.id, side: s.direction === Direction.Bullish ? "buy" : "sell", model: modelLabel(s.model),
          entryTime: s.entryTime, entry: s.entry, stop: s.stop, target: s.target, result: "", end: read,
        };
        trades.push(t);
        open.set(s.id, t);
      } else if (kind === "target" || kind === "stopped") {
        const t = open.get(s.id);
        if (t) Object.assign(t, { result: kind, end: s.outcomeTime });
        open.delete(s.id);
      }
    }
    if (i < first) return;
    const s = currentSetup(engine, c.close);
    const view = s ? setupView(s, state, engine.waveShift()) : null;
    const planned = s && (view!.status === "armed" || view!.status === "triggered") ? signalFor(engine, s) : null;
    note(c.openTime + step, view, null, planned && planned.stop > 0 ? { entry: planned.entry, stop: planned.stop } : null);
  });
  return { points, trades };
}

// The points from 'at' on and the trades up to the end of them, for one market
// and timeframe of the signed-in account, and until when they hold.
export async function replayOf(src: MarketSource, settings: Settings, at: number, now = Date.now()): Promise<{ points: ReplayPoint[]; trades: ReplayTrade[]; until: number }> {
  const step = intervalMs(settings.interval);
  const until = Math.min(now, at + REPLAY_AHEAD * step);
  const start = (await getJson<{ time: number } | null>(`bot:start:${src.name}:${settings.symbol}:${settings.interval}`, null))?.time ?? 0;
  const own = start > 0 && start < at ? start : 0; // the bot's reading at that time began here
  let candles = await candlesUpTo(src, settings.symbol, settings.interval, until, HISTORY_MIN + REPLAY_AHEAD, own);
  const first = own ? candles.findIndex((c) => c.openTime >= own) : -1;
  if (first > 0 && candles.length - first >= HISTORY_MIN) candles = candles.slice(first);
  if (!candles.length) return { points: [], trades: [], until };
  const { account } = await loadAccount(settings);
  return { ...readReplay(settings, candles, at, closedTrades(account, settings, candles[0].openTime)), until };
}
