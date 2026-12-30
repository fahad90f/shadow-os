"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// The strategy chart: TradingView's open-source Lightweight Charts drawing the
// candles the strategy reads, the setup in play (1, 2 with its zone, BOS, 3
// and the entry) and the paper trades made on live prices (BUY 1, SELL 7A …).
// No history: the strategy's entries in older candles are not shown, except
// in the bar replay, where every setup that became a trade is.
import { useCallback, useEffect, useReducer, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import {
  CandlestickSeries, ColorType, createChart, createSeriesMarkers, CrosshairMode, LineSeries, LineStyle,
  type IChartApi, type ISeriesApi, type ISeriesMarkersPluginApi, type Logical, type SeriesMarker, type Time, type UTCTimestamp,
} from "lightweight-charts";
import type { Candle } from "@/lib/market/types";
import { displayName, intervalMs } from "@/lib/market/types";
import type { PositionView, QmlDraw, ReplayPoint, ReplayTrade, SetupView, TradeView } from "@/lib/view";
import { price } from "@/lib/format";
import { isWin } from "@/lib/core/win";
import { BASE_PATH } from "@/lib/base";
import { ZoneBoxes, type ZoneBox } from "./zones";
import { MeasureBox, measure, measureLines, type MeasurePoint } from "./measure";
import { candlesAfter, closedBy, firstCandles, joinTrades, pointAt, randomCandle, replay, replayTime, setupsThen, tradesThen, useReplay } from "./replay";
import { ReplayBar, ReplayIcon, StartLine } from "./ReplayBar";

const UP = "#2ee6a8", DOWN = "#ff5a7e", ACCENT = "#8b7cff", MUTED = "#8a93ab", TEXT = "#b9c1d6", BLUE = "#3ccaff", TRAIL = "#ffc35c", TRAIL_DIM = "#8a7a52";
const sec = (ms: number) => Math.floor(ms / 1000) as UTCTimestamp;
const barOf = (c: Candle) => ({ time: sec(c.openTime), open: c.open, high: c.high, low: c.low, close: c.close });
const PAGE = 1000; // candles in one answer of /api/candles

// A time's position among the loaded candles (the chart's logical index):
// a candle's own index, and beyond the oldest or the newest one, counted on in
// candle lengths. Null without candles.
function indexOfTime(list: Candle[], step: number, t: number): number | null {
  if (!list.length) return null;
  const last = list.length - 1;
  if (t >= list[last].openTime) return last + (t - list[last].openTime) / step;
  if (t <= list[0].openTime) return (t - list[0].openTime) / step;
  let lo = 0, hi = last;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].openTime < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// The time of a (whole) logical index: a loaded candle's, or counted on from the ends.
function timeOfIndex(list: Candle[], step: number, i: number): number {
  const last = list.length - 1;
  if (i > last) return list[last].openTime + (i - last) * step;
  if (i < 0) return list[0].openTime + i * step;
  return list[i].openTime;
}

interface Props {
  symbol: string;
  interval: string;
  setup: SetupView | null;
  trades: TradeView[];
  positions: PositionView[];
  touchEntry?: boolean; // Settings: enter on the first touch of the zone
  wickTest?: boolean; // Settings: a wick into the zone is the test (it may close back on the trade side)
  onPick?: (trade: { kind: "trade" | "position"; id: number }) => void;
  qml?: QmlDraw | null; // the QML setup the bot is watching (a QML account)
  source?: "mt5"; // the broker's own candles (lib/market/mt5.ts); none: those the bot reads
}

const DONE: Record<string, string> = {
  target: "target reached", stopped: "stopped", invalidated: "invalidated", skipped: "not taken", expired: "expired",
};

// "04:12", "1:02:09", "13h 05m".
function left(ms: number): string {
  const t = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec2 = t % 60;
  const two = (n: number) => String(n).padStart(2, "0");
  if (h >= 10) return `${h}h ${two(m)}m`;
  return h ? `${h}:${two(m)}:${two(sec2)}` : `${two(m)}:${two(sec2)}`;
}

// How long the newest candle has to run: in the chart's header with a bar of
// the part gone, and under the price on the price scale (as TradingView does).
function Countdown({ interval, newest, series, chart }: {
  interval: string; newest: () => Candle | undefined;
  series: { current: ISeriesApi<"Candlestick"> | null }; chart: { current: IChartApi | null };
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250); // also follows the chart when it is moved
    return () => clearInterval(t);
  }, []);
  const c = newest();
  if (!c) return null;
  const step = intervalMs(interval);
  const closeAt = c.openTime + step;
  const rest = closeAt - now;
  // No newer candle a minute after this one's close: the market is shut (a weekend, a holiday).
  const shut = rest < -60_000 || (c.closed && rest <= 0);
  const text = shut ? "Market closed" : rest > 0 ? left(rest) : "closing…";
  const done = Math.min(1, Math.max(0, (now - c.openTime) / step));
  const y = series.current?.priceToCoordinate(c.close) ?? null;
  const width = chart.current?.priceScale("right").width() ?? 0;
  return (
    <>
      <span className={`countdown${shut ? " shut" : ""}`} title={shut ? "No new candle since this one closed" : `The ${interval} candle closes at ${new Date(closeAt).toLocaleTimeString("en-GB")}`}>
        <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M8 4.6V8l2.3 1.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
        <span className="mono">{shut ? text : `${text}`}</span>
        {!shut && <span className="countdown-label">to close</span>}
        {!shut && <span className="countdown-bar"><i style={{ width: `${done * 100}%` }} /></span>}
      </span>
      {!shut && y !== null && width > 0 && chart.current && (
        createPortal(
          <span className="axis-countdown mono" style={{ top: y + 11, width }} aria-hidden>{text}</span>,
          chart.current!.chartElement().parentElement!,
        )
      )}
    </>
  );
}

export function Chart({ symbol, interval, setup: liveSetup, trades: liveTrades, positions: livePositions, touchEntry = false, wickTest = false, onPick, qml: liveQml = null, source }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const candles = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const markers = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const overlay = useRef<ISeriesApi<"Line">[]>([]);
  const zones = useRef<ZoneBoxes | null>(null);
  const ruler = useRef<MeasureBox | null>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const data = useRef<Candle[]>([]); // the candles shown
  // Every candle loaded, and of which market and timeframe: while replaying, also those after the moment shown.
  const all = useRef<Candle[]>([]);
  const loadedFor = useRef("");
  const loadingOlder = useRef(false);
  const noOlder = useRef(false);
  const [error, setError] = useState("");
  const [hover, setHover] = useState<Candle | null>(null);
  const [version, redraw] = useReducer((n: number) => n + 1, 0); // of the candles shown
  const [menu, setMenu] = useState<{ x: number; y: number; price: number | null } | null>(null);
  const hovering = useRef(false);
  // The measure tool: on for one measurement from the button (Shift + drag needs no button).
  const [measuring, setMeasuring] = useState(false);
  const measuringRef = useRef(false);
  measuringRef.current = measuring;
  const stepRef = useRef(intervalMs(interval));
  stepRef.current = intervalMs(interval);
  const symbolRef = useRef(symbol);
  symbolRef.current = symbol;
  // Bar replay (components/replay.ts): 'at' is the moment shown, 0 on the live chart.
  const session = useReplay();
  const replaying = session.on && replay.takesPart(interval);
  const at = replaying ? session.at : 0;
  const atRef = useRef(at);
  atRef.current = at;
  const live = at === 0;

  // ---- the chart itself ----
  useEffect(() => {
    if (!box.current) return;
    const c = createChart(box.current, {
      autoSize: true,
      // The box behind it (.chart-box) gives the background.
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: TEXT, fontFamily: "Inter, system-ui, sans-serif", attributionLogo: true },
      grid: { vertLines: { color: "rgba(255, 255, 255, 0.045)" }, horzLines: { color: "rgba(255, 255, 255, 0.045)" } },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: "rgba(212, 168, 76, 0.55)", labelBackgroundColor: "#a8832e" },
        horzLine: { color: "rgba(212, 168, 76, 0.55)", labelBackgroundColor: "#a8832e" },
      },
      rightPriceScale: { borderColor: "rgba(255, 255, 255, 0.08)" },
      timeScale: { borderColor: "rgba(255, 255, 255, 0.08)", timeVisible: true, secondsVisible: false, rightOffset: 6 },
    });
    const s = c.addSeries(CandlestickSeries, {
      upColor: UP, downColor: DOWN, borderUpColor: UP, borderDownColor: DOWN, wickUpColor: UP, wickDownColor: DOWN,
      priceFormat: { type: "price", precision: 5, minMove: 0.00001 },
    });
    chart.current = c;
    candles.current = s;
    markers.current = createSeriesMarkers(s, []);
    zones.current = new ZoneBoxes();
    s.attachPrimitive(zones.current);
    ruler.current = new MeasureBox((t) => {
      const i = indexOfTime(data.current, stepRef.current, t);
      return i === null ? null : c.timeScale().logicalToCoordinate(i as Logical);
    });
    s.attachPrimitive(ruler.current);
    c.subscribeCrosshairMove((p) => {
      const bar = p.time !== undefined ? data.current.find((x) => sec(x.openTime) === p.time) : undefined;
      setHover(bar ?? null);
    });
    return () => {
      c.remove();
      chart.current = null;
      candles.current = null;
      markers.current = null;
      zones.current = null;
      ruler.current = null;
      overlay.current = [];
    };
  }, []);

  const precision = useCallback((p: number) => (p >= 100 ? 2 : p >= 10 ? 3 : 5), []);

  // 'older': how many of them were put in front of the ones shown (the view stays on the same candles).
  const show = useCallback((list: Candle[], keepView: boolean, older = 0) => {
    const s = candles.current;
    if (!s) return;
    const range = keepView ? chart.current?.timeScale().getVisibleLogicalRange() : null;
    data.current = list;
    const last = list[list.length - 1];
    if (last) {
      const d = precision(last.close);
      s.applyOptions({ priceFormat: { type: "price", precision: d, minMove: Math.pow(10, -d) } });
    }
    s.setData(list.map(barOf));
    if (range) chart.current?.timeScale().setVisibleLogicalRange({ from: range.from + older, to: range.to + older });
    redraw();
  }, [precision]);

  const key = `${symbol}|${interval}|${source ?? ""}`;
  const from = source ? `&source=${source}` : "";
  // Up to 'count' candles that opened before 'before' (none: the newest).
  const read = useCallback(async (count: number, before = 0): Promise<Candle[]> => {
    const r = await fetch(`${BASE_PATH}/api/candles?symbol=${symbol}&interval=${interval}&count=${count}${before ? `&before=${before}` : ""}${from}`, { cache: "no-store" });
    const body = await r.json();
    if (!r.ok) throw new Error(body.error || `error ${r.status}`);
    return body.candles as Candle[];
  }, [symbol, interval, from]);

  // ---- live candles: all at a market change, then the newest ones ----
  useEffect(() => {
    if (!live) return;
    let stopped = false;
    let again: ReturnType<typeof setTimeout>;
    noOlder.current = false;
    const load = async () => {
      try {
        const list = await read(PAGE);
        if (stopped) return;
        setError("");
        all.current = list;
        loadedFor.current = key;
        show(list, false);
        chart.current?.timeScale().scrollToRealTime();
      } catch (e) {
        if (stopped) return;
        setError((e as Error).message);
        again = setTimeout(load, 5000);
      }
    };
    void load();
    const tail = setInterval(async () => {
      if (document.visibilityState !== "visible") return;
      try {
        let fresh = await read(3);
        const last = data.current[data.current.length - 1];
        // Longer away than these cover (a page in the background, a broker that was silent): all that came meanwhile.
        if (last && fresh.length && fresh[0].openTime > last.openTime) fresh = await read(PAGE);
        const s = candles.current;
        if (stopped || !s || !data.current.length || loadedFor.current !== key) return;
        const list = data.current.slice();
        let changedOlder = false;
        for (const c of fresh) {
          const i = list.findIndex((x) => x.openTime === c.openTime);
          if (i >= 0) {
            const o = list[i];
            const same = o.open === c.open && o.high === c.high && o.low === c.low && o.close === c.close && o.closed === c.closed;
            if (!same) {
              changedOlder = changedOlder || i < list.length - 1;
              list[i] = c;
            }
          } else if (c.openTime > list[list.length - 1].openTime) list.push(c);
        }
        all.current = list;
        if (changedOlder) {
          show(list, true); // a candle before the newest one changed (it closed): draw them again
        } else {
          const longer = list.length !== data.current.length;
          data.current = list;
          s.update(barOf(list[list.length - 1]));
          if (longer) redraw();
        }
      } catch {
        /* the next one */
      }
    }, 5000);
    return () => {
      stopped = true;
      clearTimeout(again);
      clearInterval(tail);
    };
  }, [key, live, read, show]);

  // ---- older candles when the chart reaches its left edge ----
  useEffect(() => {
    const c = chart.current;
    if (!c) return;
    const handler = async (range: { from: number; to: number } | null) => {
      if (!range || range.from > 10 || loadingOlder.current || noOlder.current || !data.current.length || loadedFor.current !== key) return;
      loadingOlder.current = true;
      try {
        const first = all.current[0].openTime;
        const older = (await read(PAGE, first)).filter((x) => x.openTime < first);
        if (loadedFor.current !== key || all.current[0]?.openTime !== first) return; // other candles were loaded meanwhile
        if (!older.length) noOlder.current = true;
        else {
          all.current = [...older, ...all.current];
          show([...older, ...data.current], true, older.length);
        }
      } catch {
        /* at the next move of the chart */
      } finally {
        loadingOlder.current = false;
      }
    };
    c.timeScale().subscribeVisibleLogicalRangeChange(handler);
    return () => c.timeScale().unsubscribeVisibleLogicalRangeChange(handler);
  }, [key, read, show]);

  // ---- bar replay: the candles up to the moment replayed ----
  // Closed candles only. More are read ahead of the moment before it gets
  // there; 'newest': when there were none after the last one loaded.
  const newest = useRef(0);
  const ahead = useRef({ busy: false, failed: 0 });
  const readAhead = useCallback(async () => {
    const last = all.current[all.current.length - 1];
    const now = Date.now();
    if (ahead.current.busy || !last || loadedFor.current !== key || now - ahead.current.failed < 3000 || now - newest.current < stepRef.current) return;
    ahead.current.busy = true;
    try {
      const fresh = await candlesAfter(read, last, intervalMs(interval), now);
      if (loadedFor.current !== key || all.current[all.current.length - 1] !== last) return;
      if (fresh.length) all.current = [...all.current, ...fresh];
      else newest.current = now;
    } catch {
      ahead.current.failed = Date.now();
    } finally {
      ahead.current.busy = false;
    }
  }, [key, read, interval]);

  const reveal = useCallback((until: number, keepView: boolean) => {
    const s = candles.current, c = chart.current;
    if (!s || !c) return;
    const then = closedBy(all.current, until, stepRef.current), now = data.current;
    const n = then.length, m = now.length;
    const goesOn = keepView && m > 0 && n >= m && then[0].openTime === now[0].openTime && then[m - 1] === now[m - 1];
    if (goesOn && n === m + 1) {
      data.current = then;
      s.update(barOf(then[m]));
      redraw();
    } else if (!goesOn || n !== m) {
      // The candle chosen stays where it was; one that is out of view (or nearly) comes to the right with those
      // before it. Measured before the candles change: the chart applies a new range only at its next frame.
      const range = c.timeScale().getVisibleLogicalRange();
      const wide = range ? range.to - range.from : 120;
      const stays = keepView && range !== null && n - 1 >= range.from + wide * 0.1 && n - 1 <= range.to;
      show(then, stays);
      if (n && !stays) c.timeScale().setVisibleLogicalRange({ from: n - 1 - wide * 0.75, to: n - 1 + wide * 0.25 });
    }
    if (all.current.length - n < 100) void readAhead();
  }, [show, readAhead]);

  useEffect(() => {
    if (!at) return;
    const step = intervalMs(interval);
    if (loadedFor.current === key && all.current.length && !all.current[all.current.length - 1].closed) all.current = all.current.filter((c) => c.closed);
    const list = loadedFor.current === key ? all.current : [];
    if (list.length && list[0].openTime + step <= at && at - (list[list.length - 1].openTime + step) <= 900 * step) {
      setError("");
      reveal(at, true);
      return;
    }
    // Another market, timeframe or time than what is loaded: the candles around it.
    let gone = false;
    const around = async () => {
      let got = (await read(PAGE, Math.min(Date.now(), at + (PAGE / 2) * step))).filter((c) => c.closed);
      const none = !got.length || got[0].openTime + step > at;
      const leads = replay.owner() === interval;
      if (none && leads && !gone) got = await firstCandles(read, step, Date.now());
      if (gone) return;
      all.current = got;
      loadedFor.current = key;
      noOlder.current = none;
      newest.current = 0;
      if (none && leads && got.length) {
        data.current = [];
        replay.start(got[0].openTime + Math.max(step, 86_400_000), `There are no ${interval} candles that far back: this is the first day there is.`);
        return;
      }
      setError(none ? `There are no ${interval} candles that far back.` : "");
      reveal(at, false);
    };
    around().catch((e) => { if (!gone) setError((e as Error).message); });
    return () => { gone = true; };
  }, [at, key, interval, read, reveal]);

  // This chart takes part in the page's replay: it says when its next candle closed.
  useEffect(() => replay.join(interval, {
    symbol, step: intervalMs(interval),
    next: (from) => {
      if (loadedFor.current !== key) return "loading";
      const step = intervalMs(interval);
      const c = all.current[closedBy(all.current, from, step).length];
      if (c?.closed) return c.openTime + step;
      if (Date.now() - newest.current < step) return "end";
      void readAhead();
      return "loading";
    },
  }), [key, symbol, interval, readAhead]);

  // The setups as they stood then (/api/replay), read ahead too.
  const points = useRef<{ key: string; from: number; until: number; list: ReplayPoint[]; trades: ReplayTrade[] } | null>(null);
  const asking = useRef({ busy: false, failed: 0 });
  useEffect(() => {
    if (!at) { points.current = null; return; }
    const step = intervalMs(interval);
    const p = points.current;
    const held = p !== null && p.key === key && at >= p.from && at <= p.until;
    if (held && (p.until - at > 80 * step || Date.now() - p.until < 2 * step)) return;
    if (asking.current.busy || Date.now() - asking.current.failed < 5000) return;
    asking.current.busy = true;
    const start = held ? p.until : at;
    void (async () => {
      try {
        const r = await fetch(`${BASE_PATH}/api/replay?symbol=${symbol}&interval=${interval}&at=${start}${from}`, { cache: "no-store" });
        const body = await r.json() as { points: ReplayPoint[]; trades: ReplayTrade[]; until: number };
        if (!r.ok) throw new Error();
        points.current = held ? { ...p, until: body.until, list: [...p.list, ...body.points], trades: joinTrades(p.trades, body.trades, start) }
          : { key, from: start, until: body.until, list: body.points, trades: body.trades };
        asking.current.failed = 0;
      } catch {
        asking.current.failed = Date.now(); // the candles play on without them; asked again in a moment
        setTimeout(redraw, 5100);
      } finally {
        asking.current.busy = false;
        redraw();
      }
    })();
  }, [at, version, key, symbol, interval, from]);

  // Choosing the starting point: the line follows the pointer; a click on a candle starts there.
  const picking = replaying && session.picking;
  useEffect(() => {
    const c = chart.current;
    if (!picking || !c) return;
    const step = intervalMs(interval);
    const closeAt = (logical: number | undefined): number => {
      const closed = closedBy(data.current, Infinity, step);
      if (logical === undefined || !closed.length) return 0;
      return closed[Math.max(0, Math.min(closed.length - 1, Math.round(logical)))].openTime + step;
    };
    const move = (p: { point?: unknown; logical?: number }) => replay.point(p.point ? closeAt(p.logical) : 0, interval);
    const click = (p: { logical?: number }) => {
      const start = closeAt(p.logical);
      if (start) replay.start(start);
    };
    c.subscribeCrosshairMove(move);
    c.subscribeClick(click);
    return () => {
      c.unsubscribeCrosshairMove(move);
      c.unsubscribeClick(click);
      replay.point(0, interval);
    };
  }, [picking, interval]);
  const lineAt = useCallback((time: number, bring: boolean): number | null => {
    const c = chart.current;
    const i = closedBy(data.current, time, stepRef.current).length - 1;
    if (!c || i < 0) return null;
    const range = c.timeScale().getVisibleLogicalRange();
    if (bring && range && (i < range.from || i > range.to)) {
      const wide = range.to - range.from;
      c.timeScale().setVisibleLogicalRange({ from: i - wide * 0.6, to: i + wide * 0.4 });
    }
    return c.timeScale().logicalToCoordinate(i as Logical);
  }, []);
  const randomBar = useCallback(() => {
    const c = randomCandle(all.current);
    if (c) replay.start(c.openTime + stepRef.current);
  }, []);
  const firstDay = useCallback(async () => {
    try {
      const list = await firstCandles(read, intervalMs(interval), Date.now());
      if (!list.length) return;
      all.current = list;
      loadedFor.current = key;
      noOlder.current = true;
      newest.current = 0;
      data.current = [];
      replay.start(list[0].openTime + Math.max(intervalMs(interval), 86_400_000));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [read, key, interval]);

  // ---- the setup and the trades on top ----
  useEffect(() => {
    const c = chart.current, s = candles.current;
    if (!c || !s) return;
    for (const line of overlay.current) c.removeSeries(line);
    overlay.current = [];
    const step = intervalMs(interval);
    // While replaying: the setup and the trades as they were at the newest candle shown.
    const then = at && data.current.length ? data.current[data.current.length - 1].openTime + step : at;
    const { trades, positions } = at ? tradesThen(liveTrades, livePositions, then) : { trades: liveTrades, positions: livePositions };
    const point = at && points.current?.key === key && at >= points.current.from && at <= points.current.until ? pointAt(points.current.list, then) : null;
    const setup = at ? point?.sbt ?? null : liveSetup, qml = at ? point?.qml ?? null : liveQml;
    const lastTime = data.current.length ? data.current[data.current.length - 1].openTime : Date.now();
    const segment = (from: number, to: number, value: number, color: string, style = LineStyle.Solid, width: 1 | 2 = 1) => {
      if (!(value > 0) || !(to > from)) return;
      const line = c.addSeries(LineSeries, {
        color, lineWidth: width, lineStyle: style, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
      });
      line.setData([{ time: sec(from), value }, { time: sec(to), value }]);
      overlay.current.push(line);
    };
    const marks: SeriesMarker<Time>[] = [];
    const onChart = (t: number) => data.current.length && t >= data.current[0].openTime && t <= lastTime;
    // A time on one of the loaded candles (the boxes start at a candle).
    const snap = (t: number) => data.current.find((x) => x.openTime >= t)?.openTime ?? lastTime;
    const boxes: ZoneBox[] = [];
    // While replaying, each trade as a box from its entry candle to its end:
    // entry to target green, entry to stop red. Solid: the account's own trade;
    // dashed: a setup that became a trade by the rules and the account did not take.
    // Once it ended, the side it ended on is the stronger one.
    const own = [
      ...positions.map((p) => ({ ...p, closed: 0, won: false })),
      ...trades.map((t) => ({ ...t, stop: t.firstStop, closed: t.closedAt, won: isWin(t) })),
    ].filter((t) => at > 0 && t.symbol === symbol && (!t.interval || t.interval === interval));
    const openedIn = (t: { openedAt: number }) => Math.floor(t.openedAt / step) * step;
    const made = !at || points.current?.key !== key ? []
      : setupsThen(points.current.trades, data.current, step).filter((t) => !own.some((o) => o.side === t.side && openedIn(o) === t.entryTime));
    const tradeBox = (t: { side: string; entry: number; stop: number; target: number }, from: number, to: number, won: boolean, dashed: boolean, words: boolean) => {
      if (!(t.stop > 0 && t.target > 0) || from > lastTime || (to > 0 && to < data.current[0].openTime)) return;
      const buy = t.side === "buy", risk = Math.abs(t.entry - t.stop), open = to === 0;
      const box = (level: number, color: string, label: string, labelAbove: boolean) => boxes.push({
        from: snap(from), to: open ? undefined : snap(to), bars: true, fit: open, dashed, color, strength: open ? 0.2 : won === (color === UP) ? 0.22 : 0.05,
        top: Math.max(t.entry, level), bottom: Math.min(t.entry, level), label: words ? label : "", labelAbove,
      });
      box(t.target, UP, `TP ${price(t.target)}${risk > 0 ? ` · ${(Math.abs(t.target - t.entry) / risk).toFixed(1)}R` : ""}`, buy);
      box(t.stop, DOWN, `SL ${price(t.stop)}`, !buy);
    };
    if (data.current.length) {
      for (const t of own.slice(0, 60)) tradeBox({ ...t, target: t.takeProfit }, openedIn(t), t.closed && Math.floor(t.closed / step) * step, t.won, false, false);
      for (const t of made.slice(-100)) {
        const buy = t.side === "buy";
        tradeBox(t, t.entryTime, t.result ? t.end : 0, t.result === "target", true, !t.result);
        marks.push({ time: sec(t.entryTime), position: buy ? "belowBar" : "aboveBar", color: buy ? UP : DOWN, shape: buy ? "arrowUp" : "arrowDown",
                     text: `${buy ? "BUY" : "SELL"} ${t.model}${t.result ? "" : ` · ${price(t.entry)}`}` });
        if (t.result) marks.push({ time: sec(t.end), position: buy === (t.result === "target") ? "aboveBar" : "belowBar", color: t.result === "target" ? UP : DOWN, shape: "circle",
                                   text: t.result === "target" ? "TP" : "SL" });
      }
    }
    // Before the entry: where the stop would be.
    const plan = at ? point?.plan ?? null : null;
    const planLine = (from: number, buy: boolean) => {
      if (plan && data.current.length) boxes.push({ from: snap(from), top: plan.stop, bottom: plan.stop, color: DOWN, strength: 0.5, dashed: true, label: `SL ${price(plan.stop)} (planned)`, labelAbove: !buy });
    };
    if (setup) {
      const bull = setup.direction === "bullish";
      const tone = bull ? UP : DOWN;
      const end = Math.max(lastTime, setup.updated);
      // The area the setup is waiting for, shaded, and what has to happen there.
      if (setup.zone.top > 0 && data.current.length) {
        const nine = setup.model === 9 || setup.model === 10;
        const open = setup.status === "armed" || setup.status === "triggered";
        const side = bull ? "BUY" : "SELL";
        const title = setup.zoneName.charAt(0).toUpperCase() + setup.zoneName.slice(1);
        const label = at && setup.entryTime > 0 ? title // the trade's own box and markers say the rest
          : setup.status === "entered" ? `${title} · ${side} entered`
          : !open ? `${title} · ${DONE[setup.status] ?? setup.status}`
          : setup.status === "triggered" ? `${title} · ${side} at the next candle's open`
          : nine ? `${title} · step 2: ${side} when a candle closes inside ${wickTest ? `or ${bull ? "above" : "below"} ` : ""}this box`
          : touchEntry ? `${title} · ${side} at the first touch of the ${bull ? "top" : "bottom"} line`
          : wickTest ? `${title} · ${side} at the next open, after a candle reaches it and does not close ${bull ? "below" : "above"} it`
          : `${title} · ${side} at the next open, after the test candle closes inside`;
        boxes.push({
          from: snap(setup.zone.time), top: setup.zone.top, bottom: setup.zone.bottom, color: tone,
          strength: open || setup.status === "entered" ? 0.16 : 0.06, label, labelAbove: bull,
          edge: open && !nine && touchEntry ? (bull ? "top" : "bottom") : undefined,
        });
        if (setup.gap && setup.gap.top > setup.gap.bottom) {
          boxes.push({
            from: snap(setup.gap.time), top: setup.gap.top, bottom: setup.gap.bottom, color: BLUE, strength: 0.13, dashed: true,
            label: nine ? (open && !setup.retest ? `Previous PD array · step 1: price ${bull ? "comes down" : "goes up"} into this box first` : "Previous PD array") : "Fair value gap",
            labelAbove: nine ? !bull : bull,
          });
        }
        // Model 10's mitigation (the test of the area of 2 before the BOS): a
        // sweep beyond it, then a close in the area, is the other way in.
        const mit = setup.mitigation;
        if (mit && mit.price > 0) {
          const either = !!(setup.gap && setup.gap.top > setup.gap.bottom);
          const beyond = bull ? "below" : "above";
          const text = !open || setup.retest ? "Mitigation"
            : mit.swept ? `Mitigation · swept ${beyond} (${mit.sweep.toFixed(precision(mit.sweep))}): ${side} when a candle closes in the area`
            : either ? `Mitigation · or step 1: price sweeps ${beyond} this line`
            : `Mitigation · step 1: price sweeps ${beyond} this line first`;
          boxes.push({
            from: snap(setup.zone.time), top: mit.price, bottom: mit.price, color: "#d29cff", strength: 0.5, dashed: true,
            label: text, labelAbove: !bull,
          });
        }
      }
      if (setup.level1) segment(setup.level1.time, Math.max(setup.bos?.time ?? end, setup.level1.time + step), setup.level1.price, MUTED, LineStyle.Dotted);
      if (setup.level3) segment(setup.level3.time, Math.max(end, setup.level3.time + step), setup.level3.price, MUTED, setup.level3Confirmed ? LineStyle.Dotted : LineStyle.Dashed);
      // The take profit: Level 3's body (the dotted line above is Level 3 itself, its wick).
      // While replaying, a trade's box shows it.
      if (setup.level3 && setup.target > 0 && data.current.length && !(at && setup.entryTime > 0)) {
        const body = Math.abs(setup.target - setup.level3Body) < 1e-12;
        // From the candle of the leg whose body it is (not always the one with the furthest wick, mark 3).
        const since = setup.bos?.time ?? setup.level3.time, until = Math.max(setup.level3.time, setup.retest?.time ?? 0, setup.updated);
        const made = data.current.find((c) => c.openTime >= since && c.openTime <= until
          && Math.abs((bull ? Math.max(c.open, c.close) : Math.min(c.open, c.close)) - setup.level3Body) < 1e-9);
        boxes.push({
          from: snap(made?.openTime ?? setup.level3.time), top: setup.target, bottom: setup.target, color: UP, strength: 0.5,
          label: `TP ${setup.target.toFixed(precision(setup.target))}${body ? " · Level 3 body"
            : setup.targetMovedFrom ? ` · your TP (Level 3 body ${setup.targetMovedFrom.toFixed(precision(setup.targetMovedFrom))})` : ""}`, labelAbove: !bull,
        });
      }
      if (setup.inducement) segment(setup.inducement.time, Math.max(end, setup.inducement.time + step), setup.inducement.price, "#ffc35c", LineStyle.Dashed);
      const pt = (p: { time: number } | null, text: string, above: boolean, color = MUTED) => {
        if (p && onChart(p.time)) marks.push({ time: sec(p.time), position: above ? "aboveBar" : "belowBar", color, shape: "circle", text });
      };
      // The 5 waves rule: this break is the fifth wave's (W5), its Level 1 wave 3
      // and its Level 2 wave 4; waves 1 and 2 while the bot still has them.
      const fifth = setup.waves !== undefined;
      pt(setup.level1, fifth ? "W3 · 1" : "1", bull);
      pt(setup.level2, fifth ? "W4 · 2" : "2", !bull);
      pt(setup.level3, "3", bull);
      if (setup.waves) {
        pt(setup.waves.wave1, "W1", bull, ACCENT);
        pt(setup.waves.wave2, "W2", !bull, ACCENT);
      }
      if (setup.bos && onChart(setup.bos.time))
        marks.push({ time: sec(setup.bos.time), position: bull ? "aboveBar" : "belowBar", color: ACCENT, shape: "square", text: fifth ? "W5 · BOS" : "BOS" });
      if (setup.retest && onChart(setup.retest.time))
        marks.push({ time: sec(setup.retest.time), position: bull ? "belowBar" : "aboveBar", color: tone, shape: "circle", text: at && setup.entryTime > 0 ? "" : "test" }); // the entry's words stand next to it
      // The strategy's own entry, only when no paper trade was made of it (the
      // trade's marker shows a traded one): never read as a second trade.
      // While replaying, the trade's box and marker above show it.
      if (setup.entryTime > 0 && onChart(setup.entryTime) && !setup.traded && !at) {
        const why = setup.outcome.startsWith("Missed") ? "missed" : "not traded";
        marks.push({ time: sec(setup.entryTime), position: bull ? "belowBar" : "aboveBar", color: MUTED, shape: "circle", text: `${bull ? "BUY" : "SELL"} ${setup.label} entry · ${why}` });
      }
      planLine(setup.zone.time, bull);
    }
    // The paper trades on this market, made on live prices.
    const bar = (t: number) => Math.floor(t / step) * step;
    // This chart's timeframe only (a trade kept from before trades had one shows on every chart).
    for (const t of trades.filter((x) => x.symbol === symbol && (!x.interval || x.interval === interval)).slice(0, 60)) {
      const buy = t.side === "buy";
      if (onChart(bar(t.openedAt)))
        marks.push({ time: sec(bar(t.openedAt)), position: buy ? "belowBar" : "aboveBar", color: buy ? UP : DOWN, shape: buy ? "arrowUp" : "arrowDown",
                     text: `${buy ? "BUY" : "SELL"}${t.model ? ` ${t.model}` : ""}`, id: `t${t.id}` });
      if (onChart(bar(t.closedAt)))
        marks.push({ time: sec(bar(t.closedAt)), position: buy ? "aboveBar" : "belowBar", color: t.pnl >= 0 || isWin(t) ? UP : DOWN, shape: "circle",
                     text: t.reason === "take_profit" ? "TP" : t.reason === "stop_loss" ? "SL" : t.reason === "break_even" ? "BE" : t.reason === "trailing_stop" ? "TS" : "exit", id: `x${t.id}` });
    }
    const priceLines: ReturnType<typeof s.createPriceLine>[] = [];
    for (const p of positions.filter((x) => x.symbol === symbol && (!x.interval || x.interval === interval))) {
      const buy = p.side === "buy";
      if (onChart(bar(p.openedAt)))
        marks.push({ time: sec(bar(p.openedAt)), position: buy ? "belowBar" : "aboveBar", color: ACCENT, shape: buy ? "arrowUp" : "arrowDown",
                     text: `${buy ? "BUY" : "SELL"}${p.model ? ` ${p.model}` : ""}`, id: `p${p.id}` });
      priceLines.push(s.createPriceLine({ price: p.entry, color: ACCENT, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: "Entry" }));
      // The open trade's stop and target, whatever timeframe it was made on.
      // A stop moved to break-even or trailing past it is drawn green, with where it stands.
      const moved = p.locked !== null && p.locked !== undefined;
      if (p.stop > 0) priceLines.push(s.createPriceLine({ price: p.stop, color: moved ? UP : DOWN, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true,
        title: !moved ? "SL" : p.locked === 0 ? "SL (BE)" : `SL (trail +${p.locked}R)` }));
      if (p.takeProfit > 0) priceLines.push(s.createPriceLine({ price: p.takeProfit, color: UP, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: "TP" }));
      // Where the trailing stop moves the stop next (Risk Manager → Lock 1:1 and
      // trailing stop): before it starts, at +rR (the stop jumps to that price);
      // after, at the best price so far, past which the stop follows rR behind.
      // A target closer than that comes first: the line is dimmed and says so.
      // Where break-even moves the stop to the entry (Risk Manager → Break-even):
      // a share of the way to the target. Gone once the stop is at the entry.
      if (p.breakEven) {
        priceLines.push(s.createPriceLine({
          price: p.breakEven.at, color: TRAIL, lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: true,
          title: `BE at ${+p.breakEven.pct.toFixed(0)}% to TP: SL moves to entry`,
        }));
      }
      if (p.trail) {
        const r = `${+p.trail.r.toFixed(2)}R`;
        priceLines.push(s.createPriceLine({
          price: p.trail.at, color: p.trail.beyondTarget ? TRAIL_DIM : TRAIL, lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: true,
          title: p.trail.active ? `Trail: SL follows new ${buy ? "highs" : "lows"} (${r} behind)`
            : p.trail.beyondTarget ? `Trail at +${r} (after the TP, won't apply)` : `Trail at +${r}: SL moves here`,
        }));
      }
    }
    // The QML model's structure: the live setup and the setups of the QML
    // trades on this market and timeframe (open, and the last closed ones,
    // whose boxes end at their exit). The breaker box, the Fib 50 – 61.8 %
    // zone, the MSS line and the QML level, and a trade's entry, SL and TP.
    const GOLD = "#f2c94c";
    // 'id': a trade's (or open position's) number; 'trade': a closed trade, whose
    // entry, SL and TP are drawn from its entry to its exit (an open one's are price lines).
    const drawQml = (q: QmlDraw, end: number, id: number | null, trade?: TradeView) => {
      if (!data.current.length || end < data.current[0].openTime) return;
      const live = id === null;
      const tone = q.bullish ? UP : DOWN;
      const tag = live ? "" : ` #${id}`;
      if (q.breaker && q.breaker.top > q.breaker.bottom)
        boxes.push({ from: snap(q.breaker.time), to: live ? undefined : end, top: q.breaker.top, bottom: q.breaker.bottom, color: MUTED,
                     strength: live ? 0.14 : 0.07, label: `QML breaker${tag}`, labelAbove: !q.bullish });
      if (q.golden && q.golden.top > q.golden.bottom)
        boxes.push({ from: snap(q.shiftTime || q.headTime), to: live ? undefined : end, top: q.golden.top, bottom: q.golden.bottom, color: GOLD,
                     strength: live ? 0.12 : 0.06, dashed: true, label: live && !(at && q.status === "entered") ? `Fib 50 – 61.8 % · ${q.bullish ? "BUY" : "SELL"} after a ${q.bullish ? "bullish" : "bearish"} close out of the zone` : `Fib 50 – 61.8 %${tag}`,
                     labelAbove: q.bullish });
      if (q.shiftLevel > 0 && q.shiftLevelTime > 0) {
        segment(bar(q.shiftLevelTime), Math.max(bar(q.shiftTime), bar(q.shiftLevelTime) + step), q.shiftLevel, ACCENT, LineStyle.Dashed);
        if (onChart(bar(q.shiftTime)))
          marks.push({ time: sec(bar(q.shiftTime)), position: q.bullish ? "aboveBar" : "belowBar", color: ACCENT, shape: "square", text: "MSS" });
      }
      if (q.qml > 0 && q.qmlTime > 0) {
        segment(bar(q.qmlTime), Math.max(live ? lastTime : end, bar(q.qmlTime) + step), q.qml, "#d29cff", LineStyle.Dotted);
        if (onChart(bar(q.qmlTime)))
          marks.push({ time: sec(bar(q.qmlTime)), position: q.bullish ? "belowBar" : "aboveBar", color: "#d29cff", shape: "circle", text: "QML" });
      }
      if (q.headTime > 0 && onChart(bar(q.headTime)))
        marks.push({ time: sec(bar(q.headTime)), position: q.bullish ? "belowBar" : "aboveBar", color: tone, shape: "circle", text: "head" });
      if (trade && !at) {
        const from = bar(trade.openedAt);
        segment(from, Math.max(end, from + step), trade.entry, ACCENT, LineStyle.Dotted);
        segment(from, Math.max(end, from + step), trade.stop, DOWN, LineStyle.Dashed);
        segment(from, Math.max(end, from + step), trade.takeProfit, UP, LineStyle.Dashed);
      } else if (live && q.target > 0 && q.shiftTime > 0) {
        segment(bar(q.shiftTime), Math.max(lastTime, bar(q.shiftTime) + step), q.target, UP, LineStyle.Dashed);
      }
    };
    const same = (a: QmlDraw, b: QmlDraw) => a.headTime === b.headTime && a.shiftTime === b.shiftTime;
    const qmlPositions = positions.filter((x) => x.symbol === symbol && x.interval === interval && x.qml);
    const qmlTrades = trades.filter((x) => x.symbol === symbol && x.interval === interval && x.qml).slice(0, 10);
    for (const t of qmlTrades) drawQml(t.qml!, bar(t.closedAt), t.id, t);
    for (const p of qmlPositions) drawQml(p.qml!, lastTime, p.id);
    // While replaying, one whose trade ended is only its box.
    const over = qml && made.some((t) => t.result && t.id === `qml:${qml.bullish ? "bullish" : "bearish"}:${qml.headTime}:${qml.shiftTime}`);
    if (qml && !over && ![...qmlPositions, ...qmlTrades].some((x) => same(x.qml!, qml))) {
      drawQml(qml, lastTime, null);
      planLine(qml.headTime, qml.bullish);
    }
    marks.sort((a, b) => (a.time as number) - (b.time as number));
    markers.current?.setMarkers(marks);
    zones.current?.set(boxes);
    return () => {
      for (const l of priceLines) s.removePriceLine(l);
    };
  }, [liveSetup, liveTrades, livePositions, liveQml, symbol, interval, key, version, at, touchEntry, wickTest, precision]);

  // ---- the measure tool (as on TradingView) ----
  // Shift + drag, or drag after "Measure": a box from the first point to the
  // second with the change in price, per cent and pips, and the bars and time
  // between them. It stays until the next click on the chart or Escape; the
  // chart does not pan or zoom while it is drawn.
  const clearMeasure = useRef<() => void>(() => undefined);
  useEffect(() => {
    const el = canvas.current, c = chart.current, s = candles.current;
    if (!el || !c || !s) return;
    let from: MeasurePoint | null = null;
    let dragging = false, shown = false;
    const pointAt = (clientX: number, clientY: number): MeasurePoint | null => {
      const r = el.getBoundingClientRect();
      const logical = c.timeScale().coordinateToLogical(clientX - r.left);
      const p = s.coordinateToPrice(clientY - r.top);
      if (logical === null || p === null || !data.current.length) return null;
      return { time: timeOfIndex(data.current, stepRef.current, Math.round(logical)), price: p };
    };
    const draw = (to: MeasurePoint) => {
      if (!from) return;
      const i1 = indexOfTime(data.current, stepRef.current, from.time) ?? 0;
      const i2 = indexOfTime(data.current, stepRef.current, to.time) ?? 0;
      ruler.current?.set(from, to, measureLines(measure(symbolRef.current, from, to, i2 - i1)));
    };
    const end = () => {
      if (!dragging) return;
      dragging = false;
      c.applyOptions({ handleScroll: true, handleScale: true });
      setMeasuring(false);
    };
    const clear = () => {
      end();
      from = null;
      shown = false;
      ruler.current?.set(null, null);
    };
    clearMeasure.current = clear;
    const begin = (clientX: number, clientY: number) => {
      const p = pointAt(clientX, clientY);
      if (!p) return;
      from = p;
      dragging = shown = true;
      c.applyOptions({ handleScroll: false, handleScale: false });
      draw(p);
    };
    const move = (clientX: number, clientY: number) => {
      if (!dragging) return;
      const p = pointAt(clientX, clientY);
      if (p) draw(p);
    };
    const mouseDown = (e: MouseEvent) => {
      if (e.button !== 0) return;
      if (e.shiftKey || measuringRef.current) {
        // Not to the chart: it would pan.
        e.preventDefault();
        e.stopPropagation();
        begin(e.clientX, e.clientY);
      } else if (shown) clear();
    };
    const mouseMove = (e: MouseEvent) => move(e.clientX, e.clientY);
    const touchStart = (e: TouchEvent) => {
      if (measuringRef.current && e.touches.length === 1) {
        e.preventDefault();
        e.stopPropagation();
        begin(e.touches[0].clientX, e.touches[0].clientY);
      } else if (shown && !dragging) clear();
    };
    const touchMove = (e: TouchEvent) => {
      if (!dragging) return;
      e.preventDefault();
      e.stopPropagation();
      move(e.touches[0].clientX, e.touches[0].clientY);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (shown) clear();
      setMeasuring(false);
    };
    el.addEventListener("mousedown", mouseDown, true);
    el.addEventListener("touchstart", touchStart, { capture: true, passive: false });
    el.addEventListener("touchmove", touchMove, { capture: true, passive: false });
    window.addEventListener("mousemove", mouseMove);
    window.addEventListener("mouseup", end);
    window.addEventListener("touchend", end);
    window.addEventListener("touchcancel", end);
    window.addEventListener("keydown", key);
    return () => {
      el.removeEventListener("mousedown", mouseDown, true);
      el.removeEventListener("touchstart", touchStart, true);
      el.removeEventListener("touchmove", touchMove, true);
      window.removeEventListener("mousemove", mouseMove);
      window.removeEventListener("mouseup", end);
      window.removeEventListener("touchend", end);
      window.removeEventListener("touchcancel", end);
      window.removeEventListener("keydown", key);
    };
  }, []);
  // Another market or timeframe: the measurement belongs to the old one.
  useEffect(() => { clearMeasure.current(); }, [symbol, interval]);

  // ---- a click on a trade's marker opens its story ----
  useEffect(() => {
    const c = chart.current;
    if (!c || !onPick) return;
    const handler = (p: { hoveredObjectId?: unknown; time?: Time }) => {
      if (replay.get().picking) return; // the click chooses the replay's start
      const id = String(p.hoveredObjectId ?? "");
      if (/^[tx]\d+$/.test(id)) onPick({ kind: "trade", id: Number(id.slice(1)) });
      else if (/^p\d+$/.test(id)) onPick({ kind: "position", id: Number(id.slice(1)) });
    };
    c.subscribeClick(handler);
    return () => c.unsubscribeClick(handler);
  }, [onPick]);

  // ---- the view: back to the default zoom on the newest candles ----
  const resetView = useCallback(() => {
    const c = chart.current;
    if (!c) return;
    c.timeScale().resetTimeScale();
    c.priceScale("right").applyOptions({ autoScale: true });
    c.timeScale().scrollToRealTime();
  }, []);
  // Alt+R resets it while the pointer is on the chart.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.altKey && (e.key === "r" || e.key === "R" || e.code === "KeyR") && hovering.current) { e.preventDefault(); resetView(); }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [resetView]);
  // The right-click menu closes on any click elsewhere, a key, a scroll or a resize.
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const key = (e: KeyboardEvent) => e.key === "Escape" && close();
    const down = (e: globalThis.MouseEvent) => { if (!(e.target as HTMLElement).closest?.(".ctx-menu")) close(); };
    window.addEventListener("mousedown", down);
    window.addEventListener("keydown", key);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("mousedown", down);
      window.removeEventListener("keydown", key);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [menu]);
  const openMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const r = box.current?.getBoundingClientRect();
    const at = r && candles.current ? candles.current.coordinateToPrice(e.clientY - r.top) : null;
    setMenu({ x: Math.min(e.clientX, window.innerWidth - 230), y: Math.min(e.clientY, window.innerHeight - 170), price: at ?? null });
  };
  const newestShown = useCallback(() => data.current[data.current.length - 1], []);
  const barShown = session.on && replay.owner() === interval;

  const last = hover ?? data.current[data.current.length - 1];
  // Replaying, and the setups of this moment are not here yet.
  const waiting = at > 0 && data.current.length > 0 && !error && !(points.current?.key === key && at >= points.current.from && at <= points.current.until);
  return (
    <div className="chart-box" onContextMenu={openMenu}
         onMouseEnter={() => { hovering.current = true; }} onMouseLeave={() => { hovering.current = false; }}>
      <div className="chart-head">
        <span className="chart-legend mono">
          {last ? <><b>O</b> {price(last.open)} <b>H</b> {price(last.high)} <b>L</b> {price(last.low)} <b>C</b> <span className={last.close >= last.open ? "up" : "down"}>{price(last.close)}</span></> : "Loading candles…"}
        </span>
        <span className="spacer" />
        {at > 0
          ? <span className="replay-status" title="The chart shows this moment, not the market now (UTC, as on its time axis)"><ReplayIcon /><span>Replay</span> <b className="mono">{data.current.length ? replayTime(data.current[data.current.length - 1].openTime) : "…"}</b></span>
          : data.current.length > 0 && <Countdown key={`${symbol}-${interval}`} interval={interval} newest={newestShown} series={candles} chart={chart} />}
        <button className={`chart-reset${replaying ? " on" : ""}`} aria-label="Bar replay" aria-pressed={replaying} onClick={() => (replaying ? replay.close() : replay.open(interval))}
                title="Bar replay: go back to a past candle and play the market again from there">
          <ReplayIcon /><span>Replay</span>
        </button>
        <button className={`chart-reset${measuring ? " on" : ""}`} aria-pressed={measuring} onClick={() => setMeasuring((m) => !m)}
                title="Measure price, pips, bars and time: drag on the chart (or hold Shift and drag, without this button). Esc removes it.">
          <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden><path d="M2.5 11.5 11.5 2.5l2 2-9 9zM5 9l1.2 1.2M7 7l1.2 1.2M9 5l1.2 1.2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg>
          <span>Measure</span>
        </button>
        <button className="chart-reset" aria-label="Reset view" onClick={resetView} title="Reset the chart's view (Alt+R; also on the right-click menu)">
          <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden><path d="M3 8a5 5 0 1 0 1.6-3.7M3 2.5v2.3h2.3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
          <span>Reset view</span>
        </button>
      </div>
      <div ref={canvas} className={`chart-canvas${measuring ? " measuring" : ""}${barShown ? " with-replay" : ""}${picking ? " picking" : ""}`}>
        {error && <div className="notice error" style={{ position: "absolute", top: 8, left: 10, right: 10, zIndex: 4 }}>{error}</div>}
        <div ref={box} style={{ position: "absolute", inset: 0 }} aria-label={`Candlestick chart of ${symbol}, ${interval}`} role="img" />
        {picking && <StartLine name={interval} x={lineAt} />}
        {waiting && <div className="replay-reading" role="status">{asking.current.failed ? "The trade setups could not be read. Trying again…" : "Reading the trade setups…"}</div>}
      </div>
      {barShown && <ReplayBar symbol={symbol} last={data.current[data.current.length - 1]?.openTime ?? 0} onRandom={randomBar} onFirst={firstDay} />}
      {menu && createPortal(
        <div className="ctx-menu" role="menu" style={{ left: menu.x, top: menu.y }} onContextMenu={(e) => e.preventDefault()}>
          <div className="ctx-title">{displayName(symbol)} · {interval}</div>
          <button role="menuitem" className="ctx-item" onClick={() => { resetView(); setMenu(null); }}>
            <span>Reset chart view</span><kbd>Alt+R</kbd>
          </button>
          <button role="menuitem" className="ctx-item" onClick={() => { chart.current?.timeScale().scrollToRealTime(); setMenu(null); }}>
            <span>Go to the newest candle</span>
          </button>
          <button role="menuitem" className="ctx-item" onClick={() => { setMeasuring(true); setMenu(null); }}>
            <span>Measure</span><kbd>Shift+drag</kbd>
          </button>
          {menu.price !== null && (
            <button role="menuitem" className="ctx-item" onClick={() => {
              void navigator.clipboard?.writeText(price(menu.price)).catch(() => undefined);
              setMenu(null);
            }}>
              <span>Copy price {price(menu.price)}</span>
            </button>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}
