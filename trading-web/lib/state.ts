// SPDX-License-Identifier: GPL-3.0-or-later
// The one state object the browser reads (GET /api/state).
import { breakEvenLine, firstStopOf, lockedOf, modeOf, trailLine, type Trail } from "./trail";
import { signInRequired } from "./auth";
import { activity, currentUser, databaseKind, databaseStatus, equityPoints, getJson } from "./db";
import { accountViewOf, drawdownPct, moveValue, notionalOf } from "./core";
import { forDevice, loadAccount, marketKey, marketState, onMarket, reviewOf, riskSettings, tickers, viewOf } from "./bot";
import { availableSources, displayName, oandaToken, offeredTimeframes, sourceFor } from "./market";
import { comingNews, heldUntil, keptCalendar, newsNear } from "./news";
import { hoursUntil } from "./hours";
import { mt5Feed } from "./market/mt5";
import { mt5Book } from "./mt5book";
import { editedOf } from "./edited";
import { modelOfReasoning } from "./report";
import { loadSettings, type Settings } from "./settings";
import { timerSeen, timerView } from "./timer";
import { resolveChart, type BrowserChoice } from "./chart";
import type { PaperAccount, Position, Trade } from "./core/paper";
import type { AppState, ChartFrame, EditedView, PositionView, QmlDraw, SetupView, SignalView, TradeView } from "./view";

// A market priced in another currency (XAU/GBP): the account holds the units
// times the dollar rate the trade opened at (kept with its story); the real
// units are the quantity divided by it. 1: priced in dollars.
export function usdRateOfStory(setup: string | undefined): number {
  try {
    const r = Number((JSON.parse(setup || "null") as { usdRate?: unknown } | null)?.usdRate);
    return r > 0 ? r : 1;
  } catch {
    return 1;
  }
}

// A QML model trade's structure, from the story kept with it (lib/bot.ts
// openQml), as the chart draws it; null for any other trade.
export function qmlOfStory(setup: string | undefined): QmlDraw | null {
  let o: Record<string, unknown> | null = null;
  try {
    o = JSON.parse(setup || "null") as Record<string, unknown> | null;
  } catch {
    return null;
  }
  if (!o || o.strategy !== "QML model") return null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const zones = Array.isArray(o.zones) ? (o.zones as { kind?: string; top?: number; bottom?: number; time?: number }[]) : [];
  const b = zones.find((z) => z.kind === "breaker");
  const shoulder = zones.find((z) => z.kind === "qml");
  const bullish = o.direction === "bullish";
  const g = o.golden as { top?: number; bottom?: number } | null | undefined;
  const breaker = b ? { top: num(b.top), bottom: num(b.bottom), time: num(b.time) } : null;
  return {
    bullish, head: num(o.head), headTime: num(o.headTime), shiftLevel: num(o.shiftLevel),
    shiftLevelTime: num(o.shiftLevelTime) || breaker?.time || num(o.headTime), shiftTime: num(o.shiftTime),
    qml: num(o.qml) || (shoulder ? num(bullish ? shoulder.bottom : shoulder.top) : 0), qmlTime: num(shoulder?.time),
    breaker, golden: g && num(g.top) > 0 ? { top: num(g.top), bottom: num(g.bottom) } : null, target: num(o.target), status: "traded",
  };
}

function editedViewOf(setup: string): EditedView | null {
  const e = editedOf(setup);
  return e && { at: e.at, mode: e.mode, value: e.value, exit: e.was.exit, reason: e.was.reason, pnl: e.was.pnl, closedAt: e.was.closedAt };
}

/** A closed trade as the browser lists it. */
export function tradeViewOf(t: Trade): TradeView {
  return {
    id: t.id, symbol: t.symbol, name: displayName(t.symbol), side: t.isLong ? "buy" : "sell", quantity: t.quantity / usdRateOfStory(t.setup), entry: t.entry,
    exit: t.exit, stop: t.stop, firstStop: firstStopOf(t.setup) || t.stop, takeProfit: t.takeProfit, openedAt: t.openedAt, closedAt: t.closedAt, pnl: t.pnl, pnlPct: t.pnlPct,
    fees: t.fees, reason: t.reason, model: modelOfReasoning(t.reasoning), interval: t.interval, qml: qmlOfStory(t.setup), edited: editedViewOf(t.setup),
  };
}

// The open trades. 'trails': the bot's record of each one's stop (bot:trail).
export function positionViewsOf(account: PaperAccount, trails: Record<string, Trail>, settings: Settings): PositionView[] {
  return account.positions().map((p) => {
    const price = p.lastPrice > 0 ? p.lastPrice : p.entry;
    const pnl = moveValue(p.inverse, p.entry, price, p.quantity) * (p.isLong ? 1 : -1);
    const value = notionalOf(p.inverse, p.entry, p.quantity);
    const trail = trails[p.id];
    return {
      id: p.id, symbol: p.symbol, name: displayName(p.symbol), side: p.isLong ? "buy" : "sell", quantity: p.quantity / usdRateOfStory(p.setup), entry: p.entry,
      price, stop: p.stop, takeProfit: p.takeProfit, value, pnl, pnlPct: value > 0 ? (pnl / value) * 100 : 0, openedAt: p.openedAt,
      model: modelOfReasoning(p.reasoning), interval: p.interval, reasoning: p.reasoning,
      firstStop: trail?.first ?? (firstStopOf(p.setup) || p.stop), stopMode: modeOf(trail), locked: lockedOf(p), qml: qmlOfStory(p.setup),
      trail: trailLine(p, trail, settings.risk.trail_r),
      breakEven: modeOf(trail) === "auto" ? breakEvenLine(p, settings.risk.breakeven_pct) : null,
    };
  });
}

export function hasNvidiaKey(): boolean {
  return (process.env.NVIDIA_API_KEY ?? "").trim().length > 0;
}

// 'wanted': this browser's chart (its own market and timeframe, from its
// cookie) and its own strategy timeframe; the strategy's setups are those of
// that timeframe, and 'settings' shows it (the other settings are shared).
export async function buildState(wanted: BrowserChoice = {}): Promise<AppState> {
  const now = Date.now();
  const shared = forDevice(await loadSettings(), wanted.strategy);
  const chart = resolveChart(shared.watchlist[shared.source] ?? [], { symbol: shared.symbol, interval: shared.interval }, wanted, offeredTimeframes(shared));
  // The bot's view of the market on this browser's chart.
  const settings = onMarket(shared, chart.symbol);
  const src = sourceFor(settings.source);
  const [view, state, acc, prices, log, curve, calendar, timer, mt5] = await Promise.all([
    viewOf(settings), marketState(settings), loadAccount(settings), tickers(settings), activity(150),
    equityPoints(600), keptCalendar(), timerSeen(),
    // Nothing else on the page waits for the MT5: without its figures the website's own account is shown.
    mt5Book(currentUser(), now).catch((e: Error) => { console.error("mt5 book:", e.message); return null; }),
  ]);
  const viewError = view ? "" : (await getJson<{ error: string } | null>(`view-error:${marketKey(settings)}`, null))?.error ?? "";
  const account = acc.account;
  // The trailing stop's record of each open trade (lib/bot.ts: the best price so far).
  const trails = account.positions().length ? await getJson<Record<string, Trail>>("bot:trail", {}) : {};
  const stats = account.stats();
  const accView = accountViewOf(account, settings.symbol, now, { halted: acc.halted });
  const positions = positionViewsOf(account, trails, settings);
  // An open trade on this market made on another strategy timeframe (each
  // browser trades its own), or one whose setup is not this view's entered
  // one: the chart and the SBT panel show it, from the setup kept with it.
  const open = account.positions().find((p) => p.symbol === settings.symbol) ?? null;
  const inTrade = open && !(open.interval === settings.interval && view?.sbt?.status === "entered")
    ? { positionId: open.id, interval: open.interval, setup: setupOfPosition(open) } : null;
  const trades: TradeView[] = account.trades().slice().reverse().slice(0, 500).map(tradeViewOf);
  // Several strategy timeframes: a Strategy chart for each, the first on top,
  // each with only its own setup and its own trade (no other timeframe's).
  const frameIntervals = (shared.timeframes ?? []).length > 1 ? offeredTimeframes(shared) : [];
  const frameViews = await Promise.all(frameIntervals.map((interval) =>
    interval === settings.interval ? Promise.resolve(view) : viewOf({ ...settings, interval })));
  const recent = [...account.positions(), ...account.trades().slice(-200).reverse()];
  const frames: ChartFrame[] = frameIntervals.map((interval, i) => {
    const v = frameViews[i];
    const own = account.positions().find((p) => p.symbol === settings.symbol && p.interval === interval) ?? null;
    return {
      interval,
      sbt: withTradeTarget(v?.sbt ?? null, recent, settings.symbol, interval),
      inTrade: own && v?.sbt?.status !== "entered" ? { positionId: own.id, interval, setup: setupOfPosition(own) } : null,
      qml: (v as { qml?: QmlDraw | null } | null)?.qml ?? null,
      signal: v?.signal ?? null,
      validation: v?.validation ?? null,
    };
  });
  // What the open stops lose; a stop moved to break-even or beyond loses nothing.
  const openRisk = account.positions().reduce((sum, p) => sum + Math.max(0, -moveValue(p.inverse, p.entry, p.stop || p.entry, p.quantity) * (p.isLong ? 1 : -1)), 0);
  const unrealized = positions.reduce((sum, p) => sum + p.pnl, 0);
  const ticker = prices[settings.symbol];
  const emptySignal: SignalView = {
    state: "none", symbol: settings.symbol, symbolName: displayName(settings.symbol), interval: settings.interval, strategy: "",
    action: "hold", leaning: "hold", entry: 0, stop: 0, takeProfit: 0, rewardRisk: 0, confidence: 0, reasoning: "",
    note: "Reading the market…", time: now, allowed: false, quantity: 0, riskReason: "", checks: [], traded: false, placeable: false, outcome: "",
  };
  const review = view?.sbt ? await reviewOf(view.sbt.id) : null;
  // What the bot found on each market of the watchlist.
  const watchSymbols = settings.watchlist[settings.source] ?? [];
  const marketViews = await Promise.all(watchSymbols.map((sym) => viewOf(onMarket(settings, sym))));
  void riskSettings;
  // The news filter, as of now.
  const rules = settings.news;
  const releases = rules.enabled ? calendar.events : [];
  const named = (e: { time: number; currency: string; impact: "high" | "medium"; title: string }, markets: string[]) =>
    ({ time: e.time, currency: e.currency, impact: e.impact, title: e.title, markets: markets.map(displayName) });
  const near = newsNear(releases, settings.symbol, rules, now);
  return {
    now,
    database: databaseKind(),
    user: currentUser(),
    signIn: signInRequired(),
    databaseStatus: databaseStatus(),
    locked: false,
    source: { name: src.name, label: src.label, available: availableSources(), hasOandaToken: !!oandaToken(), demo: src.name === "demo" },
    broker: mt5Feed(now),
    settings: shared,
    chart,
    ai: { hasKey: hasNvidiaKey() },
    markets: src.markets(),
    watchlist: watchSymbols.map((sym, i) => {
      const t = prices[sym];
      const v = marketViews[i];
      return {
        symbol: sym, name: displayName(sym), price: v?.price || t?.price || 0, changePct: t?.changePct ?? 0, high: t?.high ?? 0, low: t?.low ?? 0,
        error: t?.error ?? "", newsUntil: heldUntil(releases, sym, rules, now), hoursUntil: hoursUntil(sym, settings.hours, now), setup: v?.sbt ? { label: v.sbt.label, direction: v.sbt.direction, status: v.sbt.status, shiftedFrom: v.sbt.shiftedFrom ?? "" } : null, scanned: v?.time ?? 0,
      };
    }),
    quote: {
      symbol: settings.symbol, name: displayName(settings.symbol), price: view?.price || ticker?.price || 0, changePct: ticker?.changePct ?? 0,
      candles: view?.candles ?? 0, time: view?.time ?? 0,
    },
    dataError: viewError,
    bot: { lastTick: state?.lastTick ?? 0, liveSince: state?.liveSince ?? 0, error: viewError, timer: timerView(timer, now) },
    sbt: withTradeTarget(view?.sbt ?? null, [...account.positions(), ...account.trades().slice(-200).reverse()], settings.symbol, settings.interval),
    inTrade,
    frames,
    setups: view?.setups ?? [],
    validation: view?.validation ?? null,
    pdArrays: view?.pdArrays ?? [],
    signal: view?.signal ?? emptySignal,
    review,
    news: {
      read: calendar.read, error: rules.enabled ? calendar.error : "",
      held: near ? { until: heldUntil(releases, settings.symbol, rules, now), event: named(near, [settings.symbol]) } : null,
      coming: comingNews(releases, watchSymbols, rules, now).map((e) => named(e, e.markets)),
    },
    account: {
      currency: "USD", startingBalance: account.settings().startingBalance, balance: account.balance(), equity: account.equity(),
      available: account.available(), peakEquity: account.peakEquity(), dayStartEquity: account.dayStartEquity(),
      realizedToday: accView.realizedToday, unrealized, openRisk, trades: stats.trades, wins: stats.wins, losses: stats.losses,
      winRatePct: stats.winRatePct, totalPnl: stats.totalPnl, maxDrawdownPct: stats.maxDrawdownPct,
      drawdownPct: drawdownPct(account.equity(), account.peakEquity()), halted: acc.halted,
    },
    mt5,
    positions,
    qml: (view as { qml?: QmlDraw | null } | null)?.qml ?? null,
    trades,
    activity: log,
    equityCurve: curve.map((r) => ({ t: Number(r.time), v: Number(r.value) })).reverse(),
  };
}

// The trade taken on a setup (open or closed) whose take profit you moved: the
// chart and "Why this setup" show that take profit instead of Level 3's body,
// which stays in 'targetMovedFrom'. Matched by market, timeframe, model,
// direction and entry time (the setup kept with a trade has no id).
export function withTradeTarget(s: SetupView | null, trades: Pick<Position, "symbol" | "interval" | "setup" | "takeProfit">[],
                                symbol: string, interval: string): SetupView | null {
  if (!s || !(s.entryTime > 0)) return s;
  for (const t of trades) {
    if (t.symbol !== symbol || t.interval !== interval || !(t.takeProfit > 0)) continue;
    let o: Partial<SetupView> | null = null;
    try {
      o = JSON.parse(t.setup || "null") as Partial<SetupView> | null;
    } catch {
      continue;
    }
    if (!o || o.entryTime !== s.entryTime || o.label !== s.label || o.direction !== s.direction) continue;
    if (Math.abs(t.takeProfit - s.target) <= Math.abs(s.target) * 1e-12) return s;
    return { ...s, target: t.takeProfit, targetMovedFrom: s.target };
  }
  return s;
}

// The setup an open position was opened on (kept with it as JSON when the
// strategy placed it), as the chart draws it: entered, at the trade's own
// entry, stop and target. Null when the position has none (placed by hand
// before there was one, or the text cannot be read).
export function setupOfPosition(p: Pick<Position, "id" | "setup" | "entry" | "stop" | "takeProfit" | "openedAt">): SetupView | null {
  let o: Partial<SetupView> | null = null;
  try {
    o = JSON.parse(p.setup || "null") as Partial<SetupView> | null;
  } catch {
    return null;
  }
  if (!o || typeof o !== "object" || typeof o.label !== "string" || !o.zone || typeof o.zone.top !== "number") return null;
  return {
    ...(o as SetupView),
    id: `position:${p.id}`, status: "entered", traded: true, outcome: "", updated: p.openedAt,
    entry: p.entry, stop: p.stop, target: p.takeProfit > 0 ? p.takeProfit : Number(o.target) || 0,
  };
}
