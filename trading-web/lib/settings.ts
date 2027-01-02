// SPDX-License-Identifier: GPL-3.0-or-later
// Everything the user can change, with the desktop application's defaults
// and allowed ranges. Stored in the JSON database (kv "settings").
import { MOST_RISK_PCT } from "./risksize";
import { readyCapital } from "./capitalrow";
import { getJson, saveNow, setJson } from "./db";
import { HOURS_DEFAULTS, hhmmOf, minutesOf, type HoursSettings } from "./hours";
import { availableSources, defaultSource, INTERVALS, isTimeframe, offeredTimeframes, sourceFor, TIMEFRAMES, type SourceName } from "./market";

export interface Member {
  model: string;
  role: "analysis" | "reasoning" | "vision" | "compute";
  enabled: boolean;
}

// The built-in panel: fourteen of NVIDIA's hosted models. Six form the
// analysis team (one per seat), three argue the other side, three read the
// picture and two work the numbers.
export const BUILTIN_PANEL: Member[] = [
  { role: "analysis", model: "mistralai/mistral-large-4-1t-a52b", enabled: true },
  { role: "analysis", model: "z-ai/glm-5.3-flash", enabled: true },
  { role: "analysis", model: "google/gemma-3-12b-it", enabled: true },
  { role: "analysis", model: "nvidia/nemotron-3.5-lightning-30b-a3b", enabled: true },
  { role: "analysis", model: "poolside/laguna-xs-2.1", enabled: true },
  { role: "analysis", model: "google/gemma-3-4b-it", enabled: true },
  { role: "reasoning", model: "moonshotai/kimi-k3.1-pro", enabled: true },
  { role: "reasoning", model: "nvidia/nemotron-3-ultra-550b-a55b", enabled: true },
  { role: "reasoning", model: "stepfun-ai/step-5-preview", enabled: true },
  { role: "vision", model: "nvidia/nemotron-3.5-super-vl-120b-a12b", enabled: true },
  { role: "vision", model: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning", enabled: true },
  { role: "vision", model: "nvidia/cosmos-reason2-8b", enabled: true },
  { role: "compute", model: "minimaxai/minimax-m3.1-flash", enabled: true },
  { role: "compute", model: "nvidia/nemotron-3.5-bolt-e4b", enabled: true },
];

export interface SbtSettings {
  swing_strength: number;
  zone: "wick" | "body"; // the Level 2 zone (Models 1, 7A, 7B and 10): the whole candle, or from its low (bearish: high) to the far end of its body
  stop_buffer_atr: number;
  pd_distance_atr: number;
  max_wait_candles: number;
  min_correction_atr: number;
  require_pd_array: boolean;
  touch_entry: boolean; // enter on the first touch of the zone (off, the default: the test candle closes inside it, entry at the next open)
  model1: boolean; model2: boolean; model3: boolean; model4: boolean; model5: boolean;
  model7a: boolean; model7b: boolean; model8a: boolean; model8b: boolean; model9: boolean; model10: boolean;
  conditions: boolean;
  model_order: boolean; // in line, 1 to 10, one trade at a time; a stop hands the structure on
  validation: boolean;
  strict_impulse: boolean;
  qml_filter: boolean; // no trade when an opposite QML lies inside the setup's zone (lib/qml.ts)
  zone_at_two: boolean; // that zone is marked at Level 2: the last opposite candle at or before it, out to Level 2's own wick (off: the lowest bearish, for a sell the highest bullish, candle between Level 1 and the BOS, to its own wick, as the desktop)
  ob_extreme: boolean; // the order block of Models 4 (MCOB) and 5 (SCOB): the lowest bearish, for a sell the highest bullish, candle (off: the last one before the BOS, as the desktop)
  sl_far_edge: boolean; // the stop beyond the far edge of the previous PD array and the zone (off: just inside its near edge, as the desktop)
  sl_nearest_pd: boolean; // with sl_far_edge: the stop just beyond the nearest order block, demand/supply, fair value gap or swing low/high that reaches past the zone (off: the nearest PD array wholly beyond the zone)
  area_full_wick: boolean; // the area of 1 out to the furthest wick beyond Level 1 before the BOS (off: the Level 1 candle alone, as the desktop)
  wick_test: boolean; // a wick into the zone is the test wherever the candle closes, short of through the zone (off: it closes inside, as the desktop)
  test_after_leave: boolean; // condition 3's first test comes after the price left the zone: the breaking move's candles are not it (off: as the desktop)
  next_after_close: boolean; // with the order of the models: when a trade closes (target, stop, or the bot's own close), the next model at once (off: only a stop, as the desktop)
  stop_ends_structure: boolean; // a trade on a structure stopped out (its stop or trailing stop): a market structure shift, no other model carries the structure on (off: the next one does, as the desktop)
  two_candle_shift: boolean; // two candles in a row of the other side closing beyond a structure's Level 2 end every setup still pending on it (off: as the desktop)
  pd_first_test: boolean; // Models 9 and 10: a previous PD array reached by a candle that still made a new extreme is mitigated, the price coming back to it is not the test (off: as the desktop)
  level3_follows: boolean; // until the test a new extreme of the leg is Level 3, and the target is the leg's furthest body (off: they stay at the first one and its candle's body, as the desktop)
  five_waves: boolean; // the 5 waves rule: five waves against the trend end it, and the fifth wave's close beyond wave 3 is the new structure's first break, traded (off, the default: as the desktop)
  sl_pips: number; // 0: the stop at the previous demand (supply)
  tp_pips: number; // 0: the take profit at Level 3's body
}

export interface RiskValues {
  risk_per_trade_pct: number;
  risk_per_trade_usd: number; // a fixed amount in its place (lib/risksize.ts). 0: the percentage
  max_daily_loss_pct: number;
  max_drawdown_pct: number;
  min_reward_risk: number;
  min_confidence: number;
  min_agreeing: number;
  max_open_positions: number;
  cooldown_minutes: number;
  // The trailing stop (lib/trail.ts): at this many R the stop moves to +that
  // many R (the full 1:1 at 1), then follows the best price this many R behind. 0: off.
  trail_r: number;
  // Break-even (lib/trail.ts): when a trade has gone this many percent of the
  // way from its entry to its target, its stop moves to the entry. 0: off.
  breakeven_pct: number;
}

export interface PaperValues {
  starting_balance: number;
  fee_pct: number;
  slippage_pct: number;
  leverage: number; // 1:N. A position reserves its value / N of the balance; the risk per trade sizes up to it
}

// No trades around economic news (lib/news.ts).
export interface NewsSettings {
  enabled: boolean;
  before_minutes: number; // no new trade from this long before a release
  after_minutes: number; // until this long after it
  impact: "medium" | "high"; // "medium": medium and high impact news; "high": high impact only
}

export interface Settings {
  source: SourceName;
  symbol: string;
  interval: string;
  // The timeframes this account's bot trades, every one of them (3m, 5m,
  // 15m). Empty: the ones its browsers chose (Strategy timeframe), as before.
  timeframes: string[];
  watchlist: Partial<Record<SourceName, string[]>>;
  news: NewsSettings;
  // Trading hours, Pakistan time: no new trade on a currency pair from 22:00,
  // none on any market from 00:00, until 05:00 (lib/hours.ts).
  hours: HoursSettings;
  autoTrade: boolean;
  // The account's strategy: the SBT models, or the QML model (lib/qmlmodel.ts) alone.
  strategy: "sbt" | "qml";
  teamReview: boolean;
  modelTimeout: number; // seconds a model gets to answer
  panel: Member[];
  deskModel: string;
  sbt: SbtSettings;
  risk: RiskValues;
  paper: PaperValues;
  costsVersion: number; // see COSTS_VERSION
  entryVersion: number; // see ENTRY_VERSION
  zoneVersion: number; // see ZONE_VERSION
}

export const SBT_DEFAULTS: SbtSettings = {
  swing_strength: 2, zone: "body", stop_buffer_atr: 0.25, pd_distance_atr: 1.5, max_wait_candles: 200,
  // The entry: the test candle has to close (inside the zone, valid), the trade opens at the next candle's open.
  min_correction_atr: 1.0, require_pd_array: false, touch_entry: false,
  model1: true, model2: true, model3: true, model4: true, model5: true,
  model7a: true, model7b: true, model8a: true, model8b: true, model9: true, model10: true,
  // The shared validation is off: every model trades on its own rules alone.
  conditions: true, model_order: true, validation: false, strict_impulse: true, sl_pips: 0, tp_pips: 0,
  // An opposite QML inside the zone: the setup is not traded (the website's own rule).
  qml_filter: true,
  // The Level 2 zone at Level 2 itself: the candle the price made it with, out to its whole wick (the website's own).
  zone_at_two: true,
  // The MCOB and the SCOB: the highest bullish candle of a sell, the lowest bearish one of a buy (the website's own).
  ob_extreme: true,
  // The stop beyond the whole previous PD array (the website's own; the desktop keeps it inside the near edge).
  sl_far_edge: true,
  // That PD array is the nearest structure past the zone, a swing low (high) too (the website's own).
  sl_nearest_pd: true,
  // The area of 1 to the whole wick: out to the furthest wick beyond Level 1 before the BOS (the website's own).
  area_full_wick: true,
  // A wick into the zone is the test: the candle may close inside it or back on the trade side (the website's own).
  wick_test: true,
  // The first test is the price coming back after it left the zone: not the candles of the breaking move (the website's own).
  test_after_leave: true,
  // After a trade closes, the next model on its structure at once, no cooldown (the website's own).
  next_after_close: true,
  // A trade stopped out ends its structure (a market structure shift): no other model takes it (the website's own).
  stop_ends_structure: true,
  // Two candles of the other side closing beyond Level 2 end the structure's pending setups (the website's own).
  two_candle_shift: true,
  // Models 9 and 10: only the first test of the previous PD array counts; one already tested while the leg was running is mitigated (the website's own).
  pd_first_test: true,
  // Until the zone is tested Level 3 moves with a new extreme of the leg, and the target is the leg's furthest body (the website's own).
  level3_follows: true,
  // The 5 waves rule (anti-directional five waves end the trend; the fifth wave's break of wave 3 is traded): off unless an account turns it on.
  five_waves: false,
};

export const RISK_DEFAULTS: RiskValues = {
  risk_per_trade_pct: 1, risk_per_trade_usd: 0, max_daily_loss_pct: 3, max_drawdown_pct: 10, min_reward_risk: 1.5,
  min_confidence: 60, min_agreeing: 2, max_open_positions: 3, cooldown_minutes: 30, trail_r: 1, breakeven_pct: 0,
};

// No trading costs by default: the P&L is the price move (a crypto exchange's
// 0.1 % per side was about 5 pips each way on forex, more than many targets).
// Leverage 1:100, as a retail forex account has: a position reserves a
// hundredth of its value, so the risk per trade (1 %: 100 of 10,000) can size
// a trade with a normal stop in full.
export const PAPER_DEFAULTS: PaperValues = { starting_balance: 10000, fee_pct: 0, slippage_pct: 0, leverage: 100 };
export const NEWS_DEFAULTS: NewsSettings = { enabled: true, before_minutes: 60, after_minutes: 60, impact: "medium" };
export const NEWS_RANGES: Record<"before_minutes" | "after_minutes", [number, number, boolean]> = {
  before_minutes: [0, 720, true], after_minutes: [0, 720, true],
};
// Version of the cost defaults: settings saved before 2 had the crypto costs,
// and are set to none once.
const COSTS_VERSION = 2;
// Version of the entry rule: settings saved before 1 entered on the first
// touch of the zone, and are set once to wait for the test candle to close.
const ENTRY_VERSION = 1;
// Version of the Level 2 zone: settings saved before 1 had the whole candle,
// and are set once to its body (from the low up to the top of the body, not of
// the upper wick; bearish the other way round). A choice made after that stays.
const ZONE_VERSION = 1;

// [low, high, whole number]
export const SBT_RANGES: Record<string, [number, number, boolean]> = {
  swing_strength: [1, 5, true], stop_buffer_atr: [0, 2, false], pd_distance_atr: [0.2, 5, false],
  max_wait_candles: [10, 1000, true], min_correction_atr: [0, 5, false], sl_pips: [0, 100000, false],
  tp_pips: [0, 100000, false],
};
export const RISK_RANGES: Record<keyof RiskValues, [number, number, boolean]> = {
  risk_per_trade_pct: [0.1, MOST_RISK_PCT, false], risk_per_trade_usd: [0, 100000, false], max_daily_loss_pct: [0.5, 20, false], max_drawdown_pct: [1, 50, false],
  min_reward_risk: [1, 10, false], min_confidence: [30, 100, false], min_agreeing: [1, 5, true],
  max_open_positions: [1, 10, true], cooldown_minutes: [0, 1440, true], trail_r: [0, 10, false], breakeven_pct: [0, 95, false],
};
export const PAPER_RANGES: Record<keyof PaperValues, [number, number, boolean]> = {
  starting_balance: [100, 1e7, false], fee_pct: [0, 1, false], slippage_pct: [0, 1, false], leverage: [1, 500, true],
};

const SBT_SWITCHES = ["require_pd_array", "touch_entry", "model1", "model2", "model3", "model4", "model5", "model7a", "model7b",
  "model8a", "model8b", "model9", "model10", "conditions", "model_order", "validation", "strict_impulse", "qml_filter", "zone_at_two", "ob_extreme", "sl_far_edge", "sl_nearest_pd", "area_full_wick", "wick_test", "test_after_leave", "next_after_close", "stop_ends_structure", "two_candle_shift", "pd_first_test", "level3_follows", "five_waves"] as const;

export function defaultWatchlist(source: SourceName): string[] {
  if (source === "kraken") return ["PAXGUSD", "EURUSD", "GBPUSD"];
  return ["XAUUSD", "XAGUSD", "EURUSD"];
}

export function defaults(): Settings {
  const source = defaultSource();
  return {
    source,
    symbol: defaultWatchlist(source)[0],
    interval: "15m",
    timeframes: [],
    watchlist: {},
    news: { ...NEWS_DEFAULTS },
    hours: { ...HOURS_DEFAULTS },
    autoTrade: false, // off until the user turns it on
    strategy: "sbt",
    teamReview: true,
    modelTimeout: 180,
    panel: BUILTIN_PANEL.map((m) => ({ ...m })),
    deskModel: "",
    sbt: { ...SBT_DEFAULTS },
    risk: { ...RISK_DEFAULTS },
    paper: { ...PAPER_DEFAULTS },
    costsVersion: COSTS_VERSION,
    entryVersion: ENTRY_VERSION,
    zoneVersion: ZONE_VERSION,
  };
}

// The bot timeframes kept: offered ones only, once each, in the site's order.
function cleanTimeframes(v: unknown): string[] {
  const given = Array.isArray(v) ? v.map(String) : [];
  return (TIMEFRAMES as readonly string[]).filter((i) => given.includes(i) && isTimeframe(i));
}

function clamp(v: unknown, [low, high, whole]: [number, number, boolean], fallback: number): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n < low || n > high) return fallback;
  return whole ? Math.floor(n) : n;
}

// Anything stored, made valid: unknown or out-of-range values fall back to
// the defaults, as the desktop's settings file does.
export function normalize(raw: Partial<Settings> | null | undefined): Settings {
  const d = defaults();
  const s = { ...d, ...(raw ?? {}) } as Settings;
  const sources = availableSources();
  if (!sources.includes(s.source)) s.source = d.source;
  const offered = sourceFor(s.source).markets();
  const watch: Partial<Record<SourceName, string[]>> = {};
  // The site moved to another real price service (Capital.com on or off): the
  // account goes on with its markets, those the new one has.
  const before = (["capital", "oanda"] as const).map((name) => raw?.watchlist?.[name]).find((list) => list?.length);
  for (const name of sources) {
    const list = (raw?.watchlist?.[name] ?? (name === "demo" ? undefined : before) ?? []).filter((m) => sourceFor(name).markets().includes(m));
    watch[name] = list.length ? [...new Set(list)].slice(0, 12) : defaultWatchlist(name);
  }
  s.watchlist = watch;
  if (!offered.includes(s.symbol)) s.symbol = watch[s.source]![0];
  if (!(INTERVALS as readonly string[]).includes(s.interval)) s.interval = "15m";
  s.timeframes = cleanTimeframes(raw?.timeframes);
  // The strategy's own timeframe is one the account trades.
  if (s.timeframes.length && !s.timeframes.includes(s.interval)) s.interval = s.timeframes[0];
  // Lot sizes per market are gone: every trade is sized by the risk per trade.
  delete (s as unknown as Record<string, unknown>).lots;
  const rn = (raw?.news ?? {}) as Partial<NewsSettings>;
  s.news = {
    enabled: rn.enabled !== false,
    before_minutes: clamp(rn.before_minutes, NEWS_RANGES.before_minutes, NEWS_DEFAULTS.before_minutes),
    after_minutes: clamp(rn.after_minutes, NEWS_RANGES.after_minutes, NEWS_DEFAULTS.after_minutes),
    impact: rn.impact === "high" ? "high" : "medium",
  };
  const rh = (raw?.hours ?? {}) as Partial<HoursSettings>;
  const time = (v: unknown, fallback: string) => { const m = typeof v === "string" ? minutesOf(v) : null; return m === null ? fallback : hhmmOf(m); };
  s.hours = {
    enabled: rh.enabled !== false,
    currencies_from: time(rh.currencies_from, HOURS_DEFAULTS.currencies_from),
    all_from: time(rh.all_from, HOURS_DEFAULTS.all_from),
    until: time(rh.until, HOURS_DEFAULTS.until),
  };
  s.autoTrade = raw?.autoTrade === true;
  s.strategy = raw?.strategy === "qml" ? "qml" : "sbt";
  s.teamReview = raw?.teamReview !== false;
  s.modelTimeout = clamp(raw?.modelTimeout, [2, 600, true], 180);
  s.panel = Array.isArray(raw?.panel) && raw!.panel.length
    ? raw!.panel.filter((m) => m && typeof m.model === "string" && ["analysis", "reasoning", "vision", "compute"].includes(m.role))
        .map((m) => ({ model: m.model, role: m.role, enabled: m.enabled !== false }))
    : d.panel;
  s.deskModel = typeof raw?.deskModel === "string" ? raw.deskModel : "";
  const sbt = { ...SBT_DEFAULTS } as SbtSettings;
  const rs = (raw?.sbt ?? {}) as Partial<SbtSettings>;
  for (const key of SBT_SWITCHES) if (typeof rs[key] === "boolean") (sbt[key] as boolean) = rs[key] as boolean;
  sbt.zone = rs.zone === "wick" && (Number(raw?.zoneVersion) || 0) >= ZONE_VERSION ? "wick" : "body";
  for (const [key, range] of Object.entries(SBT_RANGES))
    (sbt as unknown as Record<string, number>)[key] = clamp((rs as Record<string, unknown>)[key], range, (SBT_DEFAULTS as unknown as Record<string, number>)[key]);
  if (raw && (Number(raw.entryVersion) || 0) < ENTRY_VERSION)
    sbt.touch_entry = false; // the first-touch entry, once: wait for the test candle to close
  s.sbt = sbt;
  const risk = { ...RISK_DEFAULTS };
  for (const key of Object.keys(RISK_RANGES) as (keyof RiskValues)[])
    risk[key] = clamp(raw?.risk?.[key], RISK_RANGES[key], RISK_DEFAULTS[key]);
  s.risk = risk;
  const paper = { ...PAPER_DEFAULTS };
  for (const key of Object.keys(PAPER_RANGES) as (keyof PaperValues)[])
    paper[key] = clamp(raw?.paper?.[key], PAPER_RANGES[key], PAPER_DEFAULTS[key]);
  if (raw && (Number(raw.costsVersion) || 0) < COSTS_VERSION) {
    paper.fee_pct = 0; // the old crypto costs, once
    paper.slippage_pct = 0;
  }
  s.paper = paper;
  s.costsVersion = COSTS_VERSION;
  s.entryVersion = ENTRY_VERSION;
  s.zoneVersion = ZONE_VERSION;
  return s;
}

export async function loadSettings(): Promise<Settings> {
  await readyCapital(); // which price service the site reads, before the account's markets are looked at
  const raw = await getJson<Partial<Settings> | null>("settings", null);
  const s = normalize(raw);
  // Settings from before the cost change (kept with no costs from now on) or
  // the entry change (kept waiting for the test candle to close).
  if (raw && ((Number(raw.costsVersion) || 0) < COSTS_VERSION || (Number(raw.entryVersion) || 0) < ENTRY_VERSION || (Number(raw.zoneVersion) || 0) < ZONE_VERSION)) await saveSettings(s);
  return s;
}

export async function saveSettings(s: Settings): Promise<void> {
  await setJson("settings", s);
  await saveNow(); // a setting is kept at once (Vercel Blob saves the rest in batches)
}

// One change from the window. Returns "" when done, else what is wrong.
export async function changeSetting(group: string, name: string, value: unknown): Promise<string> {
  const s = await loadSettings();
  if (group === "sbt") {
    if ((SBT_SWITCHES as readonly string[]).includes(name)) {
      if (typeof value !== "boolean") return "Expected on or off.";
      (s.sbt as unknown as Record<string, boolean>)[name] = value;
    } else if (name === "zone") {
      if (value !== "wick" && value !== "body") return "The zone is the whole candle or its body.";
      s.sbt.zone = value;
    } else if (SBT_RANGES[name]) {
      const [low, high, whole] = SBT_RANGES[name];
      const n = Number(value);
      if (!Number.isFinite(n) || n < low || n > high) return `That value is outside the allowed range (${low} to ${high}).`;
      (s.sbt as unknown as Record<string, number>)[name] = whole ? Math.floor(n) : n;
    } else return "Unknown setting.";
  } else if (group === "risk" || group === "paper") {
    const ranges = (group === "risk" ? RISK_RANGES : PAPER_RANGES) as Record<string, [number, number, boolean]>;
    const range = ranges[name];
    if (!range) return "Unknown setting.";
    const n = Number(value);
    if (!Number.isFinite(n) || n < range[0] || n > range[1]) return `That value is outside the allowed range (${range[0]} to ${range[1]}).`;
    (s[group] as unknown as Record<string, number>)[name] = range[2] ? Math.floor(n) : n;
  } else if (group === "lots") {
    return "Lot sizes are not used: every trade is sized by the risk per trade (Risk Manager).";
  } else if (group === "news") {
    if (name === "enabled") {
      if (typeof value !== "boolean") return "Expected on or off.";
      s.news.enabled = value;
    } else if (name === "impact") {
      if (value !== "medium" && value !== "high") return "Medium and high impact news, or high impact only.";
      s.news.impact = value;
    } else if (name === "before_minutes" || name === "after_minutes") {
      const [low, high] = NEWS_RANGES[name];
      const n = Number(value);
      if (!Number.isFinite(n) || n < low || n > high) return `That value is outside the allowed range (${low} to ${high}).`;
      s.news[name] = Math.floor(n);
    } else return "Unknown setting.";
  } else if (group === "hours") {
    if (name === "enabled") {
      if (typeof value !== "boolean") return "Expected on or off.";
      s.hours.enabled = value;
    } else if (name === "currencies_from" || name === "all_from" || name === "until") {
      const m = typeof value === "string" ? minutesOf(value) : null;
      if (m === null) return "Expected a time of day, such as 22:00.";
      s.hours[name] = hhmmOf(m);
    } else return "Unknown setting.";
  } else if (group === "engine") {
    if (name === "strategy") {
      if (value !== "sbt" && value !== "qml") return "The strategy is the SBT models or the QML model.";
      s.strategy = value;
    } else if (name === "autoTrade" || name === "teamReview") {
      if (typeof value !== "boolean") return "Expected on or off.";
      s[name] = value;
    } else if (name === "modelTimeout") {
      const n = Number(value);
      if (!Number.isInteger(n) || n < 30 || n > 600) return "Between 30 and 600 seconds.";
      s.modelTimeout = n;
    } else if (name === "deskModel") {
      // A model of the panel (or none: the panel's analysis model).
      const m = String(value ?? "").trim();
      if (m && !s.panel.some((x) => x.model === m)) return "Choose a model of the panel.";
      s.deskModel = m;
    } else return "Unknown setting.";
  } else if (group === "market") {
    if (name === "source") {
      if (!availableSources().includes(value as SourceName)) return "That price service is not available here.";
      s.source = value as SourceName;
      s.symbol = (s.watchlist[s.source] ?? defaultWatchlist(s.source))[0];
    } else if (name === "symbol") {
      if (!sourceFor(s.source).markets().includes(String(value))) return `${value} is not offered by ${sourceFor(s.source).label}.`;
      s.symbol = String(value);
      const list = s.watchlist[s.source] ?? [];
      if (!list.includes(s.symbol)) s.watchlist[s.source] = [...list, s.symbol].slice(0, 12);
    } else if (name === "interval") {
      const offered = offeredTimeframes(s);
      if (!offered.includes(String(value))) return `This account offers the ${offered.join(" and ")} timeframe${offered.length === 1 ? "" : "s"} only.`;
      s.interval = String(value);
    } else if (name === "timeframes") {
      const list = cleanTimeframes(value);
      if (Array.isArray(value) && value.length && list.length !== new Set(value.map(String)).size)
        return `Only the ${TIMEFRAMES.join(", ")} timeframes are offered.`;
      s.timeframes = list;
      if (list.length && !list.includes(s.interval)) s.interval = list[0];
    } else if (name === "add" || name === "remove") {
      const symbol = String(value).toUpperCase().replace("/", "");
      const list = [...(s.watchlist[s.source] ?? defaultWatchlist(s.source))];
      if (name === "add") {
        if (!sourceFor(s.source).markets().includes(symbol)) return `${symbol} is not offered by ${sourceFor(s.source).label}.`;
        if (list.includes(symbol)) return `${symbol} is already in the watchlist.`;
        if (list.length >= 12) return "At most 12 markets.";
        list.push(symbol);
      } else {
        if (list.length <= 1) return "The watchlist keeps at least one market.";
        const at = list.indexOf(symbol);
        if (at < 0) return `${symbol} is not in the watchlist.`;
        list.splice(at, 1);
        if (s.symbol === symbol) s.symbol = list[0];
      }
      s.watchlist[s.source] = list;
    } else return "Unknown setting.";
  } else if (group === "panel") {
    const v = value as { model?: string; role?: Member["role"]; enabled?: boolean };
    if (name === "enable") {
      const m = s.panel.find((x) => x.model === v.model);
      if (!m) return "No such model on the panel.";
      m.enabled = v.enabled !== false;
    } else if (name === "add") {
      const model = String(v.model ?? "").trim();
      if (model.length > 100 || !/^[\w.-]+\/[\w.:-]+$/.test(model)) return "A model id looks like vendor/name.";
      if (s.panel.length >= 20) return "The panel holds 20 models at most.";
      if (!["analysis", "reasoning", "vision", "compute"].includes(String(v.role))) return "Choose a role.";
      if (s.panel.some((x) => x.model === model && x.role === v.role)) return "That model has that role already.";
      s.panel.push({ model, role: v.role!, enabled: true });
    } else if (name === "remove") {
      s.panel = s.panel.filter((x) => !(x.model === v.model && (!v.role || x.role === v.role)));
    } else if (name === "reset") {
      s.panel = BUILTIN_PANEL.map((m) => ({ ...m }));
    } else return "Unknown setting.";
  } else return "Unknown setting.";
  await saveSettings(normalize(s));
  return "";
}
