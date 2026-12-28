// SPDX-License-Identifier: GPL-3.0-or-later
// The chart's bar replay: what the strategy saw at a past moment. The
// candles up to that moment are read by the account's own rules, as a run of
// the bot reads them, then the candles after it one by one; the setup in play
// is noted after each close. So the replayed chart shows a setup only from
// the candle that made it, as it stood then, never what came of it later.
import { closedTrades, currentSetup, loadAccount, marketKey, sbtRules, setupView, type MarketState } from "./bot";
import { getJson } from "./db";
import { HISTORY_MAX, HISTORY_MIN } from "./history";
import { intervalMs, type Candle, type MarketSource } from "./market";
import { findQmlSetups, qmlDraw } from "./qmlmodel";
import { Engine } from "./sbt";
import type { Settings } from "./settings";
import type { QmlDraw, ReplayPoint, SetupView } from "./view";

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

// The setup in play once each candle from 'at' on had closed: the first point
// is how it stood at 'at', the others only where it changed.
export function replayPoints(settings: Settings, candles: Candle[], at: number, releases: { id: string; time: number; stopped: boolean }[] = []): ReplayPoint[] {
  const step = intervalMs(settings.interval);
  const points: ReplayPoint[] = [];
  let kept = "";
  const note = (time: number, sbt: SetupView | null, qml: QmlDraw | null) => {
    // 'updated' alone is no change: nothing drawn depends on it here.
    const now = JSON.stringify([sbt && { ...sbt, updated: 0 }, qml]);
    if (points.length && now === kept) return;
    kept = now;
    points.push({ at: time, sbt, qml });
  };
  let first = candles.findIndex((c) => c.openTime + step > at);
  if (first < 0) first = candles.length;
  first = Math.max(0, first - 1); // the last candle that had closed by then

  if (settings.strategy === "qml") {
    const o = { k: settings.sbt.swing_strength, depthAtr: settings.sbt.min_correction_atr, bufferAtr: settings.sbt.stop_buffer_atr, maxWait: settings.sbt.max_wait_candles, step };
    const start = Math.max(0, first - QML_HISTORY);
    for (let i = first; i < candles.length; i++) {
      const found = findQmlSetups(candles.slice(start, i + 1), o).filter((q) => q.status === "waiting" || q.status === "entered");
      note(candles[i].openTime + step, null, found.length ? qmlDraw(found[found.length - 1]) : null);
    }
    return points;
  }

  const engine = new Engine(sbtRules(settings));
  engine.setIdPrefix(`${marketKey(settings)}:`);
  engine.setLive(true);
  for (const r of releases) engine.release(r.id, r.time, r.stopped);
  const state = { placed: [], outcomes: {} } as unknown as MarketState;
  candles.forEach((c, i) => {
    engine.close(c);
    if (i < first) return;
    const s = currentSetup(engine, c.close);
    note(c.openTime + step, s ? setupView(s, state, engine.waveShift()) : null, null);
  });
  return points;
}

// The points from 'at' on for one market and timeframe of the signed-in
// account, and until when they hold.
export async function replayOf(src: MarketSource, settings: Settings, at: number, now = Date.now()): Promise<{ points: ReplayPoint[]; until: number }> {
  const step = intervalMs(settings.interval);
  const until = Math.min(now, at + REPLAY_AHEAD * step);
  const start = (await getJson<{ time: number } | null>(`bot:start:${src.name}:${settings.symbol}:${settings.interval}`, null))?.time ?? 0;
  const own = start > 0 && start < at ? start : 0; // the bot's reading at that time began here
  let candles = await candlesUpTo(src, settings.symbol, settings.interval, until, HISTORY_MIN + REPLAY_AHEAD, own);
  const first = own ? candles.findIndex((c) => c.openTime >= own) : -1;
  if (first > 0 && candles.length - first >= HISTORY_MIN) candles = candles.slice(first);
  if (!candles.length) return { points: [], until };
  const { account } = await loadAccount(settings);
  return { points: replayPoints(settings, candles, at, closedTrades(account, settings, candles[0].openTime)), until };
}
