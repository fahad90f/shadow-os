// SPDX-License-Identifier: GPL-3.0-or-later
// What the server sends the browser: one state object (GET /api/state) that
// every page reads. Plain JSON; no keys or tokens are ever part of it.
import type { EditMode } from "./edited";
import type { Settings } from "./settings";
import type { SourceName } from "./market/types";
import type { Mt5Book } from "./mt5book";
import type { TimerView } from "./timer";
import type { BreakEvenLine, StopMode, TrailLine } from "./trail";

export interface PointView { price: number; time: number }

export interface SetupView {
  id: string;
  model: number;
  label: string; // "1", "7A" …
  modelName: string; // "SBT Model 7A"
  zoneName: string;
  direction: "bullish" | "bearish";
  status: string; // armed | triggered | entered | target | stopped | invalidated | skipped | expired | wait
  note: string;
  shiftedFrom: string; // the model ("4", "8A") whose invalidation (or stop) left the structure to this one; "" otherwise
  shiftedOnStop: boolean; // that model traded and its trade closed: stopped out (with the next model at once: also its target or the bot's close), not invalidated
  level1: PointView | null;
  level2: PointView | null;
  bos: PointView | null;
  level3: PointView | null; // the extreme of the leg (its wick)
  level3Body: number; // its body: the target (level3_follows: the leg's furthest body, maybe another candle's)
  level3Confirmed: boolean;
  zone: { top: number; bottom: number; time: number };
  retest: PointView | null;
  gap: { top: number; bottom: number; time: number } | null;
  // Model 10: the test of the area of 2 before the BOS; a sweep beyond it, then a
  // close in the area of 2, is the other way in (besides the previous PD array).
  mitigation: { price: number; swept: boolean; sweep: number } | null;
  demand: { high: number; low: number; time: number } | null;
  // The previous PD array beyond the zone, behind which the stop sits (none: beyond the zone).
  // kind (sl_nearest_pd): "fvg", "order_block", "demand", "supply", or "low" / "high" (a swing point's candle).
  previous?: { top: number; bottom: number; time: number; kind?: string } | null;
  inducement: { time: number; price: number; top: number; bottom: number; orderBlock: boolean } | null;
  entry: number;
  entryTime: number;
  stop: number;
  target: number;
  rewardRisk: number;
  confirmations: { kind: string; top: number; bottom: number; time: number }[];
  traded: boolean;
  outcome: string;
  updated: number;
  // The 5 waves rule: this setup's break of structure is the fifth wave's (Level 1
  // is wave 3, Level 2 wave 4, the BOS candle wave 5). The old trend's extreme
  // and waves 1 and 2, for the chart; null when they are no longer known.
  // Absent on every other setup.
  waves?: { origin: PointView; wave1: PointView; wave2: PointView } | null;
  // The trade taken on it has a take profit you moved: 'target' is that one, this
  // the Level 3 body it replaced (lib/state.ts, withTradeTarget). Absent otherwise.
  targetMovedFrom?: number;
}

// One timeframe's Strategy chart of an account that trades several (the Live
// page stacks them, the first timeframe on top): its own setup, its own open
// trade, signal and validation; no other timeframe's.
export interface ChartFrame {
  interval: string;
  sbt: SetupView | null;
  inTrade: { positionId: number; interval: string; setup: SetupView | null } | null;
  qml: QmlDraw | null;
  signal: SignalView | null;
  validation: ValidationView | null;
}

export interface ValidationView {
  enabled: boolean;
  time: number;
  direction: string;
  passed: boolean;
  pattern: number;
  trend: number;
  momentumShift: boolean;
  note: string;
}

export interface VerdictView {
  source: string; // the model
  role: string;
  seat: string;
  ok: boolean;
  action: "buy" | "sell" | "hold";
  confidence: number;
  stop: number;
  takeProfit: number;
  reasoning: string;
  error: string;
  ms: number;
  reviewed: boolean;
  firstAction: string;
}

export interface ReviewView {
  setupId: string;
  time: number;
  done: boolean;
  confirmed: boolean;
  action: "buy" | "sell" | "hold";
  confidence: number;
  agreeing: number;
  voters: number;
  reasoning: string;
  lead: string;
  verdicts: VerdictView[];
}

export interface CheckView { name: string; passed: boolean; detail: string }

export interface SignalView {
  state: "none" | "ready" | "error";
  symbol: string;
  symbolName: string;
  interval: string;
  strategy: string; // "SBT Model 2" or ""
  action: "buy" | "sell" | "hold";
  leaning: "buy" | "sell" | "hold";
  entry: number;
  stop: number;
  takeProfit: number;
  rewardRisk: number;
  confidence: number;
  reasoning: string;
  note: string;
  time: number;
  allowed: boolean; // the risk rules
  quantity: number;
  riskReason: string;
  checks: CheckView[];
  traded: boolean;
  placeable: boolean;
  outcome: string;
}

// A QML model setup as the chart draws it (lib/qmlmodel.ts): from a trade's
// story, or the setup the bot is watching on the chart's market.
export interface QmlDraw {
  bullish: boolean;
  head: number; // the highest high (a buy: lowest low): the stop is beyond it
  headTime: number;
  shiftLevel: number; // the higher low (lower high) the MSS closed beyond
  shiftLevelTime: number;
  shiftTime: number; // the MSS candle
  qml: number; // the Quasimodo level (the left shoulder)
  qmlTime: number;
  breaker: { top: number; bottom: number; time: number } | null;
  golden: { top: number; bottom: number } | null; // the 50 – 61.8 % retracement
  target: number;
  status: string; // the live setup: waiting / entered …; a trade's: "traded"
}

export interface PositionView {
  id: number;
  symbol: string;
  name: string;
  side: "buy" | "sell";
  quantity: number;
  entry: number;
  price: number;
  stop: number;
  takeProfit: number;
  value: number;
  pnl: number;
  pnlPct: number;
  openedAt: number;
  model: string;
  interval: string;
  reasoning: string;
  firstStop: number; // the stop it opened with
  stopMode: StopMode; // how its stop is set: "auto" (the account's rules), or by hand (lib/trail.ts)
  locked: number | null; // the stop moved: 0 at break-even, else the R it locks (lib/trail.ts); null: where it opened
  trail?: TrailLine | null; // where the trailing stop next moves the stop (lib/trail.ts trailLine)
  breakEven?: BreakEvenLine | null; // where break-even will move the stop to the entry (lib/trail.ts breakEvenLine)
  qml?: QmlDraw | null; // a QML model trade: its structure, for the chart
}

// The chart's bar replay (lib/replay.ts): the setup in play as it stood once the
// candle that closed at 'at' had closed, until the next point.
export interface ReplayPoint {
  at: number;
  sbt: SetupView | null;
  qml: QmlDraw | null;
  plan: { entry: number; stop: number } | null; // before the entry: where it would be, and the stop, as they stood
}

// A setup that became a trade by the strategy's own rules, whether or not the
// account took it. The chart shows its end only once that candle is shown.
export interface ReplayTrade {
  id: string;
  side: "buy" | "sell";
  model: string; // "1", "7A" …, "QML"
  entryTime: number; // the entry candle
  entry: number;
  stop: number;
  target: number;
  result: "target" | "stopped" | ""; // at its own target or stop; "": still open when the answer ended
  end: number; // the candle that ended it; still open: every candle before this time has been checked
}

export interface TradeView {
  id: number;
  symbol: string;
  name: string;
  side: "buy" | "sell";
  quantity: number;
  entry: number;
  exit: number;
  stop: number; // where it stood at the end
  firstStop: number; // the stop it opened with
  takeProfit: number;
  openedAt: number;
  closedAt: number;
  pnl: number;
  pnlPct: number;
  fees: number;
  reason: string;
  model: string;
  interval: string;
  qml?: QmlDraw | null; // a QML model trade: its structure, for the chart
  edited?: EditedView | null; // changed by the admin (lib/edittrade.ts): how, and what it really made
}
export interface EditedView { at: number; mode: Exclude<EditMode, "original">; value: number; exit: number; reason: string; pnl: number; closedAt: number }

export interface AccountView {
  currency: string;
  startingBalance: number;
  balance: number;
  equity: number;
  available: number;
  peakEquity: number;
  dayStartEquity: number;
  realizedToday: number;
  unrealized: number;
  openRisk: number;
  trades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  totalPnl: number;
  maxDrawdownPct: number;
  drawdownPct: number;
  halted: boolean;
}

// The account's models on the broker's own candles (lib/brokerlook.ts).
export interface BrokerFrame { interval: string; price: number; sbt: SetupView | null; qml: QmlDraw | null; signal: SignalView | null; validation: ValidationView | null; error: string }
export interface BrokerLook {
  label: string; // "IC Markets (MT5)"
  server: string;
  at: number; // when its MT5 was last connected
  silent: boolean; // it sends nothing now
  symbol: string;
  frames: BrokerFrame[];
}

// A release of the economic calendar that holds trades back (lib/news.ts).
export interface NewsView {
  time: number;
  currency: string; // "USD" … or "All"
  impact: "high" | "medium";
  title: string;
  markets: string[]; // the watchlist's markets it concerns (their names)
}

export interface WatchView {
  symbol: string; name: string; price: number; changePct: number; high: number; low: number; error: string;
  newsUntil: number; // no new trade on it until then, around news (0: none now)
  hoursUntil: number; // no new trade on it until then, outside the trading hours (Pakistan time; 0: none now)
  // What the bot found on this market (every watchlist market is scanned).
  setup: { label: string; direction: "bullish" | "bearish"; status: string; shiftedFrom: string } | null;
  scanned: number; // when the bot last read it
}

export interface AppState {
  now: number;
  database: "postgres" | "supabase" | "file" | "blob" | "temporary"; // the server's PostgreSQL, Supabase tables, a file kept, Vercel Blob (kept), or Vercel's /tmp (lost)
  user: string; // the signed-in account
  signIn: boolean; // the site has accounts to sign in to (false on your computer without passwords)
  databaseStatus: { kind: "postgres" | "supabase" | "file" | "blob" | "temporary"; savedAt: number; unsaved: number; saveEveryMinutes: number; error: string; variables: string[] };
  locked: boolean; // a password is set and this browser is not signed in
  source: { name: SourceName; label: string; available: SourceName[]; hasOandaToken: boolean; demo: boolean };
  broker: { label: string; server: string; at: number; silent: boolean } | null; // the broker whose own candles can be shown (lib/market/mt5.ts); null: none
  settings: Settings; // the site's (shared): the bot, the account, the strategy and its timeframe (settings.interval)
  chart: { symbol: string; interval: string }; // this browser's own chart: its market and timeframe
  ai: { hasKey: boolean };
  markets: string[];
  watchlist: WatchView[];
  quote: { symbol: string; name: string; price: number; changePct: number; candles: number; time: number };
  dataError: string;
  // 'timer': the service that runs the bot with no page open (lib/timer.ts).
  bot: { lastTick: number; liveSince: number; error: string; timer: TimerView };
  sbt: SetupView | null;
  // An open trade on the chart's market, made on any strategy timeframe (each
  // browser trades its own): its setup as kept with the position, drawn on the
  // chart and shown in the SBT panel. Null when there is none, or when 'sbt'
  // is that trade's setup already.
  inTrade: { positionId: number; interval: string; setup: SetupView | null } | null;
  // An account that trades several timeframes (Settings -> Bot timeframes): a
  // Strategy chart for each, the first (shortest) first; empty otherwise.
  frames: ChartFrame[];
  setups: SetupView[]; // the newest few, newest first
  validation: ValidationView | null;
  pdArrays: { kind: string; bullish: boolean; top: number; bottom: number; time: number }[];
  signal: SignalView;
  review: ReviewView | null;
  // The news filter (settings.news): the calendar as last read, what holds
  // the chart's market back now, and the next releases for the watchlist.
  news: { read: number; error: string; held: { until: number; event: NewsView } | null; coming: NewsView[] };
  account: AccountView; // the website's own (paper) account, on which the bot decides
  mt5: Mt5Book | null; // the MT5 account connected to it: the pages show this one then
  positions: PositionView[];
  qml: QmlDraw | null; // the QML setup the bot is watching on the chart's market (a QML account)
  trades: TradeView[];
  activity: { id: number; time: number; kind: string; text: string }[];
  equityCurve: { t: number; v: number }[];
}
