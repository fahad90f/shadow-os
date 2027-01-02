// SPDX-License-Identifier: GPL-3.0-or-later
// The bot: one run ("tick") reads the candles of the market on the chart,
// runs the SBT strategy over them and acts on what happened on live prices,
// as the desktop application's TradingEngine does:
//
//  - the price history is read only to find the present structure: setups
//    and entries in it are never traded or listed (no history);
//  - an entry made on live prices is placed on the paper account at once, by
//    the rules alone (no AI looks at it first), when auto trade is on;
//  - open positions are watched against their stop and target;
//  - candles missed while nobody ran the bot (the page closed, no scheduler)
//    are read as history, not traded late;
//  - around economic news that concerns a market no trade is opened on it
//    (lib/news.ts); every trade is sized by the risk per trade (its stop
//    loses that share of the account).
//
// The strategy reads a long history of each market, always from the same
// first candle (lib/history.ts): how much it reads decides what structure it
// finds. A serverless function may keep nothing between requests, so a new
// instance replays the candles from that start; one that has read a market
// before reads only the candles that closed since (see replay()). What was
// already handled (traded setups, the log) is kept in the JSON database
// (lib/db.ts).
import { addEquity, asUser, clearEquity, currentUser, databaseKind, flush, getJson, loadReview, log, markUrgent, saveEveryMs, setJson, withLock } from "./db";
import { botAccounts, botOnly } from "./accounts";
import {
  Action, accountViewOf, drawdownPct, drawdownReached, evaluate, makeRiskSettings, makeSignal, PaperAccount,
  makePaperSettings, moveValue, rewardRisk, sbtRisk, type AccountView, type Position, type RiskDecision, type Signal, type Trade,
} from "./core";
import { lotText } from "./lots";
import { ctraderSync } from "./ctrader/sync";
import { Engine, afterInvalidation, level3Target, modelLabel, pdName, plannedStop, statusName, zoneName, type Event as SbtEvent, type Setup, type WaveShift } from "./sbt";
import {
  defaultSource, displayName, dollarPair, higherInterval, intervalMs, offeredTimeframes, inverseOf, lotUnits, MarketError, pipSize, quoteCurrency, sourceFor, type Candle, type MarketSource, type Ticker,
} from "./market";
import { history, HISTORY_MIN } from "./history";
import { blockingQml, level2BrokenBefore, qmlText } from "./qml";
import { pushAlert, usdRateOfSetup } from "./alerts";
import { discordWants, noteAlert, sendDiscord, sendNoted, type SetupAlert } from "./discord";
import { alignedName, findQmlSetups, qmlDraw, type QmlSetup } from "./qmlmodel";
import { editedOf } from "./edited";
import { dropTrades, minutesBetween, removedText, removeListed, repairCloses, undoClose } from "./repair";
import { firstStopOf, handStop, moveStop, nextStop, relabel, startTrail, stepStop, stoppedAs, type StopMode, type Trail } from "./trail";
import { modelOfReasoning } from "./report";
import { heldText, loadCalendar, newsNear, type Calendar, type NewsEvent } from "./news";
import { hoursHold } from "./hours";
import { sameEntry, samePrices, sharedLately, withSharedPrices } from "./sameprices";
import { riskPctOf, riskWords } from "./risksize";
import { loadSettings, type Settings } from "./settings";
import type { QmlDraw, ReviewView, SetupView, SignalView, ValidationView } from "./view";

const TICK_EVERY_MS = 8_000; // the browser asks every 5 s; the bot runs at most this often
// An entry is bought while its candle is the one forming, or when the bot's
// previous look was in that candle and at most this long ago (the touch came
// between two looks). Later than that it is missed, never bought late. A
// minute and a half: a scheduler, or a page in a background tab, looks once a
// minute, give or take some seconds (with exactly a minute here, half of the
// entries that came after a candle's last look were missed).
const LATE_ENTRY_MS = 90_000;
const TICKERS_EVERY_MS = 30_000;

// ---- what is kept between ticks -----------------------------------------------

export interface MarketState {
  liveSince: number; // candles that closed before this are history
  lastTick: number;
  traded: string[]; // setups whose entry was handled (never twice)
  placed: string[]; // setups that went on the paper account
  outcomes: Record<string, string>;
  logged: string[]; // events already written to the log
  lastDecision: { id: string; signal: Signal; decision: RiskDecision } | null;
  // A market priced in another currency (XAU/GBP): its dollar rate at the last
  // look (GBP/USD), which sizes its trades in the account's dollars; 0: unread.
  usdRate?: number;
}

interface BotView {
  key: string;
  time: number;
  candles: number;
  price: number;
  sbt: SetupView | null;
  setups: SetupView[];
  validation: ValidationView | null;
  pdArrays: { kind: string; bullish: boolean; top: number; bottom: number; time: number }[];
  signal: SignalView;
  error: string;
  qml?: QmlDraw | null; // a QML account: the setup the bot is watching, for the chart
}

interface AccountBlob { account: unknown; halted: boolean; lastCurve: number }

export function marketKey(s: Settings): string {
  return `${s.source}:${s.symbol}:${s.interval}`;
}

const keep = (list: string[], max: number) => (list.length > max ? list.slice(list.length - max) : list);

// ---- the paper account ----------------------------------------------------------

const paperSettings = (s: Settings) => makePaperSettings({
  startingBalance: s.paper.starting_balance, feePct: s.paper.fee_pct, slippagePct: s.paper.slippage_pct, leverage: s.paper.leverage,
});

export async function loadAccount(s: Settings): Promise<{ account: PaperAccount; halted: boolean; lastCurve: number }> {
  const blob = await getJson<AccountBlob | null>("account", null);
  const account = new PaperAccount(paperSettings(s));
  if (blob?.account) account.restoreJSON(blob.account, { feePct: s.paper.fee_pct, slippagePct: s.paper.slippage_pct });
  account.setLeverage(s.paper.leverage); // the site's, not the file's
  return { account, halted: blob?.halted === true, lastCurve: blob?.lastCurve ?? 0 };
}

export async function saveAccount(account: PaperAccount, halted: boolean, lastCurve: number): Promise<void> {
  await setJson("account", { account: account.toJSON(), halted, lastCurve } satisfies AccountBlob);
}

export async function equityPoint(account: PaperAccount, now: number): Promise<void> {
  await addEquity(now, account.equity());
}

export async function recordClosed(closed: Trade[]): Promise<void> {
  for (const t of closed) {
    const reason = t.reason === "take_profit" ? "target reached" : t.reason === "stop_loss" ? "stopped out"
      : t.reason === "break_even" ? "stopped at break-even" : t.reason === "trailing_stop" ? "trailing stop reached"
      : t.reason === "signal_flip" ? "signal reversed" : t.reason === "risk_halt" ? "risk halt" : "closed by you";
    await log("trade", `Closed ${t.isLong ? "long" : "short"} ${displayName(t.symbol)} at ${+t.exit.toPrecision(8)} (${reason}): ${t.pnl >= 0 ? "+" : ""}${t.pnl.toFixed(2)} USD`);
    // The alert: the MT5 bridge closes its copy of the trade (lib/alerts.ts).
    const units = t.quantity / usdRateOfSetup(t.setup);
    const model = modelOfReasoning(t.reasoning);
    await pushAlert({
      time: t.closedAt || Date.now(), type: "close", ref: t.id, symbol: t.symbol, side: t.isLong ? "buy" : "sell",
      lots: units / lotUnits(t.symbol), units, entry: t.entry, sl: t.stop, tp: t.takeProfit, riskUsd: 0, riskPct: 0, trailR: 0,
      model: model ? `SBT Model ${model}` : "", interval: t.interval, exit: t.exit, reason: t.reason, pnl: t.pnl,
    }).catch(() => {});
    await noteTrade("closed", t, t.reason, t.stop, firstStopOf(t.setup) || t.stop, t.closedAt || Date.now(), t.exit);
  }
}

// What became of a trade, in the Discord channel when it follows this account: it
// closed, or its stop moved. 'first': the stop it opened with, which R is measured by.
async function noteTrade(kind: "stop" | "closed", t: { symbol: string; isLong: boolean; interval: string; reasoning: string; entry: number; takeProfit: number },
                         how: string, stop: number, first: number, time: number, exit = 0): Promise<void> {
  if (!(await discordWants(t.interval).catch(() => null))?.[kind]) return;
  const model = modelOfReasoning(t.reasoning), risk = first > 0 ? Math.abs(t.entry - first) : 0;
  const ends = kind === "closed" ? exit : stop;
  noteAlert({ kind, how, time, symbol: t.symbol, interval: t.interval, buy: t.isLong, model: !model ? "" : model === "QML" ? "QML model" : `SBT Model ${model}`,
              entry: t.entry, stop, target: t.takeProfit, exit, r: risk > 0 ? (t.isLong ? ends - t.entry : t.entry - ends) / risk : null });
}

// After every change of the account: the drawdown halt and the equity curve.
export async function afterAccountChange(acc: { account: PaperAccount; halted: boolean; lastCurve: number }, s: Settings,
                                         tradeClosed: boolean, now = Date.now()): Promise<void> {
  acc.account.mark(now);
  if (tradeClosed) markUrgent(); // a trade opened or closed: saved at the end of this run
  const view = accountViewOf(acc.account, s.symbol, now, { halted: acc.halted });
  const risk = riskSettings(s);
  if (!acc.halted && drawdownReached(view, risk)) {
    acc.halted = true;
    await log("risk", `Trading halted: the account is ${drawdownPct(view.equity, view.peakEquity).toFixed(1)} % below its peak (limit ${risk.maxDrawdownPct.toFixed(0)} %). Open positions keep their stops; no new trade is placed until you resume.`);
    tradeClosed = true;
  }
  // A point on the equity curve at every closed trade and every five minutes.
  if (tradeClosed || now - acc.lastCurve >= 300_000) {
    acc.lastCurve = now;
    await equityPoint(acc.account, now);
  }
  await saveAccount(acc.account, acc.halted, acc.lastCurve);
}

// 'equity': what the account is worth, for a fixed amount at risk.
export function riskSettings(s: Settings, equity = 0) {
  return makeRiskSettings({
    riskPerTradePct: riskPctOf(s.risk, equity), maxDailyLossPct: s.risk.max_daily_loss_pct, maxDrawdownPct: s.risk.max_drawdown_pct,
    minRewardRisk: s.risk.min_reward_risk, minConfidence: s.risk.min_confidence, minAgreeing: s.risk.min_agreeing,
    maxOpenPositions: s.risk.max_open_positions, cooldownMinutes: s.risk.cooldown_minutes,
    // The paper account's leverage (1:100 by default): a trade is sized so that
    // its stop loses the risk per trade (1 %: 100 of 10,000), as far as the
    // free margin at that leverage allows. No 1/N share of the account per
    // position: a tight stop gets the size the full risk needs.
    maxLeverage: s.paper.leverage, positionShare: false,
  });
}

// The risk per trade as an alert says it, for the accounts that copy it.
const riskOf = (s: Settings, account: PaperAccount) => ({
  riskPct: +riskPctOf(s.risk, account.equity()).toFixed(2), ...(s.risk.risk_per_trade_usd > 0 ? { riskFixed: s.risk.risk_per_trade_usd } : {}),
});

// The risk rules on a trade of the strategy, on the market of 'settings'. Every
// trade is sized by the risk per trade: its stop loses that share of the
// account, or the fixed amount (lib/risksize.ts; in the account's dollars, also on a market priced in another
// currency, XAU/GBP: the position is held in dollar terms, lib/lots.ts).
export function weigh(signal: Signal, view: AccountView, settings: Settings, now: number): RiskDecision {
  return evaluate(signal, view, sbtRisk(riskSettings(settings, view.equity)), now);
}

// One trade per chart: one position per market, as in the C++, whichever
// timeframe found it. On an account with several timeframes the setup that
// executes first is traded; one that another timeframe executes while that
// trade is open is left (and not taken later). In the same minute the shorter
// timeframe is first (tickScheduled()). Positions of two timeframes on one
// market can still be open from before this rule: each is followed on its own
// until it closes. A position from before positions had a timeframe counts on
// every timeframe.
const onFrame = (p: { symbol: string; interval: string }, symbol: string, interval: string) =>
  p.symbol === symbol && (p.interval === "" || p.interval === interval);

export function positionOnFrame(account: PaperAccount, symbol: string, interval: string) {
  return account.positions().find((p) => onFrame(p, symbol, interval)) ?? null;
}

// The trade another timeframe has open on this market, null when there is none.
export function otherFrameTrade(account: PaperAccount, symbol: string, interval: string) {
  return account.positions().find((p) => p.symbol === symbol && !onFrame(p, symbol, interval)) ?? null;
}

// The market and timeframe of a trade, for a person ("EUR/USD 5m").
export const tradeOn = (t: { symbol: string; interval: string }) => `${displayName(t.symbol)} ${t.interval}`.trim();

// Why a setup is left while it is open.
const takenFirst = (p: { symbol: string; interval: string; isLong: boolean; openedAt: number }) =>
  `one trade per chart. The ${p.interval} ${p.isLong ? "BUY" : "SELL"} on ${displayName(p.symbol)} executed first (${utcText(p.openedAt)}) and is still open.`;

// The risk rules' view of the account for a trade on this market.
export function accountView(account: PaperAccount, settings: Settings, now: number, halted: boolean): AccountView {
  return accountViewOf(account, settings.symbol, now, { halted, inverse: inverseOf(settings.symbol) });
}

// The dollar rate of a market priced in another currency (XAU/GBP: the price
// of GBP/USD), from the candles read this run when that pair is among them,
// else asked for. 1: priced in dollars. 0: it could not be read (no trade).
export async function usdRateOf(settings: Settings, symbol: string, read?: Map<string, { candles: Candle[] }>): Promise<number> {
  const conv = dollarPair(symbol);
  if (!conv) return 1;
  let p = read?.get(conv.pair)?.candles.at(-1)?.close ?? 0;
  if (!(p > 0)) p = await priceNow(settings, conv.pair).catch(() => 0);
  if (!(p > 0)) return 0;
  return conv.invert ? 1 / p : p;
}

// Why a market priced in another currency is not traded: its dollar rate is unknown.
export function rateMissing(symbol: string): string {
  const conv = dollarPair(symbol);
  return `the ${displayName(conv?.pair ?? "")} price, which turns ${displayName(symbol)}'s ${quoteCurrency(symbol)} into the account's dollars, could not be read`;
}

// ---- the strategy's settings for the market on the chart ------------------------

export function sbtRules(s: Settings) {
  const pip = pipSize(s.symbol);
  return {
    swingStrength: s.sbt.swing_strength, zoneBody: s.sbt.zone === "body", zoneAtTwo: s.sbt.zone_at_two, blockExtreme: s.sbt.ob_extreme, stopBufferAtr: s.sbt.stop_buffer_atr, stopFarEdge: s.sbt.sl_far_edge, stopNearest: s.sbt.sl_nearest_pd, areaFullWick: s.sbt.area_full_wick, wickTest: s.sbt.wick_test, testAfterLeave: s.sbt.test_after_leave, nextAfterClose: s.sbt.next_after_close, stopEndsStructure: s.sbt.stop_ends_structure, twoCandleShift: s.sbt.two_candle_shift, pdFirstTest: s.sbt.pd_first_test, level3Follows: s.sbt.level3_follows, fiveWaves: s.sbt.five_waves,
    model1: s.sbt.model1, model2: s.sbt.model2, model3: s.sbt.model3, model4: s.sbt.model4, model5: s.sbt.model5,
    model7a: s.sbt.model7a, model7b: s.sbt.model7b, model8a: s.sbt.model8a, model8b: s.sbt.model8b,
    model9: s.sbt.model9, model10: s.sbt.model10, conditions: s.sbt.conditions, modelOrder: s.sbt.model_order,
    validation: s.sbt.validation,
    minCorrectionAtr: s.sbt.min_correction_atr, strictImpulse: s.sbt.strict_impulse, requirePdArray: s.sbt.require_pd_array,
    touchEntry: s.sbt.touch_entry,
    pdDistanceAtr: s.sbt.pd_distance_atr, maxArmedCandles: s.sbt.max_wait_candles,
    // Fixed exits in pips are an option (off: the stop at the previous
    // demand or supply, the target at Level 3's body).
    fixedStop: s.sbt.sl_pips * pip, fixedTarget: s.sbt.tp_pips * pip,
  };
}

export const modelName = (setup: Setup) => `SBT Model ${modelLabel(setup.model)}`;
const actionOf = (setup: Setup) => (setup.direction === "bullish" ? Action.Buy : Action.Sell);

// ---- the setup as the panel shows it (TradingEngine::signalFor) -----------------

export function signalFor(engine: Engine, s: Setup): Signal {
  const bull = s.direction === "bullish";
  const signal = s.status === "triggered" || s.status === "entered";
  const sig = makeSignal({ action: signal ? actionOf(s) : Action.Hold, leaning: actionOf(s) });
  const rules = engine.settings();
  // Before the retest the levels are the plan: entry at the zone, the stop
  // beyond it, the target at Level 3's body as it stands (not its wick).
  const buffer = rules.stopBufferAtr * engine.atr();
  sig.stop = s.stop > 0 ? s.stop : plannedStop(s, buffer, rules.stopFarEdge === true);
  sig.takeProfit = s.target > 0 ? s.target : level3Target(s);
  sig.entry = s.entry > 0 ? s.entry : s.retest.index >= 0 ? s.retest.price : bull ? s.zoneTop : s.zoneBottom;
  if (s.stop <= 0 && rules.fixedStop > 0) sig.stop = bull ? sig.entry - rules.fixedStop : sig.entry + rules.fixedStop;
  if (s.target <= 0 && rules.fixedTarget > 0) sig.takeProfit = bull ? sig.entry + rules.fixedTarget : sig.entry - rules.fixedTarget;
  sig.rewardRisk = rewardRisk(actionOf(s), sig.entry, sig.stop, sig.takeProfit);
  // The rules alone: the strategy itself is the one voter.
  sig.confidence = signal ? 100 : 0;
  sig.voters = 1;
  sig.agreeing = 1;
  sig.lead = "sbt";
  const pd = s.confirmations.map((a) => pdName(a.kind, a.bullish)).join(", ");
  const zone = zoneName(s);
  const block = rules.blockExtreme ? (bull ? "lowest bearish" : "highest bullish") : bull ? "last bearish" : "last bullish"; // Models 4 and 5
  const middle =
    s.model === 2 ? `${bull ? ", a demand candle" : ", a supply candle"} whose body touches the area of 1, `
    : s.model === 3 ? ", a fair value gap overlapping the area of 1, "
    : s.model === 4 ? `, the ${block} candle before the BOS (the MCOB) with a fair value gap after it, `
    : s.model === 5 ? `, the ${block} candle on the area of 1 (the SCOB) with a fair value gap after it, `
    : s.model === 71 || s.model === 72
      ? `, the demand at the area of 2 tested before the BOS, ${s.model === 71 ? (bull ? "a support above it" : "a resistance below it") : "an IDM order block above it"} to induce early entries, broken, `
    : s.model === 81 || s.model === 82
      ? `, no PD array on the area of 1, ${s.model === 81 ? (bull ? "a support above it" : "a resistance below it") : "an IDM order block above it"} to induce early entries, broken, `
    : s.model === 9 ? ", no PD array on the area of 1 and no inducement, the previous PD array tested and a close in the area of 1, "
    : s.model === 10 ? ", a PD array tested at the area of 2 and no inducement, "
      + (s.retest.index >= 0 ? (s.pdTouched ? "the previous PD array tested" : "the mitigation swept")
        : s.mitigation <= 0 ? "the previous PD array tested"
        : s.gapTop > s.gapBottom ? "the previous PD array tested or the mitigation swept"
        : "the mitigation swept")
      + " and a close in the area of 2, "
    : ", ";
  sig.reasoning = `SBT Model ${modelLabel(s.model)}, ${s.direction}: 1-2-3 with a BOS beyond Level 1${middle}`
    + (s.retest.index >= 0 ? `the ${zone} retested` : `waiting for the retest of the ${zone}`)
    + (pd ? `; PD arrays: ${pd}` : "") + ".";
  switch (s.status) {
    case "armed":
      sig.note = `Setup armed: waiting for the retest of the ${zone}.`
        + (s.shiftedFrom > 0
          ? ` SBT Model ${modelLabel(s.shiftedFrom)} ${s.shiftedOnStop ? "traded and its trade closed" : "was invalidated"}: the structure carries on as SBT Model ${modelLabel(s.model)}.`
          : "");
      break;
    case "triggered": sig.note = "Retest confirmed: entry at the next candle's open."; break;
    case "entered": break;
    case "target": sig.note = "The target was reached."; break;
    case "stopped": sig.note = "The stop was reached."; break;
    default: sig.note = s.note;
  }
  return sig;
}

// The setup the panel shows and the chart draws: one entered (on live
// prices), then triggered, then armed (of two on one structure, the nearer
// zone). Nothing in play: the newest trade that ended (target or stopped),
// until a newer structure breaks. Never an invalidated, skipped or expired
// setup: it leaves the chart at once, and the panel says what the newest
// structure is (the engine looks for one on every closed candle). Never a
// trade made in the history.
export function currentSetup(engine: Engine, price: number): Setup | null {
  const all = engine.setups();
  for (const want of ["entered", "triggered", "armed"] as const) {
    let found: Setup | null = null;
    for (let i = all.length - 1; i >= 0; i--) {
      const it = all[i];
      if (it.status !== want || (want === "entered" && it.historical)) continue;
      if (!found) { found = it; continue; }
      if (want === "armed" && it.level1.time === found.level1.time && it.direction === found.direction) {
        const distance = (x: Setup) => (price > x.zoneTop ? price - x.zoneTop : price < x.zoneBottom ? x.zoneBottom - price : 0);
        if (distance(it) < distance(found)) found = it;
      }
    }
    if (found) return found;
  }
  let last: Setup | null = null;
  let lastTime = -1;
  for (let i = all.length - 1; i >= 0; i--) {
    const it = all[i];
    if (it.historical || (it.status !== "target" && it.status !== "stopped")) continue;
    const t = Math.max(it.updated, it.outcomeTime);
    if (t > lastTime) { last = it; lastTime = t; }
  }
  return last && engine.validation().time <= lastTime ? last : null;
}

const point = (p: { index: number; time: number; price: number }) => (p.index < 0 && p.time === 0 ? null : { price: p.price, time: p.time });

export function setupView(s: Setup, state: MarketState, shift: Readonly<WaveShift> | null = null): SetupView {
  // The 5 waves rule: the waves before this setup's break, while the engine still has them.
  const counted = s.waves && shift && shift.direction === s.direction && shift.wave3.time === s.level1.time;
  const at = (p: { price: number; time: number }) => ({ price: p.price, time: p.time });
  return {
    ...(s.waves ? { waves: counted ? { origin: at(shift.origin), wave1: at(shift.wave1), wave2: at(shift.wave2) } : null } : {}),
    id: s.id, model: s.model, label: modelLabel(s.model), modelName: modelName(s), zoneName: zoneName(s), direction: s.direction,
    status: statusName(s.status), note: s.note, shiftedFrom: s.shiftedFrom > 0 ? modelLabel(s.shiftedFrom) : "",
    shiftedOnStop: s.shiftedFrom > 0 && s.shiftedOnStop, level1: point(s.level1), level2: point(s.level2), bos: point(s.bos),
    level3: point(s.level3), level3Body: level3Target(s), level3Confirmed: s.level3Confirmed,
    zone: { top: s.zoneTop, bottom: s.zoneBottom, time: s.zoneTime }, retest: point(s.retest),
    gap: (s.model >= 3 && s.model <= 5) || s.model === 9 || (s.model === 10 && s.gapTop > s.gapBottom) ? { top: s.gapTop, bottom: s.gapBottom, time: s.gapTime } : null,
    mitigation: s.model === 10 && s.mitigation > 0 ? { price: s.mitigation, swept: s.swept, sweep: s.sweepExtreme } : null,
    demand: s.model === 2 || s.model === 4 || s.model === 5 ? { high: s.demandHigh, low: s.demandLow, time: s.demand.time } : null,
    previous: s.previousTop > s.previousBottom ? { top: s.previousTop, bottom: s.previousBottom, time: s.previousTime, ...(s.previousKind ? { kind: s.previousKind } : {}) } : null,
    inducement: s.induced ? { time: s.inducement.time, price: s.inducement.price, top: s.inducementTop, bottom: s.inducementBottom, orderBlock: s.inducedByOb } : null,
    entry: s.entry, entryTime: s.entryTime, stop: s.stop, target: s.target > 0 ? s.target : level3Target(s), rewardRisk: s.rewardRisk,
    confirmations: s.confirmations.map((a) => ({ kind: pdName(a.kind, a.bullish), top: a.top, bottom: a.bottom, time: a.time })),
    traded: state.placed.includes(s.id), outcome: state.outcomes[s.id] ?? "", updated: s.updated,
  };
}

// What the models get about the setup (TradingEngine::setupJson), also kept
// with the trade for its story.
export function setupJson(engine: Engine, s: Setup, state: MarketState): Record<string, unknown> {
  const v = setupView(s, state, engine.waveShift()) as unknown as Record<string, unknown>;
  const o: Record<string, unknown> = { ...v };
  for (const key of ["traded", "outcome", "updated", "id"]) delete o[key];
  o.strategy = modelName(s);
  o.setupId = s.id; // the engine's setup: a trade closed early releases its structure (closedTrades())
  o.atr = engine.atr();
  if (s.stop <= 0) {
    const planned = signalFor(engine, s);
    o.planned_stop = planned.stop;
    o.planned_entry = planned.entry;
  }
  return o;
}

function checksOf(decision: RiskDecision) {
  return decision.checks.map((c) => ({ name: c.label, passed: c.pass, detail: c.detail }));
}

// ---- one run of the bot -------------------------------------------------------

export interface TickResult { ran: boolean; error: string }

// The minute a position was last looked at, as it was then.
// 'at': when those prices were read, where they were shared by a run (lib/sameprices.ts).
export interface Seen { time: number; high: number; low: number; at?: number }

// The price now and the extremes it reached since the last look: candles
// newer than the one seen count whole; the one seen only beyond its high and
// low then. Any other candle that began at or before the entry (the minute
// the position was opened in) counts only by its close: its range may be
// from before the entry.
// The same, minute by minute: each minute's close, high and low, by the
// same rules (the minute last looked at only by a new high or low beyond what
// was seen then, the minute of the entry only by its close). The trailing
// stop needs the order: each minute is checked against the stop as it stood.
// 'open' only for a whole minute (NaN for the two kinds above).
export function minutesSince(recent: Candle[], seen: Seen | undefined, openedAt: number): { open: number; last: number; high: number; low: number }[] {
  const out: { open: number; last: number; high: number; low: number }[] = [];
  for (const c of recent) {
    if (seen && c.openTime < seen.time) continue;
    if (seen && c.openTime === seen.time)
      out.push({ open: NaN, last: c.close, high: c.high > seen.high ? c.high : c.close, low: c.low < seen.low ? c.low : c.close });
    else if (c.openTime <= openedAt) out.push({ open: NaN, last: c.close, high: c.close, low: c.close });
    else out.push({ open: c.open, last: c.close, high: c.high, low: c.low });
  }
  return out;
}

// The price a minute that reached the stop is checked with: a stop fills at the
// stop, so the trade loses the risk it was sized for, however far that minute
// went on; only a minute that opened past it (a gap) fills at its open. In a
// minute seen in part before, and in the minute of the entry (no open), the
// price was still on the right side of the stop then: it has crossed it since.
// (The paper account fills a stop at the price given when that is past the stop.)
export function stopCheckPrice(isLong: boolean, stop: number, m: { open: number; last: number; high: number; low: number }): number {
  const reached = isLong ? m.low <= stop : m.high >= stop;
  if (!reached) return m.last;
  if (Number.isFinite(m.open) && (isLong ? m.open <= stop : m.open >= stop)) return m.open;
  return isLong ? Math.max(m.last, stop) : Math.min(m.last, stop);
}

// What the log writes once: a setup's event (a Model 1 setup taken over from
// another model is armed, or ends, a second time). A WAIT has no setup id: it
// is told apart by its break of structure, or only the first WAIT ever on a
// market would be written.
export function eventKey(e: SbtEvent): string {
  const s = e.setup;
  if (e.kind === "wait") return `wait|${s.direction}|${s.bos?.time ?? 0}`;
  return `${s.id}|${e.kind}${s.shiftedFrom > 0 ? `|${s.shiftedFrom}` : ""}`;
}

export function movedSince(recent: Candle[], seen: Seen | undefined, openedAt: number): { last: number; high: number; low: number } {
  const last = recent[recent.length - 1].close;
  let high = last, low = last;
  for (const c of recent) {
    if (seen && c.openTime < seen.time) continue; // applied at an earlier look
    if (seen && c.openTime === seen.time) {
      if (c.high > seen.high) high = Math.max(high, c.high);
      if (c.low < seen.low) low = Math.min(low, c.low);
    } else if (c.openTime <= openedAt) {
      continue; // began before the entry: only its close (above) counts
    } else {
      high = Math.max(high, c.high);
      low = Math.min(low, c.low);
    }
  }
  return { last, high, low };
}

async function candlesSince(src: MarketSource, symbol: string, since: number): Promise<Candle[]> {
  const minutes = Math.min(1000, Math.max(5, Math.ceil((Date.now() - since) / 60000) + 2));
  return src.candles(symbol, "1m", minutes);
}

// The markets the bot scans: every market in the watchlist, the site's default
// market first, all on one strategy timeframe (settings.interval: each
// browser's own, see forDevice; each browser's chart has its own market and
// timeframe too). Each has its own history, state
// and trades; a setup on any of them is traded without its chart being open.
export function scanList(settings: Settings): string[] {
  const list = settings.watchlist[settings.source] ?? [];
  return [settings.symbol, ...list.filter((s) => s !== settings.symbol)];
}

// The settings as seen from one market of the watchlist.
export const onMarket = (settings: Settings, symbol: string): Settings => ({ ...settings, symbol });

// The settings as seen from one browser: its own strategy timeframe (Settings
// → Strategy timeframe, kept in its cookie) when the account offers it, else
// the account's default.
export function forDevice(settings: Settings, strategy?: string): Settings {
  return strategy && strategy !== settings.interval && offeredTimeframes(settings).includes(strategy)
    ? { ...settings, interval: strategy } : settings;
}

// Which timeframe each browser trades on, so that a scheduler runs them all.
// A browser not seen for this long is left out.
const DEVICE_DAYS = 30;
interface DeviceSeen { interval: string; seen: number }

export async function noteDevice(device: string | undefined, interval: string, now = Date.now()): Promise<void> {
  if (!device) return;
  const all = await getJson<Record<string, DeviceSeen>>("bot:devices", {});
  const had = all[device];
  if (had && had.interval === interval && now - had.seen < 3_600_000) return; // written at most once an hour
  all[device] = { interval, seen: now };
  for (const [id, d] of Object.entries(all)) if (now - d.seen > DEVICE_DAYS * 86_400_000) delete all[id];
  await setJson("bot:devices", all);
}

// The timeframes a scheduler runs: every one the account's bot trades (Settings
// → Bot timeframes); without its own, those of the browsers seen in the last
// 30 days, else the account's default.
export async function strategyIntervals(settings: Settings, now = Date.now()): Promise<string[]> {
  if (settings.timeframes.length) return offeredTimeframes(settings);
  const all = await getJson<Record<string, DeviceSeen>>("bot:devices", {});
  const chosen = Object.values(all).filter((d) => now - d.seen <= DEVICE_DAYS * 86_400_000).map((d) => d.interval);
  const offered = offeredTimeframes(settings).filter((i) => chosen.includes(i));
  return offered.length ? offered : [settings.interval];
}

// Accounts run at the same time by one scheduler call (each on its own data
// and lock; the price service is asked by at most this many at once).
const ACCOUNTS_AT_ONCE = 3;
const BUSY_TRIES = 40; // a quarter of a second each

// For a scheduler (/api/tick): every account, each on its own data, one run
// on every timeframe it trades. Every account is run on the same prices, each
// market read once (lib/sameprices.ts).
export async function tickScheduled(): Promise<TickResult & { intervals: string[]; accounts: string[] }> {
  const accounts = await botAccounts();
  await pricesIn().catch(() => undefined); // (what cannot be read is said by the run itself)
  const all = new Set<string>();
  let ran = false;
  let error = "";
  await withSharedPrices(() => pool(accounts, ACCOUNTS_AT_ONCE, (user) => asUser(user, async () => {
    try {
      const intervals = await strategyIntervals(await loadSettings());
      for (const interval of intervals) {
        all.add(interval);
        let r = await tick(true, interval, "", false);
        // Its own open page is running it just now: after that, so that no
        // account misses the minute the others are weighed on.
        for (let i = 0; i < BUSY_TRIES && !r.ran && !r.error; i++) {
          await new Promise((done) => setTimeout(done, 250));
          r = await tick(true, interval, "", false);
        }
        ran ||= r.ran;
        if (r.error && !error) error = accounts.length > 1 ? `${user}: ${r.error}` : r.error;
      }
    } catch (e) {
      if (!error) error = `${user}: ${(e as Error).message}`; // the other accounts still run
    }
  })));
  // After every account has traded, so that Discord never holds an entry up.
  await sendDiscord();
  return { ran, error, intervals: [...all], accounts };
}

// Capital.com's candles are final a little after their end (lib/market/capital.ts:
// 16 seconds, an hour's a minute). When a candle some account trades on has just
// ended, the run waits for that, so that its entry comes now and not with the next
// run a minute later. (An hour's is final by the next run, which is in time for it.)
// Then every market is read, all at once: the accounts find the prices there.
const WAIT_MOST_MS = 20_000;
const FIRST_READ_MS = 60_000; // a server that has just started reads the whole history: at most this long before the accounts run
async function pricesIn(): Promise<void> {
  const plan = await tickPlan();
  const src = sourceFor(defaultSource());
  if (!src.settle) return;
  const now = Date.now(), offered = src.markets();
  const wanted = new Map<string, [string, string]>();
  let until = now;
  for (const { intervals, markets } of plan) for (const interval of intervals) {
    for (const symbol of markets) if (offered.includes(symbol)) wanted.set(`${symbol}|${interval}`, [symbol, interval]);
    const settle = src.settle(interval), ended = now - (now % intervalMs(interval));
    if (settle <= WAIT_MOST_MS) until = Math.max(until, ended + settle);
  }
  if (until > now) await new Promise((done) => setTimeout(done, until - now + 50));
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.allSettled([...wanted.values()].map(([symbol, interval]) => src.candles(symbol, interval, HISTORY_MIN))),
    new Promise((done) => { timer = setTimeout(done, FIRST_READ_MS); }),
  ]);
  clearTimeout(timer);
}

// For a timer that runs the work in small pieces (on Cloudflare's Free plan a
// request may make only 50 outside calls, and all accounts at once make far
// more): which account runs which timeframes.
export async function tickPlan(): Promise<{ user: string; intervals: string[]; markets: string[] }[]> {
  const plan: { user: string; intervals: string[]; markets: string[] }[] = [];
  for (const user of await botAccounts()) {
    await asUser(user, async () => {
      try {
        const settings = await loadSettings();
        plan.push({ user, intervals: await strategyIntervals(settings), markets: scanList(settings) });
      } catch { /* an account whose settings cannot be read: left out this time */ }
    });
  }
  return plan;
}

// One piece of the plan: one account, one timeframe (and, given, one market of it).
export async function tickOne(user: string, interval: string, market = ""): Promise<TickResult> {
  if (!(await botAccounts()).includes(user)) return { ran: false, error: `${user}: no such account` };
  return asUser(user, () => tick(true, interval, market));
}

// The settings as seen from a browser's chart: its market when it is one of
// the watchlist, else the site's default market.
export function onChart(settings: Settings, symbol?: string): Settings {
  return symbol && (settings.watchlist[settings.source] ?? []).includes(symbol) ? onMarket(settings, symbol) : settings;
}

// At most 'limit' at a time (the price services limit how fast they are asked).
async function pool<T>(items: T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await work(items[next++]);
  }));
}

// 'strategy': the timeframe of the browser that asked (its own); the site's
// default without one. Each timeframe has its own markets' states and runs.
// 'market': one market of the watchlist only (a timer in pieces, tickOne).
// 'send': post the setup alerts it noted (the scheduler does so after them all).
export async function tick(force = false, strategy?: string, market = "", send = true): Promise<TickResult> {
  // An account left out of BOT_ACCOUNTS is not run, not even by its own open page.
  const only = botOnly();
  if (only && !only.includes(currentUser().toLowerCase())) return { ran: false, error: "" };
  const settings = forDevice(await loadSettings(), strategy);
  const lastRun = await getJson<number>(`bot:lastRun:${settings.interval}`, 0);
  if (!force && Date.now() - lastRun < TICK_EVERY_MS) return { ran: false, error: "" };
  const result = await withLock("tick", 55_000, () => runTick(settings, market));
  // Vercel Blob: saved now after a trade, otherwise every DATABASE_SAVE_MINUTES.
  await flush();
  // The trade copier (Broker page): what this run opened, closed or moved, on cTrader.
  if (result?.ran) await ctraderSync().catch(async (e) => log("error", `cTrader: ${(e as Error).message}`));
  // The setup alerts in the Discord channel (lib/discord.ts).
  if (send && result?.ran) await sendNoted().catch(async (e) => log("error", `Discord: ${(e as Error).message}`));
  return result ?? { ran: false, error: "" };
}

async function runTick(settings: Settings, market = ""): Promise<TickResult> {
  const now = Date.now();
  const src = samePrices(sourceFor(settings.source));
  const step = intervalMs(settings.interval);
  // One market only (a timer in pieces): its own open positions; the first
  // market's piece also takes the account's chores and the positions on markets
  // no longer watched.
  const watched = scanList(settings);
  const markets = market ? watched.filter((s) => s === market) : watched;
  const first = !market || market === watched[0];
  const mine = (symbol: string) => !market || symbol === market || (first && !watched.includes(symbol));
  // ---- the candles of every market in the watchlist ----
  const fetched = new Map<string, { candles: Candle[]; error: string }>();
  const reading = settings.news.enabled ? loadCalendar(now).catch(() => null) : null; // meanwhile
  await pool(markets, 3, async (symbol) => {
    try {
      fetched.set(symbol, { candles: await history(src, symbol, settings.interval, now), error: "" });
    } catch (e) {
      fetched.set(symbol, { candles: [], error: e instanceof MarketError ? e.message : `The prices of ${displayName(symbol)} could not be read: ${(e as Error).message}` });
    }
  });
  const calendar = reading ? await reading : null;
  if (calendar) await noteCalendar(calendar);
  const news = calendar?.events ?? [];
  const acc = await loadAccount(settings);
  let closedAny = false;

  // ---- wrong closes from before the fix (lib/repair.ts), a few per run ----
  if (first && await repairCloses(src, acc.account, now)) await afterAccountChange(acc, settings, true, now);
  // ---- trades you asked to have taken off the history (once) ----
  if (first && await removeListed(acc.account)) await afterAccountChange(acc, settings, true, now);

  // ---- open positions (on any market) against their stops and targets ----
  // On one-minute candles, whatever timeframe this run is for: every browser
  // runs its own (5m or 15m), all on one account, and a longer
  // timeframe's candle that began before a trade opened carries a high and a
  // low from before it. Each position is followed from its own entry on
  // (bot:checked, by position): of the minute last looked at only a new high
  // or low beyond what was seen then counts, every later minute whole, and the
  // minute of the entry only by its close (see movedSince()).
  const checked = await getJson<Record<string, Seen>>("bot:checked", {});
  // Break-even and the trailing stop (lib/trail.ts), by position.
  const trails = await getJson<Record<string, Trail>>("bot:trail", {});
  const trailR = settings.risk.trail_r;
  const bePct = settings.risk.breakeven_pct;
  const costPct = 2 * settings.paper.fee_pct + settings.paper.slippage_pct;
  for (const p of acc.account.positions()) {
    if (!mine(p.symbol)) continue;
    try {
      const seen = checked[p.id];
      const since = seen ? seen.time : p.openedAt;
      const recent = (await candlesSince(src, p.symbol, since)).filter((c) => c.openTime + 60_000 > since);
      if (!recent.length) continue;
      const newest = recent[recent.length - 1];
      // Where a scheduler runs the accounts together, its run alone weighs the
      // trades, all at the same prices (lib/sameprices.ts): an open page, which
      // comes every few seconds, only shows this one at the price now.
      if (!src.shared && sharedLately(now)) {
        acc.account.reprice(p.id, newest.close);
        continue;
      }
      // Weighed on these prices already (an account on several timeframes), or
      // on newer ones; or opened in this same minute, by an open page a moment
      // before the others: the next run weighs it with them.
      const at = src.readAt(p.symbol, "1m");
      if (at && ((seen?.at ?? 0) >= at || Math.floor(p.openedAt / 60_000) >= Math.floor(at / 60_000))) continue;
      checked[p.id] = { time: newest.openTime, high: newest.high, low: newest.low, at: at || Date.now() };
      let trail = trails[p.id] ?? startTrail(p);
      if (trail) trails[p.id] = trail;
      let stop = p.stop;
      // The Discord channel hears where the stop is now, once for this run, however many steps it took.
      let moved = "";
      const sayMoved = async () => {
        if (moved && trail) await noteTrade("stop", p, moved, stop, trail.first, now);
        moved = "";
      };
      for (const minute of minutesSince(recent, seen, p.openedAt)) {
        // The minute against the stop as it stood, then its high or low may move the stop.
        const closed = acc.account.onPriceFor(p.id, stopCheckPrice(p.isLong, stop, minute), minute.high, minute.low, now);
        if (closed.length) {
          closedAny = true;
          for (const t of closed) {
            const as = stoppedAs(trail, stop);
            if (t.reason === "stop_loss" && as !== "stop_loss" && relabel(acc.account, t.id, as)) t.reason = as;
          }
          await sayMoved();
          await recordClosed(closed);
          break;
        }
        if (!trail || !(trail.mode || trailR > 0 || bePct > 0)) continue;
        const was = trail.locked;
        const step = stepStop(p, stop, trail, minute.high, minute.low, { trailR, bePct }, costPct);
        if (step.stop === stop) continue;
        const name = tradeName(p);
        if (trail.mode === "trail") {
          // Set by hand: it follows the price at the distance chosen (each whole R it locks is said).
          const locked = trail.locked > 0 ? `+${trail.locked}R locked` : "at the entry or better";
          if (!moveStop(acc.account, p.id, step.stop, trail.first, now, step.event ? `Trailing stop (set by hand): ${locked}` : "")) { trail.locked = was; continue; }
          stop = step.stop;
          closedAny = true;
          if (step.event) {
            await log("trade", `Trailing stop: ${name}, set by hand to follow ${trail.r}R behind the price; its stop is now ${+stop.toPrecision(8)}, ${locked}.`);
            moved = "trailing_stop";
          }
          continue;
        }
        const note = step.event === "locked" ? `Trailing stop: +${trail.locked}R locked`
          : step.event === "break-even" ? `Break-even: ${bePct}% of the way to the target, the stop moved to the entry` : "";
        if (!moveStop(acc.account, p.id, step.stop, trail.first, now, note)) { trail.locked = was; continue; }
        stop = step.stop;
        closedAny = true; // saved with the account
        if (step.event) moved = step.event === "locked" ? "trailing_stop" : "break_even";
        const reached = ((p.isLong ? trail.best - p.entry : p.entry - trail.best) / trail.risk).toFixed(2);
        if (step.event === "break-even")
          await log("trade", `Break-even: ${name} went ${bePct}% of the way to its target (best ${+trail.best.toPrecision(8)}, target ${+p.takeProfit.toPrecision(8)}); its stop moved from ${+trail.first.toPrecision(8)} to the entry, ${+p.entry.toPrecision(8)}.`);
        if (step.event === "locked")
          await log("trade", was < 0
            ? `Trailing stop: ${name} went ${reached}R its way (best ${+trail.best.toPrecision(8)}); its stop moved from ${+trail.first.toPrecision(8)} to ${+stop.toPrecision(8)}, +${trail.locked}R locked (the full ${trailR}:1; the entry was ${+p.entry.toPrecision(8)}). It now follows the best price ${trailR}R behind; the target stays at ${+p.takeProfit.toPrecision(8)}.`
            : `Trailing stop: ${name} reached ${reached}R (best ${+trail.best.toPrecision(8)}); its stop is now ${+stop.toPrecision(8)}, +${trail.locked}R locked.`);
      }
      await sayMoved();
    } catch {
      /* a market this service does not offer keeps its last price */
    }
  }
  const open = new Set(acc.account.positions().map((p) => String(p.id)));
  for (const id of Object.keys(checked)) if (!open.has(id)) delete checked[id];
  for (const id of Object.keys(trails)) if (!open.has(id)) delete trails[id];
  await setJson("bot:checked", checked);
  await setJson("bot:trail", trails);

  // ---- the strategy on every market: entries placed whatever chart is open ----
  const discord = await discordWants(settings.interval); // the setup alerts of the Discord channel follow this account (null: no)
  let error = "";
  let scanned = false;
  for (const symbol of markets) {
    const m = onMarket(settings, symbol);
    const key = marketKey(m);
    const got = fetched.get(symbol)!;
    if (symbol === settings.symbol) error = got.error;
    if (!got.candles.length) {
      await setJson(`view-error:${key}`, { error: got.error || "No candles.", time: now });
      continue;
    }
    scanned = true;
    const saved = await getJson<MarketState | null>(`bot:${key}`, null);
    const state: MarketState = saved ?? { liveSince: now, lastTick: 0, traded: [], placed: [], outcomes: {}, logged: [], lastDecision: null };
    // The gap rule: candles missed while nobody ran the bot are history.
    if (state.lastTick > 0 && now - state.lastTick > Math.max(1.5 * step, 90_000)) {
      state.liveSince = now;
      const minutes = Math.round((now - state.lastTick) / 60000);
      // In Vercel Blob a look is uploaded only now and then (a trade at once):
      // a server instance that has just started knows the last look saved,
      // not the last one made by the instance before it.
      const every = saveEveryMs(now);
      const newInstance = databaseKind() === "blob" && !reads.has(readKey(key)) && now - state.lastTick <= every + 5 * 60_000;
      await log("info", newInstance
        ? `SBT: a new server instance started; the last look it has on record for ${displayName(symbol)} ${settings.interval} is ${minutes} min old (looks are saved every ${Math.round(every / 60000)} minutes, trades at once). It cannot tell what was looked at since, so those candles are read as history and not traded again.`
        : `SBT: candles were missed on ${displayName(symbol)} ${settings.interval} (the bot did not run for ${minutes} min); what happened meanwhile is read as history and not traded.`);
    }
    if (!saved) {
      await log("info", `SBT read the price history of ${displayName(symbol)} ${settings.interval} to find the present structure. Nothing in the history is traded or listed: only setups made on live prices are.`);
    }
    // History first, then live.
    const handled: SbtEvent[] = [];
    const engine = replay(m, got.candles, state, handled, closedTrades(acc.account, m, got.candles[0]?.openTime ?? 0));
    const newest = got.candles[got.candles.length - 1];
    const price = newest.close;
    // The candle forming now (when the newest one has closed, the next one).
    const forming = newest.closed ? newest.openTime + step : newest.openTime;
    state.usdRate = await usdRateOf(m, symbol, fetched);
    // The account's strategy: the SBT models, or the QML model alone (lib/qmlmodel.ts).
    const qml = m.strategy === "qml" ? await handleQml(got.candles, m, state, acc, price, now, forming, news, discord) : null;
    if (qml === null) {
      const made = await handleEvents(handled, engine, m, state, acc, price, now, forming, news, got.candles);
      if (discord) noteSetups(engine, m, state, discord, made, newest, now, news);
    }
    let view = buildView(engine, m, state, acc.account, acc.halted, price, got.candles.length, now, key);
    if (qml !== null) {
      const qmlNote = qml.note;
      // No SBT setup is shown or traded on a QML account: the panel says where the QML model stands, the chart draws its setup.
      view = { ...view, sbt: null, setups: [], validation: null, pdArrays: [], qml: qml.draw,
        signal: { ...view.signal, state: "ready", action: "hold", leaning: "hold", entry: 0, stop: 0, takeProfit: 0, rewardRisk: 0, confidence: 0,
          reasoning: "", note: qmlNote, checks: [], allowed: false, placeable: false, traded: false, outcome: "", quantity: 0, riskReason: "" } };
    }
    state.lastTick = now;
    state.logged = keep(state.logged, 3000);
    state.traded = keep(state.traded, 2000);
    state.placed = keep(state.placed, 2000);
    await setJson(`bot:${key}`, state);
    await setJson(`view:${key}`, view);
  }
  if (closedAny || scanned) await afterAccountChange(acc, settings, closedAny, now);
  await setJson(`bot:lastRun:${settings.interval}`, now);
  return { ran: true, error };
}

// Said once when the news calendar cannot be read, and once when it can again.
async function noteCalendar(calendar: Calendar): Promise<void> {
  const warned = await getJson<boolean>("news:warned", false);
  if (calendar.error && !warned) {
    await setJson("news:warned", true);
    await log("risk", `The news calendar could not be read (${calendar.error}). `
      + (calendar.read > 0
        ? `The copy read on ${new Date(calendar.read).toISOString().slice(0, 16).replace("T", " ")} UTC is used meanwhile.`
        : "No copy of it is kept yet, so no trade is held back around news until it can be read; the server tries again every ten minutes."));
  } else if (!calendar.error && warned) {
    await setJson("news:warned", false);
    await log("info", "The news calendar is read again.");
  }
}

async function handleEvents(events: SbtEvent[], engine: Engine, settings: Settings, state: MarketState,
                            acc: { account: PaperAccount; halted: boolean; lastCurve: number }, price: number, now: number,
                            forming: number, news: NewsEvent[], candles: Candle[] = []): Promise<Setup[]> {
  const made: Setup[] = []; // the setups said for the first time now
  const name = `${displayName(settings.symbol)} ${settings.interval}`;
  const logged = new Set(state.logged);
  const once = async (e: SbtEvent, kind: string, text: string) => {
    const k = eventKey(e);
    if (logged.has(k)) return;
    if (e.kind === "armed") made.push(e.setup);
    logged.add(k);
    state.logged.push(k);
    await log(kind, text);
  };
  for (const e of events) {
    if (!e.live) continue; // history: never acted on
    const s = e.setup;
    const dir = s.direction;
    // The 5 waves rule: the break is said once, before what the models make of it.
    if ((e.kind === "armed" || e.kind === "wait") && s.waves) {
      const shift = engine.waveShift();
      const k = `waves|${dir}|${s.bos.time}`;
      if (shift && shift.bos.time === s.bos.time && !logged.has(k)) {
        logged.add(k);
        state.logged.push(k);
        const px = (v: number) => +v.toPrecision(8);
        const down = dir === "bearish";
        await log("info", `${name}: five waves ${down ? "down inside the bullish" : "up inside the bearish"} structure. From its ${down ? "top" : "bottom"} ${px(shift.origin.price)}: wave 1 ${px(shift.wave1.price)}, wave 2 ${px(shift.wave2.price)}, wave 3 ${px(shift.wave3.price)}, wave 4 ${px(shift.wave4.price)}; the fifth closed ${down ? "below" : "above"} wave 3 at ${px(shift.bos.price)}. The structure is ${dir} now: that close is its break of structure (Level 1 is wave 3, Level 2 wave 4), and the bot works on ${dir} setups from here.`);
      }
    }
    if (e.kind === "armed" && s.shiftedFrom > 0) {
      // Held back while another model had the structure (Model 4 for Model 1;
      // the model that traded it first for the others): that model was
      // stopped out, or invalidated, so this one carries on.
      const how = handedHow(engine, s);
      await once(e, "signal", `${modelName(s)}, ${name} ${dir}: SBT Model ${modelLabel(s.shiftedFrom)} ${how}, so the structure carries on as SBT Model ${modelLabel(s.model)}${s.shiftedOnStop ? " at once" : ""}. Waiting for the retest of the ${zoneName(s)} ${+s.zoneBottom.toPrecision(8)} – ${+s.zoneTop.toPrecision(8)}; target ${+level3Target(s).toPrecision(8)} (Level 3's body).`);
    } else if (e.kind === "armed") {
      await once(e, "signal", `${modelName(s)}, ${name} ${dir}: Level 1 ${+s.level1.price.toPrecision(8)}, Level 2 ${+s.level2.price.toPrecision(8)}, BOS at ${+s.bos.price.toPrecision(8)}. Waiting for the retest of the ${zoneName(s)} ${+s.zoneBottom.toPrecision(8)} – ${+s.zoneTop.toPrecision(8)}.`);
    } else if (e.kind === "wait") {
      await once(e, "info", `${name} ${dir}: break of structure at ${+s.bos.price.toPrecision(8)} (Level 1 ${+s.level1.price.toPrecision(8)}, Level 2 ${+s.level2.price.toPrecision(8)}), WAIT for every SBT model: ${s.note.startsWith("WAIT: ") ? s.note.slice(6) : s.note}.`);
    } else if (e.kind === "triggered") {
      await once(e, "signal", `${modelName(s)}, ${name} ${dir}: the ${zoneName(s)} was retested and the candle closed ${dir === "bullish" ? "above" : "below"} it. Entry at the next candle's open; target ${+s.target.toPrecision(8)}${s.target === level3Target(s) ? " (Level 3's body)" : ""}.`);
    } else if (e.kind === "entered") {
      if (state.traded.includes(s.id) || s.historical) continue;
      // Weighed already: with auto trade off it waits to be placed by hand,
      // and is not weighed (and written to the log) again at every look.
      if (state.outcomes[s.id]) continue;
      // Only the strategy's own entry is a trade: in its candle, or just after
      // it (the bot's previous look was in that candle, a moment ago).
      // An entry whose candle closed before the bot looked again is missed: a
      // buy now would be another trade at another price. The previous look has
      // to be in the entry's own candle: an entry found in a candle the bot had
      // looked past already (the rules were changed in Settings, and the market
      // is read again) is an old one, never bought now.
      const step = intervalMs(settings.interval);
      const inTime = s.entryTime >= forming
        || (state.lastTick >= s.entryTime && state.lastTick < s.entryTime + step && now - state.lastTick <= LATE_ENTRY_MS);
      const release = inTime ? newsNear(news, settings.symbol, settings.news, now) : null;
      // Outside the trading hours (Pakistan time, lib/hours.ts): recorded, not traded.
      const closed = inTime && !release ? hoursHold(settings.symbol, settings.hours, now) : null;
      const qml = inTime && !release && !closed ? qmlAgainst(s, settings, candles) : "";
      const broken = inTime && !release && !closed && !qml ? level2Against(s, settings, candles) : "";
      if (release) await heldByNews(s, settings, state, release);
      else if (closed) await heldByHours(s, settings, state, closed);
      else if (qml) await heldByQml(s, settings, state, qml);
      else if (broken) await heldByQml(s, settings, state, broken);
      else if (inTime) await executeSbt(engine, s, settings, state, acc, price, now);
      else await missedEntry(s, settings, state, price);
    } else if (e.kind === "invalidated") {
      // Models 2 to 5 hand the structure to Model 1 when it can take it;
      // every other model is closed until the market makes a new one.
      // With the next model at once after a close, a trade's target hands the structure on as its stop does.
      const after = settings.sbt.next_after_close
        ? afterInvalidation(s).replace("if its stop is hit, it carries on", "when its trade closes (target, stop or the bot's own close), it carries on at once")
          .replace("; at its target, it is closed.", ".")
        : afterInvalidation(s);
      await once(e, "info", `${modelName(s)}, ${name} ${dir} setup invalidated: ${s.note}.${after ? ` ${after}` : ""}`);
    } else if (e.kind === "skipped" || e.kind === "expired") {
      await once(e, "info", `${modelName(s)}, ${name} ${dir} setup ${e.kind === "skipped" ? "not taken" : "expired"}: ${s.note}.`);
    } else if ((e.kind === "target" || e.kind === "stopped") && !s.historical) {
      const what = e.kind === "target" ? "the target was reached"
        : s.handedTo > 0 ? `the stop was reached; the structure carries on as SBT Model ${modelLabel(s.handedTo)}`
        : settings.sbt.stop_ends_structure && settings.sbt.model_order
          ? `the stop was reached: the ${s.direction === "bullish" ? "higher low" : "lower high"} broke, a market structure shift. `
            + "The structure is closed: no other model takes it, and the bot waits for the market to make a new one"
        : "the stop was reached";
      await once(e, "info", `${modelName(s)}, ${name} ${dir} setup: ${what}.`);
    }
  }
  return made;
}

// ---- the setup alerts of the Discord channel (lib/discord.ts) ----

// Is the price at the setup's testing point now ('c': the newest candle)? The
// candle forming reached the zone (Models 9 and 10: the previous PD array, or
// Model 10's mitigation) as a test the model would take; or the candle that
// tested it has closed and the entry is next.
export function atTestPoint(s: Setup, c: Candle, conditions = true): boolean {
  if (s.status === "triggered") return true;
  if (s.status !== "armed" || c.closed) return false;
  const bull = s.direction === "bullish";
  if (s.model === 9 || s.model === 10) {
    if (bull ? c.high > s.level3.price : c.low < s.level3.price) return false; // a new extreme: not a test
    const pd = s.gapTop > s.gapBottom && !s.pdMitigated && (s.pdTouched || (bull ? c.low <= s.gapTop : c.high >= s.gapBottom));
    return pd || (s.model === 10 && s.mitigation > 0 && (s.swept || (bull ? c.low < s.mitigation : c.high > s.mitigation)));
  }
  if (!s.intrabar) return false;
  // A test that ends the setup instead: a second one (Models 1 to 5), before
  // Level 3 (Model 3), before the inducement (Models 7 and 8).
  if (conditions && s.model <= 5 && s.testedOnce) return false;
  if (s.model === 3 && s.level3.index <= s.bos.index) return false;
  return !(s.model >= 71 && s.model <= 82 && !s.induced);
}

function testZone(s: Setup): SetupAlert["zone"] {
  const label = "Testing point";
  if (s.model !== 9 && s.model !== 10) return { bottom: s.zoneBottom, top: s.zoneTop, label };
  if (s.gapTop > s.gapBottom && !s.pdMitigated) return { bottom: s.gapBottom, top: s.gapTop, label };
  return s.mitigation > 0 ? { bottom: s.mitigation, top: s.mitigation, label: s.direction === "bullish" ? "Testing point (below)" : "Testing point (above)" } : null;
}

// Setups on one structure (one BOS), the one the price comes to first at the
// head: several models read the same 1-2-3, and it is said once.
function byStructure(setups: readonly Setup[]): Map<string, Setup[]> {
  const out = new Map<string, Setup[]>();
  const edge = (s: Setup) => { const z = testZone(s); return !z ? Infinity : s.direction === "bullish" ? -z.top : z.bottom; };
  for (const s of setups) {
    const key = `${s.direction}|${s.bos.time}`;
    out.set(key, [...(out.get(key) ?? []), s]);
  }
  for (const list of out.values()) list.sort((a, b) => edge(a) - edge(b));
  return out;
}

function noteSetups(engine: Engine, settings: Settings, state: MarketState, wants: { made: boolean; test: boolean }, made: readonly Setup[],
                    newest: Candle, now: number, news: NewsEvent[]): void {
  if (hoursHold(settings.symbol, settings.hours, now)) return; // the bot does not trade now
  const alert = (kind: "made" | "test", [s, ...rest]: Setup[], text: string) => {
    const sig = signalFor(engine, s);
    const others = rest.map((x) => ({ model: modelName(x), zone: testZone(x) }));
    noteAlert({ kind, time: now, symbol: settings.symbol, interval: settings.interval, buy: s.direction === "bullish", model: modelName(s), zone: testZone(s),
                others, entry: 0, now: newest.close, stop: sig.stop, target: sig.takeProfit, rewardRisk: sig.rewardRisk, note: text });
  };
  const setups = engine.setups();
  // One that ended, or entered, in the same look is no news as a new setup.
  if (wants.made) {
    const fresh = new Set(byStructure(made).keys());
    for (const [structure, list] of byStructure(setups.filter((s) => s.status === "armed" || s.status === "triggered"))) {
      const key = `made|${structure}`;
      if (!fresh.has(structure) || state.logged.includes(key)) continue;
      state.logged.push(key);
      alert("made", list, "Waiting for the price to come to the testing point. The target can still move until then.");
    }
  }
  // Around news the bot would not enter: said when that is over, if the price is still there.
  if (!wants.test || newsNear(news, settings.symbol, settings.news, now)) return;
  // Behind another model's trade on the structure a setup waits: no test of its own.
  const held = (s: Setup) => s.status === "armed" && setups.some((x) => x !== s && x.direction === s.direction && x.level1.time === s.level1.time
    && (x.status === "triggered" || x.status === "entered"));
  const keyOf = (s: Setup) => `tested|${s.id}${s.shiftedFrom > 0 ? `|${s.shiftedFrom}` : ""}`;
  for (const list of byStructure(setups.filter((s) => !state.logged.includes(keyOf(s)) && !held(s) && atTestPoint(s, newest, settings.sbt.conditions))).values()) {
    state.logged.push(...list.map(keyOf));
    alert("test", list, "When this candle closes and the test holds, the bot enters at the next candle's open.");
  }
}

// How the model ahead left the structure to 's' (it carries on from it): its
// trade stopped out, at its target or closed by the bot (Settings → Strategy,
// next model at once after a close), or the setup invalidated.
function handedHow(engine: Engine, s: Setup): string {
  const from = engine.setups().find((x) => x.model === s.shiftedFrom && x.direction === s.direction && x.level1.time === s.level1.time);
  const status = from ? statusName(from.status) : "";
  if (!s.shiftedOnStop) return "was invalidated";
  return status === "stopped" ? "was stopped out" : status === "target" ? "reached its target"
    : status === "entered" || status === "triggered" ? "had its trade closed by the bot" : "traded and its trade closed";
}

// Why a setup is not traded for a QML (lib/qml.ts): an opposite QML inside its
// zone, on the strategy's own candles before its entry. "" when none, or the
// rule is off.
export function qmlAgainst(s: Setup, settings: Settings, candles: readonly Candle[]): string {
  if (!settings.sbt.qml_filter || !candles.length) return "";
  const q = blockingQml(candles, settings.sbt.swing_strength, s);
  if (!q) return "";
  const clock = (ms: number) => `${new Date(ms).toISOString().slice(5, 16).replace("T", " ")} UTC`;
  return qmlText(q, s.direction === "bullish", (x) => String(+x.toPrecision(8)), clock);
}

// Why a setup is not traded because its structure is already broken: two
// candles closed beyond its Level 2 (the higher low of a buy, the lower high of
// a sell) before the entry. "" when the two-candle shift is off or the
// structure still stands. The engine's two-candle shift ends pending setups;
// this catches a model that armed fresh on a test taken AFTER the break.
export function level2Against(s: Setup, settings: Settings, candles: readonly Candle[]): string {
  if (!settings.sbt.two_candle_shift || !candles.length) return "";
  if (!level2BrokenBefore(candles, { direction: s.direction, level2: s.level2.price, bosTime: s.bos?.time ?? 0, entryTime: s.entryTime })) return "";
  return s.direction === "bullish"
    ? `two candles closed below Level 2 (${+s.level2.price.toPrecision(8)}, the higher low) before the entry: the bullish structure is broken`
    : `two candles closed above Level 2 (${+s.level2.price.toPrecision(8)}, the lower high) before the entry: the bearish structure is broken`;
}

// An entry with an opposite QML inside its zone: recorded, not traded.
async function heldByQml(s: Setup, settings: Settings, state: MarketState, why: string) {
  state.traded.push(s.id);
  const outcome = `Not traded: ${why}.`;
  await log("risk", `${modelName(s)} ${s.direction === "bullish" ? "BUY" : "SELL"} on ${displayName(settings.symbol)} ${settings.interval}: ${outcome}`);
  state.outcomes[s.id] = outcome;
}

// An entry the bot did not see in time: recorded, never traded late. (Its
// owner can have it taken afterwards, at its own price: takeMissed() below.)
const MISSED = "Missed: ";
async function missedEntry(s: Setup, settings: Settings, state: MarketState, price: number) {
  state.traded.push(s.id);
  const side = s.direction === "bullish" ? "BUY" : "SELL";
  const outcome = `${MISSED}its candle closed before the bot looked again, so it was not traded late.`;
  state.outcomes[s.id] = outcome;
  await log("risk", `${modelName(s)} ${side} on ${displayName(settings.symbol)} ${settings.interval}: missed. The entry `
    + `(${+s.entry.toPrecision(8)}) came in a candle that closed before the bot looked again. It is not traded late at `
    + `${+price.toPrecision(8)}: that would be another trade at another price. The bot runs while a page of the site is `
    + `open, or when a scheduler calls /trading/api/tick every minute.`);
}

// An entry that came around news concerning its market: recorded, not traded,
// and never bought later (lib/news.ts).
async function heldByNews(s: Setup, settings: Settings, state: MarketState, release: NewsEvent) {
  state.traded.push(s.id);
  const outcome = heldText(release, settings.symbol, settings.news);
  state.outcomes[s.id] = outcome;
  await log("risk", `${modelName(s)} ${s.direction === "bullish" ? "BUY" : "SELL"} on ${displayName(settings.symbol)} ${settings.interval}`
    + `${s.entry > 0 ? `: entry ${+s.entry.toPrecision(8)}` : ""}. ${outcome}`);
}

// An entry outside the trading hours (Pakistan time, lib/hours.ts): recorded,
// not traded, and never bought later; open positions are not touched.
async function heldByHours(s: Setup, settings: Settings, state: MarketState, outcome: string) {
  state.traded.push(s.id);
  state.outcomes[s.id] = outcome;
  await log("risk", `${modelName(s)} ${s.direction === "bullish" ? "BUY" : "SELL"} on ${displayName(settings.symbol)} ${settings.interval}`
    + `${s.entry > 0 ? `: entry ${+s.entry.toPrecision(8)}` : ""}. ${outcome}`);
}

// The setup the rules made is traded at once: no AI confirmation, no
// confidence or reward/risk minimum (TradingEngine::executeSbt).
async function executeSbt(engine: Engine, s: Setup, settings: Settings, state: MarketState,
                          acc: { account: PaperAccount; halted: boolean; lastCurve: number }, price: number, now: number) {
  state.traded.push(s.id);
  const signal = signalFor(engine, s);
  // The order is filled at the price now; the same entry on another account a
  // moment ago, at the price it got (lib/sameprices.ts).
  const buys = signal.action === Action.Buy;
  signal.entry = sameEntry(`${settings.source}:${settings.symbol}:${settings.interval}|${s.id}|${s.entryTime}|${s.entry}`, price,
    (x) => (buys ? signal.stop < x && x < signal.takeProfit : signal.takeProfit < x && x < signal.stop), now);
  signal.rewardRisk = rewardRisk(signal.action, signal.entry, signal.stop, signal.takeProfit);
  const symbol = settings.symbol;
  const inverse = inverseOf(symbol);
  const usdRate = state.usdRate ?? 1;
  if (!(usdRate > 0)) {
    const outcome = `Not traded: ${rateMissing(symbol)}.`;
    await log("risk", `${modelName(s)} on ${displayName(symbol)} ${settings.interval}: ${outcome}`);
    state.outcomes[s.id] = outcome;
    return;
  }
  const first = otherFrameTrade(acc.account, symbol, settings.interval);
  let opposite = first ? null : positionOnFrame(acc.account, symbol, settings.interval);
  if (opposite && opposite.isLong === (signal.action === Action.Buy)) opposite = null;
  const view = accountView(acc.account, settings, now, acc.halted);
  if (opposite) {
    view.positionOnSymbol = false;
    view.openPositions = Math.max(0, view.openPositions - 1);
  }
  let decision = weigh(signal, view, settings, now);
  if (decision.allowed && opposite && settings.autoTrade) {
    const closed = acc.account.close(opposite.id, signal.entry, now, "signal_flip");
    if (closed) await recordClosed([closed]);
    decision = weigh(signal, accountView(acc.account, settings, now, acc.halted), settings, now);
  }
  await log("signal", `${modelName(s)} ${signal.action === Action.Buy ? "BUY" : "SELL"} on ${displayName(symbol)} ${settings.interval}: entry ${+signal.entry.toPrecision(8)}, stop ${+signal.stop.toPrecision(8)}, target ${+signal.takeProfit.toPrecision(8)}, reward/risk ${signal.rewardRisk.toFixed(2)}.`);
  let outcome: string;
  if (first) {
    outcome = `Not traded: ${takenFirst(first)}`;
    await log("risk", `${modelName(s)} on ${displayName(symbol)} ${settings.interval}: ${outcome}`);
  } else if (!decision.allowed) {
    outcome = `Not traded. ${decision.reason}`;
    await log("risk", outcome);
  } else if (settings.autoTrade) {
    const placed = { ...signal, reasoning: `[SBT Model ${modelLabel(s.model)}] ${signal.reasoning}` };
    const error = await placeOrder(engine, s, placed, decision, settings, state, acc, now);
    outcome = error ? `Not placed: ${error}` : "Placed on the paper account.";
    if (!error) {
      state.placed.push(s.id);
      decision = weigh(signal, accountView(acc.account, settings, now, acc.halted), settings, now);
    }
  } else {
    outcome = "Passes the risk rules. Auto trade is off, so nothing was placed.";
    state.traded = state.traded.filter((x) => x !== s.id); // it can still be placed by hand, once
  }
  state.lastDecision = { id: s.id, signal, decision };
  state.outcomes[s.id] = outcome;
}

export async function placeOrder(engine: Engine, s: Setup, signal: Signal, decision: RiskDecision, settings: Settings,
                                 state: MarketState, acc: { account: PaperAccount; halted: boolean; lastCurve: number }, now: number): Promise<string> {
  const symbol = settings.symbol;
  const result = acc.account.open(symbol, signal.action === Action.Buy, decision.quantity, signal.entry, signal.stop, signal.takeProfit,
                                  now, signal.confidence, signal.lead, signal.reasoning, inverseOf(symbol));
  if (!result.ok) {
    await log("error", `Order refused: ${result.error}`);
    return result.error;
  }
  const p = result.position;
  // The trade's story: the timeframe, and what the strategy saw.
  const story = setupJson(engine, s, state);
  const check = engine.validation();
  if (check.time === s.bos.time && check.direction === s.direction) {
    story.pattern = check.pattern;
    story.previousLevel2 = check.previousLevel2;
  }
  story.signalTime = now;
  // Priced in another currency: the dollar rate the position was sized with (its quantity / rate: the real units).
  const usdRate = dollarPair(symbol) && (state.usdRate ?? 0) > 0 ? state.usdRate! : 1;
  if (usdRate !== 1) {
    story.usdRate = usdRate;
    story.quoteCurrency = quoteCurrency(symbol);
  }
  acc.account.describe(p.id, settings.interval, JSON.stringify(story));
  // The size in lots (the real units, also on a market priced in another
  // currency), and what its stop loses: the risk per trade.
  const lots = p.quantity / usdRate / lotUnits(symbol);
  // The alert: the MT5 bridge places the same trade (lib/alerts.ts).
  await pushAlert({
    time: now, type: "open", ref: p.id, symbol, side: p.isLong ? "buy" : "sell", lots, units: p.quantity / usdRate,
    entry: p.entry, sl: p.stop, tp: p.takeProfit, riskUsd: decision.riskAmount, ...riskOf(settings, acc.account),
    trailR: settings.risk.trail_r, bePct: settings.risk.breakeven_pct, model: modelName(s), interval: settings.interval,
  }).catch(() => {});
  await noteExecuted(p, modelName(s), settings, now);
  await log("trade", `Opened ${p.isLong ? "long" : "short"} ${displayName(p.symbol)}: ${lotText(symbol, lots)}, `
    + `${decision.riskAmount.toFixed(2)} at risk at the stop (${riskWords(settings.risk)}`
    + `${decision.reducedByBalance ? ", the size limited by the account's free margin" : ""}), at ${+p.entry.toPrecision(8)}, stop ${+p.stop.toPrecision(8)}, target ${+p.takeProfit.toPrecision(8)} (paper).`);
  await afterAccountChange(acc, settings, true, now);
  return "";
}

// A trade was placed: said in the Discord channel, when it follows this account.
async function noteExecuted(p: Position, model: string, settings: Settings, now: number): Promise<void> {
  if (!(await discordWants(settings.interval).catch(() => null))?.executed) return;
  noteAlert({ kind: "executed", time: now, symbol: p.symbol, interval: settings.interval, buy: p.isLong, model, zone: null, others: [], entry: p.entry, now: p.entry,
              stop: p.stop, target: p.takeProfit, rewardRisk: rewardRisk(p.isLong ? Action.Buy : Action.Sell, p.entry, p.stop, p.takeProfit), note: "" });
}

// ---- the QML model (lib/qmlmodel.ts): an account's own strategy -------------------

const p8 = (x: number) => +x.toPrecision(8);
const qmlName = (q: QmlSetup) => `QML model ${q.bullish ? "BUY" : "SELL"}`;
const zoneLabel = { breaker: "breaker block", qml: "QML", double: "double top/bottom" } as const;

// The QML model on one market: its setups on the candles, those made on live
// prices only (a shift that closed before the bot was live is history), each
// entry traded once, at the candle after the correction candle. Returns what
// the panel says.
async function handleQml(candles: Candle[], settings: Settings, state: MarketState, acc: { account: PaperAccount; halted: boolean; lastCurve: number },
                         price: number, now: number, forming: number, news: NewsEvent[],
                         discord: { made: boolean; test: boolean } | null = null): Promise<{ note: string; draw: QmlDraw | null }> {
  const step = intervalMs(settings.interval);
  const setups = findQmlSetups(candles, { k: settings.sbt.swing_strength, depthAtr: settings.sbt.min_correction_atr, bufferAtr: settings.sbt.stop_buffer_atr, maxWait: settings.sbt.max_wait_candles, step });
  const name = `${displayName(settings.symbol)} ${settings.interval}`;
  const logged = new Set(state.logged);
  const once = async (key: string, kind: string, text: string) => {
    if (logged.has(key)) return;
    logged.add(key);
    state.logged.push(key);
    await log(kind, text);
  };
  let note = "QML model: no momentum structure shift in play; waiting for one.";
  let draw: QmlDraw | null = null; // the newest setup still in play, for the chart
  for (const q of setups) {
    if (q.shiftTime + step <= state.liveSince) continue; // history: never acted on or listed
    if (q.status === "waiting" || q.status === "entered") draw = qmlDraw(q);
    if (discord && q.status === "waiting") noteQml(q, settings, state, discord, candles[candles.length - 1], now, news);
    const dir = q.bullish ? "bullish" : "bearish";
    const zones = q.zones.map((z) => `${zoneLabel[z.kind]} ${p8(z.bottom)} – ${p8(z.top)}`).join(", ");
    await once(`${q.id}|shift`, "signal", `QML model, ${name} ${dir}: ${q.bullish ? "a down-trend" : "an up-trend"} confirmed by a break of structure, then the MSS: a close `
      + `${q.bullish ? "above the last lower high" : "below the last higher low"} ${p8(q.shiftLevel)} after the ${q.bullish ? "lowest low" : "highest high"} ${p8(q.head)} (QML ${p8(q.qml)}). `
      + `${zones}. Waiting for the pullback into the breaker inside the 50 – 61.8 % retracement, then a ${q.bullish ? "bullish close above" : "bearish close below"} it.`);
    if (q.status === "waiting") {
      note = `QML model ${dir}: MSS at ${p8(q.shiftLevel)} after the ${q.bullish ? "lowest low" : "highest high"} ${p8(q.head)}; `
        + (q.touched && q.aligned ? `the pullback reached the breaker / Fib zone ${p8(q.aligned.bottom)} – ${p8(q.aligned.top)}: waiting for a ${q.bullish ? "bullish close above" : "bearish close below"} it.`
          : q.aligned ? `the breaker is inside the Fib zone at ${p8(q.aligned.bottom)} – ${p8(q.aligned.top)}: waiting for the pullback to reach it.`
          : q.golden ? `the breaker is not inside the 50 – 61.8 % retracement (${p8(q.golden.bottom)} – ${p8(q.golden.top)}) yet.` : "waiting for the pullback.");
    } else if (q.status === "invalidated" || q.status === "expired") {
      await once(`${q.id}|end`, "info", `QML model, ${name} ${dir}: ended, ${q.note}.`);
    } else if (q.status === "entered") {
      if (state.traded.includes(q.id) || state.outcomes[q.id]) { note = `QML model ${dir}: ${state.outcomes[q.id] ?? "handled"}`; continue; }
      await once(`${q.id}|trigger`, "signal", `QML model, ${name} ${dir}: the pullback reached the breaker inside the Fib zone ${p8(q.aligned!.bottom)} – ${p8(q.aligned!.top)} `
        + `and a ${q.bullish ? "bullish candle closed above" : "bearish candle closed below"} it. Entry at the next candle's open; stop ${p8(q.stop)} (${q.bullish ? "below the lowest low" : "above the highest high"} ${p8(q.head)}), target ${p8(q.target)} (the impulse ${q.bullish ? "high" : "low"}).`);
      const inTime = q.entryTime >= forming || (state.lastTick >= q.entryTime && state.lastTick < q.entryTime + step && now - state.lastTick <= LATE_ENTRY_MS);
      const release = inTime ? newsNear(news, settings.symbol, settings.news, now) : null;
      const closed = inTime && !release ? hoursHold(settings.symbol, settings.hours, now) : null;
      if (release || closed) {
        state.traded.push(q.id);
        state.outcomes[q.id] = release ? heldText(release, settings.symbol, settings.news) : closed!;
        await log("risk", `${qmlName(q)} on ${name}: ${state.outcomes[q.id]}`);
      } else if (inTime) {
        await executeQml(q, settings, state, acc, sameEntry(`${settings.source}:${settings.symbol}:${settings.interval}|${q.id}|${q.entryTime}`, price,
          (x) => (q.bullish ? q.stop < x && x < q.target : q.target < x && x < q.stop), now), now);
      } else {
        state.traded.push(q.id);
        state.outcomes[q.id] = "Missed: the entry came in a candle that closed before the bot looked again; not traded late.";
        await log("risk", `${qmlName(q)} on ${name}: ${state.outcomes[q.id]}`);
      }
      note = `QML model ${dir}: ${state.outcomes[q.id] ?? ""}`;
    }
  }
  return { note, draw };
}

// The Discord alerts of a QML setup: made with the MSS; at its testing point
// when the pullback is in the breaker inside the Fib zone.
function noteQml(q: QmlSetup, settings: Settings, state: MarketState, wants: { made: boolean; test: boolean }, newest: Candle, now: number, news: NewsEvent[]): void {
  if (hoursHold(settings.symbol, settings.hours, now)) return;
  const alert = (kind: "made" | "test", note: string) => {
    const entry = q.aligned ? (q.bullish ? q.aligned.top : q.aligned.bottom) : 0;
    noteAlert({ kind, time: now, symbol: settings.symbol, interval: settings.interval, buy: q.bullish, model: "QML model",
                zone: q.aligned ? { bottom: q.aligned.bottom, top: q.aligned.top, label: "Testing point" } : null, others: [], entry: 0, now: newest.close, stop: q.head, target: q.extreme,
                rewardRisk: entry > 0 ? rewardRisk(q.bullish ? Action.Buy : Action.Sell, entry, q.head, q.extreme) : 0, note });
  };
  if (wants.made && !state.logged.includes(`${q.id}|shift`)) alert("made", "Waiting for the price to come to the testing point. The target can still move until then.");
  const key = `tested|${q.id}`;
  const there = q.touched || (!newest.closed && !!q.aligned && (q.bullish ? newest.low <= q.aligned.top : newest.high >= q.aligned.bottom));
  if (!wants.test || !there || state.logged.includes(key) || newsNear(news, settings.symbol, settings.news, now)) return;
  state.logged.push(key);
  alert("test", `When a candle closes back ${q.bullish ? "above" : "below"} the zone, the bot enters at the next candle's open.`);
}

async function executeQml(q: QmlSetup, settings: Settings, state: MarketState, acc: { account: PaperAccount; halted: boolean; lastCurve: number },
                          price: number, now: number): Promise<void> {
  state.traded.push(q.id);
  const symbol = settings.symbol;
  const name = `${displayName(symbol)} ${settings.interval}`;
  const action = q.bullish ? Action.Buy : Action.Sell;
  const signal = makeSignal({ action, leaning: action });
  signal.entry = price; // the next candle's open: the price now
  signal.stop = q.stop;
  signal.takeProfit = q.target;
  signal.rewardRisk = rewardRisk(action, price, q.stop, q.target);
  signal.confidence = 100;
  signal.voters = 1;
  signal.agreeing = 1;
  signal.lead = "qml";
  signal.reasoning = `[QML] QML model, ${q.bullish ? "bullish" : "bearish"}: ${q.bullish ? "a down-trend" : "an up-trend"} confirmed by a break of structure, the MSS `
    + `(a close ${q.bullish ? "above the last lower high" : "below the last higher low"} ${p8(q.shiftLevel)}) after the ${q.bullish ? "lowest low" : "highest high"} ${p8(q.head)}, `
    + `the pullback into the ${alignedName(q.aligned!.kinds)} inside the 50 – 61.8 % retracement and a ${q.bullish ? "bullish close above" : "bearish close below"} it. `
    + `Stop ${q.bullish ? "below the lowest low" : "above the highest high"}, target the impulse ${q.bullish ? "high" : "low"}.`;
  await log("signal", `${qmlName(q)} on ${name}: entry ${p8(price)}, stop ${p8(q.stop)}, target ${p8(q.target)}, reward/risk ${signal.rewardRisk.toFixed(2)}.`);
  let outcome: string;
  const usdRate = state.usdRate ?? 1;
  const first = otherFrameTrade(acc.account, symbol, settings.interval);
  if (first) outcome = `Not traded: ${takenFirst(first)}`;
  else if (q.bullish ? !(q.stop < price && q.target > price) : !(q.stop > price && q.target < price)) outcome = "Not traded: the price is already beyond the stop or the target.";
  else if (!(usdRate > 0)) outcome = `Not traded: ${rateMissing(symbol)}.`;
  else {
    const decision = weigh(signal, accountView(acc.account, settings, now, acc.halted), settings, now);
    if (!decision.allowed) outcome = `Not traded. ${decision.reason}`;
    else if (!settings.autoTrade) outcome = "Passes the risk rules. Auto trade is off, so nothing was placed.";
    else {
      const error = await openQml(q, signal, decision, settings, state, acc, now);
      outcome = error ? `Not placed: ${error}` : "Placed on the paper account.";
    }
  }
  if (outcome !== "Placed on the paper account.") await log("risk", `${qmlName(q)} on ${name}: ${outcome}`);
  state.outcomes[q.id] = outcome;
}

async function openQml(q: QmlSetup, signal: Signal, decision: RiskDecision, settings: Settings, state: MarketState,
                       acc: { account: PaperAccount; halted: boolean; lastCurve: number }, now: number): Promise<string> {
  const symbol = settings.symbol;
  const result = acc.account.open(symbol, q.bullish, decision.quantity, signal.entry, signal.stop, signal.takeProfit,
                                  now, signal.confidence, signal.lead, signal.reasoning, inverseOf(symbol));
  if (!result.ok) {
    await log("error", `Order refused: ${result.error}`);
    return result.error;
  }
  const p = result.position;
  const usdRate = dollarPair(symbol) && (state.usdRate ?? 0) > 0 ? state.usdRate! : 1;
  // The trade's story: the QML model's structure (no SBT levels: the chart draws the trade, not a setup).
  const story: Record<string, unknown> = {
    strategy: "QML model", modelName: "QML model", direction: q.bullish ? "bullish" : "bearish", head: q.head, headTime: q.headTime,
    shiftLevel: q.shiftLevel, shiftLevelTime: q.shiftLevelTime, shiftTime: q.shiftTime, qml: q.qml, zones: q.zones, golden: q.golden, aligned: q.aligned,
    target: q.target, signalTime: now,
  };
  if (usdRate !== 1) {
    story.usdRate = usdRate;
    story.quoteCurrency = quoteCurrency(symbol);
  }
  acc.account.describe(p.id, settings.interval, JSON.stringify(story));
  const lots = p.quantity / usdRate / lotUnits(symbol);
  await pushAlert({
    time: now, type: "open", ref: p.id, symbol, side: p.isLong ? "buy" : "sell", lots, units: p.quantity / usdRate,
    entry: p.entry, sl: p.stop, tp: p.takeProfit, riskUsd: decision.riskAmount, ...riskOf(settings, acc.account),
    trailR: settings.risk.trail_r, bePct: settings.risk.breakeven_pct, model: "QML model", interval: settings.interval,
  }).catch(() => {});
  await noteExecuted(p, "QML model", settings, now);
  await log("trade", `Opened ${p.isLong ? "long" : "short"} ${displayName(p.symbol)}: ${lotText(symbol, lots)}, `
    + `${decision.riskAmount.toFixed(2)} at risk at the stop (${riskWords(settings.risk)}`
    + `${decision.reducedByBalance ? ", the size limited by the account's free margin" : ""}), at ${p8(p.entry)}, stop ${p8(p.stop)}, target ${p8(p.takeProfit)} (paper, QML model).`);
  await afterAccountChange(acc, settings, true, now);
  return "";
}

// ---- the view the browser gets ---------------------------------------------------

function buildView(engine: Engine, settings: Settings, state: MarketState, account: PaperAccount, halted: boolean,
                   price: number, candles: number, now: number, key: string): BotView {
  const s = currentSetup(engine, price);
  const symbol = settings.symbol;
  const base: SignalView = {
    state: "ready", symbol, symbolName: displayName(symbol), interval: settings.interval, strategy: "", action: "hold", leaning: "hold",
    entry: 0, stop: 0, takeProfit: 0, rewardRisk: 0, confidence: 0, reasoning: "",
    note: "No SBT setup in play: watching for a new 1-2-3 with a break of structure.", time: now, allowed: false, quantity: 0, riskReason: "",
    checks: [], traded: false, placeable: false, outcome: "",
  };
  let signal = base;
  if (s) {
    const sig = signalFor(engine, s);
    const last = state.lastDecision && state.lastDecision.id === s.id ? state.lastDecision : null;
    const decision = last ? last.decision
      : weigh(sig, accountView(account, settings, now, halted), settings, now);
    const shown = last ? { ...sig, entry: last.signal.entry, stop: last.signal.stop, takeProfit: last.signal.takeProfit, rewardRisk: last.signal.rewardRisk } : sig;
    const placed = state.placed.includes(s.id);
    signal = {
      ...base, strategy: modelName(s), action: shown.action, leaning: shown.leaning, entry: shown.entry, stop: shown.stop,
      takeProfit: shown.takeProfit, rewardRisk: shown.rewardRisk, confidence: shown.confidence, reasoning: shown.reasoning, note: shown.note,
      allowed: decision.allowed, quantity: decision.quantity, riskReason: decision.reason, checks: checksOf(decision), traded: placed,
      placeable: s.status === "entered" && !placed && !state.traded.includes(s.id) && !!last && decision.allowed,
      outcome: state.outcomes[s.id] ?? "",
    };
  }
  const check = engine.validation();
  const all = engine.setups();
  const setups: SetupView[] = [];
  const shift = engine.waveShift();
  for (let i = all.length - 1; i >= 0 && setups.length < 10; i--) if (!all[i].historical) setups.push(setupView(all[i], state, shift));
  return {
    key, time: now, candles, price,
    sbt: s ? setupView(s, state, shift) : null,
    setups,
    validation: check.time > 0 ? {
      enabled: engine.settings().validation, time: check.time, direction: check.direction, passed: check.passed, pattern: check.pattern,
      trend: check.trend ? (check.direction === "bullish" ? 1 : -1) : 0, momentumShift: check.momentumShift, note: check.reason,
    } : null,
    pdArrays: engine.pdArrays().filter((a) => !a.broken && !(a.kind === "fvg" && a.filled))
      .map((a) => ({ kind: pdName(a.kind, a.bullish), bullish: a.bullish, top: a.top, bottom: a.bottom, time: a.time })),
    signal,
    error: "",
  };
}

export async function viewOf(settings: Settings): Promise<BotView | null> {
  return getJson<BotView | null>(`view:${marketKey(settings)}`, null);
}

export async function marketState(settings: Settings): Promise<MarketState | null> {
  return getJson<MarketState | null>(`bot:${marketKey(settings)}`, null);
}

export async function saveMarketState(settings: Settings, state: MarketState): Promise<void> {
  await setJson(`bot:${marketKey(settings)}`, state);
}

// ---- the watchlist's prices, every half minute -------------------------------------

export async function tickers(settings: Settings): Promise<Record<string, Ticker & { error: string; time: number }>> {
  const key = `tickers:${settings.source}`;
  const cached = await getJson<Record<string, Ticker & { error: string; time: number }>>(key, {});
  const list = settings.watchlist[settings.source] ?? [];
  const stale = list.filter((sym) => !cached[sym] || Date.now() - cached[sym].time > TICKERS_EVERY_MS);
  if (!stale.length) return cached;
  const src = sourceFor(settings.source);
  await Promise.all(stale.map(async (sym) => {
    try {
      cached[sym] = { ...(await src.ticker(sym)), error: "", time: Date.now() };
    } catch (e) {
      cached[sym] = { symbol: sym, price: cached[sym]?.price ?? 0, high: 0, low: 0, changePct: 0, error: (e as Error).message.slice(0, 120), time: Date.now() };
    }
  }));
  await setJson(key, cached);
  return cached;
}

export async function reviewOf(setupId: string): Promise<ReviewView | null> {
  return loadReview<ReviewView>(setupId);
}

// ---- what the user does by hand ---------------------------------------------------

// What a server instance keeps of a market between runs: the strategy, read up
// to the newest closed candle. The same candles from the same start, read by
// the same rules, give the same result: so a run reads only the candles that
// closed since the last one, and the forming candle on a copy. A new instance,
// other rules, another start of the history or a gap: the whole history again.
interface Read {
  key: string; // the rules and the time the bot went live
  engine: Engine;
  first: number; // the first candle read
  count: number; // closed candles read
  print: number; // of those candles (printOf)
  events: { time: number; event: SbtEvent }[]; // of the newest closed candles
}
const reads = new Map<string, Read>();
const KEEP_READS = 80;
// A run looks again at the events of this many closed candles. Every event is
// handled when it happens (a run that comes more than a candle and a half
// later reads what it missed as history), so older ones are never needed.
const RECENT_CANDLES = 20;

// As a new server instance: nothing kept (of one market, or of all).
export function forgetReads(market?: string): void {
  if (market) reads.delete(readKey(market));
  else reads.clear();
}

// Each account reads its markets by its own rules: its reads are its own.
const readKey = (market: string) => `${currentUser()}|${market}`;

// A running number over the candles read, in order: another candle anywhere
// gives another number.
function printOf(print: number, c: Candle): number {
  return (print * 31 + (c.openTime % 1_000_003) + c.open + c.high * 3 + c.low * 7 + c.close * 13) % 1e12;
}

// The engine's state is plain data: a copy that shares nothing with it.
function copyEngine(engine: Engine): Engine {
  return Object.assign(Object.create(Engine.prototype) as Engine, structuredClone({ ...engine }));
}

// The strategy over a market's candles: the history (candles that closed
// before the bot watched this market, or during a gap) first, then live.
// 'events' collects what happened on the newest candles, when given.
// The next model at once after a close (Settings → Strategy, next_after_close):
// the trades of this market and timeframe the account closed, as the engine's
// setups and the candles they closed in. The engine releases the structure of
// one it still counts as trading (closed early: the trailing stop, by hand);
// one it ended itself (its own target or stop) changes nothing. 'stopped': it
// closed at its stop, trailing stop or break-even stop (a stop ends the
// structure: stop_ends_structure).
export function closedTrades(account: PaperAccount, settings: Settings, since: number): { id: string; time: number; stopped: boolean }[] {
  if (!settings.sbt.next_after_close) return [];
  const step = intervalMs(settings.interval);
  const out: { id: string; time: number; stopped: boolean }[] = [];
  for (const t of account.trades()) {
    if (t.symbol !== settings.symbol || t.interval !== settings.interval) continue;
    // One whose result the admin changed (lib/edittrade.ts): as it really closed.
    const { closedAt, reason } = editedOf(t.setup)?.was ?? t;
    if (closedAt < since) continue;
    let id = "";
    try {
      id = String((JSON.parse(t.setup || "null") as { setupId?: unknown } | null)?.setupId ?? "");
    } catch { /* a trade without a story */ }
    if (id) out.push({ id, time: Math.floor(closedAt / step) * step, stopped: reason === "stop_loss" || reason === "trailing_stop" || reason === "break_even" });
  }
  return out;
}

function replay(settings: Settings, candles: Candle[], state: MarketState, events?: SbtEvent[],
                releases: { id: string; time: number; stopped?: boolean }[] = []): Engine {
  const step = intervalMs(settings.interval);
  const market = marketKey(settings);
  const rules = sbtRules(settings);
  const key = `${state.liveSince}|${JSON.stringify(rules)}`;
  const closed = candles.filter((c) => c.closed);
  let read = reads.get(readKey(market)) ?? null;
  if (read && (read.key !== key || read.count > closed.length || read.first !== (closed[0]?.openTime ?? 0))) read = null;
  if (read) {
    let print = 0;
    for (let i = 0; i < read.count; i++) print = printOf(print, closed[i]);
    if (print !== read.print) read = null; // not the candles it read
  }
  if (!read) {
    const engine = new Engine(rules);
    engine.setIdPrefix(`${market}:`);
    read = { key, engine, first: closed[0]?.openTime ?? 0, count: 0, print: 0, events: [] };
  }
  for (const r of releases) read.engine.release(r.id, r.time, r.stopped === true); // given once; the engine ignores repeats
  for (let i = read.count; i < closed.length; i++) {
    const c = closed[i];
    read.engine.setLive(c.openTime + step > state.liveSince); // closed after the bot went live
    for (const event of read.engine.close(c)) read.events.push({ time: c.openTime, event });
    read.print = printOf(read.print, c);
  }
  read.count = closed.length;
  const since = closed.length > RECENT_CANDLES ? closed[closed.length - RECENT_CANDLES].openTime : 0;
  read.events = read.events.filter((e) => e.time >= since);
  reads.delete(readKey(market));
  reads.set(readKey(market), read);
  if (reads.size > KEEP_READS) reads.delete(reads.keys().next().value as string);
  // The forming candle is read on a copy: what it does there is not final.
  const engine = copyEngine(read.engine);
  engine.setLive(true);
  if (events) events.push(...read.events.map((e) => e.event));
  const last = candles[candles.length - 1];
  if (last && !last.closed) {
    const e = engine.forming(last);
    if (events) events.push(...e);
  }
  return engine;
}

// Place the current entry on the paper account by hand, once
// (TradingEngine::placeSuggestedTrade).
// 'symbol': the market on the chart of the browser that asked; 'strategy': its timeframe.
// 'wanted': the setup that was looked at; when another has taken its place meanwhile, nothing is placed.
export async function placeByHand(symbol?: string, strategy?: string, wanted = ""): Promise<string> {
  const result = await withLock("tick", 55_000, async () => {
    const settings = onChart(forDevice(await loadSettings(), strategy), symbol);
    const state = await marketState(settings);
    const last = state?.lastDecision;
    if (!state || !last || last.signal.action === Action.Hold) return "There is no trade signal for this market.";
    if (wanted && last.id !== wanted) return "That entry is no longer there.";
    if (state.placed.includes(last.id) || state.traded.includes(last.id)) return "This setup was placed already.";
    const candles = await history(sourceFor(settings.source), settings.symbol, settings.interval);
    if (!candles.length) return "No prices.";
    const engine = replay(settings, candles, state);
    const setup = engine.setups().find((x) => x.id === last.id);
    if (!setup || setup.status !== "entered") return "The setup is not entered any more.";
    const now = Date.now();
    if (now - setup.entryTime > 2 * intervalMs(settings.interval)) return "The signal is out of date.";
    const release = settings.news.enabled ? newsNear((await loadCalendar(now)).events, settings.symbol, settings.news, now) : null;
    if (release) return heldText(release, settings.symbol, settings.news);
    const closed = hoursHold(settings.symbol, settings.hours, now);
    if (closed) return closed;
    const qml = qmlAgainst(setup, settings, candles);
    if (qml) return `Not placed: ${qml}.`;
    const signal = { ...last.signal, entry: candles[candles.length - 1].close };
    signal.rewardRisk = rewardRisk(signal.action, signal.entry, signal.stop, signal.takeProfit);
    state.usdRate = await usdRateOf(settings, settings.symbol);
    if (!(state.usdRate > 0)) return `Not placed: ${rateMissing(settings.symbol)}.`;
    const acc = await loadAccount(settings);
    const first = otherFrameTrade(acc.account, settings.symbol, settings.interval);
    if (first) return `Not placed: ${takenFirst(first)}`;
    const decision = weigh(signal, accountView(acc.account, settings, now, acc.halted), settings, now);
    if (!decision.allowed) return decision.reason;
    signal.reasoning = `[SBT Model ${modelLabel(setup.model)}] ${signal.reasoning}`;
    const error = await placeOrder(engine, setup, signal, decision, settings, state, acc, now);
    if (!error) {
      state.traded.push(last.id);
      state.placed.push(last.id);
      state.outcomes[last.id] = "Placed on the paper account by hand.";
      state.lastDecision = { id: last.id, signal, decision };
      await saveMarketState(settings, state);
    }
    return error;
  });
  return result ?? "The bot is busy; try again in a moment.";
}

// ---- a missed entry, taken afterwards ------------------------------------------------
// An entry whose candle closed before the bot looked again is recorded as
// missed and never bought late (missedEntry()). The account's owner can have
// it taken afterwards (scripts/take-missed.ts, on the server): not a trade at
// the price now, but the trade the bot would have made had it looked in time.
//  - Only a setup on record as missed, once, and of today (UTC): the day's
//    loss limit is counted from the account's equity at the start of the day.
//  - At the setup's own entry (the open of its entry candle), with its stop
//    and target, sized by the risk rules on the account as it stands.
//  - What holds an entry back live holds it back here, as at its entry: news
//    around its market, the trading hours, a QML against it, its Level 2
//    broken. And the account was free: no other trade of it on this market
//    (on any timeframe: one trade per chart) open at the entry or made since,
//    and room for a position.
//  - Followed from its entry on the one-minute prices since, as every open
//    position is (runTick()): closed where the price reached its stop or its
//    target first (within a minute the stop first; the trailing stop moves
//    as it does live), at the minute it did. Reached neither: it is open, and
//    the bot follows it from the newest minute on.
//  - Told apart: its story, its reasoning, the log and the setup's outcome say
//    it was taken afterwards. Its alert carries the time of the entry, so the
//    MT5 bridge and the cTrader copier, which never place an old alert, do not.

export interface MissedEntry {
  id: string;
  symbol: string;
  interval: string;
  model: string; // "SBT Model 4"
  side: "BUY" | "SELL";
  status: string; // the setup now: entered, target or stopped
  entry: number;
  entryTime: number;
  stop: number;
  target: number;
}

export interface TakenAfterwards extends MissedEntry {
  committed: boolean; // false: a dry run, nothing was written
  positionId: number;
  quantity: number;
  lots: string;
  riskAmount: number;
  result: string; // "open", or why it closed: take_profit, stop_loss, trailing_stop, break_even
  exit: number; // 0: open
  closedAt: number; // 0: open
  pnl: number; // closed: what it made; open: what it stands at, at the last price
  last: number; // the last price it was followed to
  followedTo: number; // the start of the newest minute read
  stopNow: number; // where its stop stands (the trailing stop may have moved it)
  log: string[]; // what the activity log says of it (a dry run: would say)
}

const utcText = (ms: number) => `${new Date(ms).toISOString().slice(5, 16).replace("T", " ")} UTC`;

// The entries on record as missed on one market of the signed-in account, the
// oldest first (from its chart: the newest ten setups).
export async function missedEntries(symbol: string, strategy?: string): Promise<MissedEntry[]> {
  const settings = onMarket(forDevice(await loadSettings(), strategy), symbol);
  const view = await viewOf(settings);
  return (view?.setups ?? [])
    .filter((v) => !v.traded && v.outcome.startsWith(MISSED) && v.entry > 0 && v.entryTime > 0)
    .map((v): MissedEntry => ({
      id: v.id, symbol, interval: settings.interval, model: v.modelName, side: v.direction === "bullish" ? "BUY" : "SELL",
      status: v.status, entry: v.entry, entryTime: v.entryTime, stop: v.stop, target: v.target,
    }))
    .sort((a, b) => a.entryTime - b.entryTime);
}

// A position followed over the minutes given, as runTick() follows one: each
// minute against the stop as it stood, then its high or low may move the stop
// (break-even, the trailing stop: lib/trail.ts). 'when' is the end of the
// minute (of the one forming: now). Stops at the minute that closes it.
// 'tag' says in the log why it is followed afterwards ("taken afterwards").
export interface MinuteSeen { when: number; open: number; last: number; high: number; low: number }

export function followMinutes(account: PaperAccount, p: { id: number; isLong: boolean; entry: number; stop: number; takeProfit: number; symbol: string; reasoning: string },
                       minutes: readonly MinuteSeen[], settings: Settings, tag: string): { closed: Trade | null; stop: number; trail: Trail | null; moves: string[] } {
  const trailR = settings.risk.trail_r;
  const bePct = settings.risk.breakeven_pct;
  const costPct = 2 * settings.paper.fee_pct + settings.paper.slippage_pct;
  const buy = p.isLong;
  const name = `${buy ? "BUY" : "SELL"}${modelOfReasoning(p.reasoning) ? ` ${modelOfReasoning(p.reasoning)}` : ""} on ${displayName(p.symbol)} (${tag})`;
  const p8 = (x: number) => +x.toPrecision(8);
  const trail = startTrail(p);
  const moves: string[] = [];
  let stop = p.stop;
  let closed: Trade | null = null;
  for (const minute of minutes) {
    const when = minute.when;
    // The minute against the stop as it stood, then its high or low may move the stop.
    const done = account.onPriceFor(p.id, stopCheckPrice(buy, stop, minute), minute.high, minute.low, when);
    if (done.length) {
      closed = done[0];
      const moved = trail && trail.locked >= 0 && closed.reason === "stop_loss";
      if (moved && relabel(account, closed.id, trail.locked > 0 ? "trailing_stop" : "break_even"))
        closed.reason = trail.locked > 0 ? "trailing_stop" : "break_even";
      break;
    }
    if (!trail || !(trailR > 0 || bePct > 0)) continue;
    const was = trail.locked;
    const step = nextStop(p, stop, trail, minute.high, minute.low, { trailR, bePct }, costPct);
    if (step.stop === stop) continue;
    const note = step.event === "locked" ? `Trailing stop: +${trail.locked}R locked`
      : step.event === "break-even" ? `Break-even: ${bePct}% of the way to the target, the stop moved to the entry` : "";
    if (!moveStop(account, p.id, step.stop, trail.first, when, note)) { trail.locked = was; continue; }
    stop = step.stop;
    if (step.event === "break-even")
      moves.push(`Break-even: ${name} had gone ${bePct}% of the way to its target by ${utcText(when)} (best ${p8(trail.best)}); its stop moved to the entry, ${p8(p.entry)}.`);
    if (step.event === "locked")
      moves.push(`Trailing stop: ${name} had gone ${((buy ? trail.best - p.entry : p.entry - trail.best) / trail.risk).toFixed(2)}R its way by ${utcText(when)} (best ${p8(trail.best)}); its stop moved to ${p8(stop)}, +${trail.locked}R locked.`);
  }
  return { closed, stop, trail, moves };
}

// 'setupId': which one, when more than one entry is on record as missed on the
// market. 'commit' false: a dry run; everything is worked out and nothing is
// written (the account, the bot's state, the chart, the log and the alerts stay as they are).
export async function takeMissed(symbol: string, strategy?: string, setupId = "", commit = false): Promise<{ error: string; taken: TakenAfterwards | null }> {
  const refuse = (error: string) => ({ error, taken: null as TakenAfterwards | null });
  const result = await withLock("tick", 55_000, async () => {
    const base = forDevice(await loadSettings(), strategy);
    if (strategy && base.interval !== strategy) return refuse(`This account does not trade the ${strategy} timeframe.`);
    if (!scanList(base).includes(symbol)) return refuse(`${displayName(symbol)} is not on this account's watchlist.`);
    const settings = onMarket(base, symbol);
    const name = `${displayName(symbol)} ${settings.interval}`;
    if (settings.strategy === "qml") return refuse("This account trades the QML model: only an entry of the SBT models can be taken afterwards.");
    const state = await marketState(settings);
    if (!state) return refuse(`The bot has not read ${name} on this account yet.`);
    const now = Date.now();
    const src = sourceFor(settings.source);
    const candles = await history(src, symbol, settings.interval, now);
    if (!candles.length) return refuse(`The prices of ${name} could not be read.`);
    const acc = await loadAccount(settings);
    const engine = replay(settings, candles, state, undefined, closedTrades(acc.account, settings, candles[0]?.openTime ?? 0));

    // ---- which entry ----
    const missed = engine.setups().filter((x) => !x.historical && x.entryTime > 0 && !state.placed.includes(x.id)
      && (state.outcomes[x.id] ?? "").startsWith(MISSED));
    if (!missed.length) return refuse(`No entry is on record as missed on ${name}.`);
    const s = setupId ? missed.find((x) => x.id === setupId) : missed.length === 1 ? missed[0] : null;
    if (!s) return refuse(setupId ? `No entry ${setupId} is on record as missed on ${name}.`
      : `${missed.length} entries are on record as missed on ${name}; say which one: ${missed.map((x) => x.id).join(", ")}.`);
    const buy = s.direction === "bullish";
    const side = buy ? "BUY" : "SELL";
    const what = `${modelName(s)} ${side} on ${name}`;
    if (s.status !== "entered" && s.status !== "target" && s.status !== "stopped") return refuse(`${what} is ${statusName(s.status)} now: it has no entry to take.`);
    const at = s.entryTime;
    const target = s.target > 0 ? s.target : level3Target(s);
    if (!(s.entry > 0) || !(s.stop > 0) || !(target > 0)) return refuse(`${what} has no entry, stop or target on record.`);
    if (PaperAccount.dayNumber(at) !== PaperAccount.dayNumber(now))
      return refuse(`${what}: its entry was at ${utcText(at)}, not today. Only an entry of today (UTC) can be taken afterwards: the day's loss limit is counted from the account's equity at the start of the day.`);

    // ---- what would have held it back at its entry ----
    const release = settings.news.enabled ? newsNear((await loadCalendar(now)).events, symbol, settings.news, at) : null;
    if (release) return refuse(`${what}, entry at ${utcText(at)}. ${heldText(release, symbol, settings.news)}`);
    const hours = hoursHold(symbol, settings.hours, at);
    if (hours) return refuse(`${what}, entry at ${utcText(at)}. ${hours}`);
    const against = qmlAgainst(s, settings, candles) || level2Against(s, settings, candles);
    if (against) return refuse(`${what}. Not traded: ${against}.`);
    const inTrade = acc.account.positions().find((x) => x.symbol === symbol);
    if (inTrade) return refuse(`${what}: the account is in a trade on ${tradeOn(inTrade)} (position ${inTrade.id}). One trade per chart.`);
    const since = acc.account.trades().find((t) => t.symbol === symbol && t.closedAt > at);
    if (since) return refuse(`${what}: the account has traded ${tradeOn(since)} since this entry (trade ${since.id}, ${utcText(since.openedAt)} to ${utcText(since.closedAt)}). One trade per chart.`);
    const openThen = acc.account.trades().filter((t) => t.openedAt <= at && t.closedAt > at).length
      + acc.account.positions().filter((x) => x.openedAt <= at).length;
    if (openThen >= settings.risk.max_open_positions)
      return refuse(`${what}: ${openThen} positions were open at its entry, of ${settings.risk.max_open_positions} allowed.`);
    state.usdRate = await usdRateOf(settings, symbol);
    if (!(state.usdRate > 0)) return refuse(`${what}. Not traded: ${rateMissing(symbol)}.`);

    // ---- the one-minute prices from its entry on ----
    const read = await candlesSince(src, symbol, at);
    if (!read.length || read[0].openTime > at) return refuse(`${what}: the one-minute prices of ${displayName(symbol)} no longer reach back to its entry (${utcText(at)}).`);
    const minutes = read.filter((c) => c.openTime >= at);
    if (!minutes.length) return refuse(`${what}: no one-minute price since its entry (${utcText(at)}) yet.`);

    // ---- the trade, sized by the risk rules ----
    const signal = signalFor(engine, s);
    signal.action = buy ? Action.Buy : Action.Sell;
    signal.leaning = signal.action;
    signal.confidence = 100;
    signal.note = "";
    signal.entry = s.entry;
    signal.stop = s.stop;
    signal.takeProfit = target;
    signal.rewardRisk = rewardRisk(signal.action, signal.entry, signal.stop, signal.takeProfit);
    const decision = weigh(signal, accountView(acc.account, settings, now, acc.halted), settings, now);
    if (!decision.allowed) return refuse(`${what}. Not traded. ${decision.reason}`);
    const why = `Taken afterwards, on ${utcText(now)}: the bot saw this entry too late and recorded it as missed. It is the trade the bot would have made, `
      + `at the setup's own entry price and time (${utcText(at)}), followed on the one-minute prices from there.`;
    signal.reasoning = `[SBT Model ${modelLabel(s.model)}] ${signal.reasoning} ${why}`;
    const opened = acc.account.open(symbol, buy, decision.quantity, s.entry, s.stop, target, at, signal.confidence, signal.lead, signal.reasoning,
                                    inverseOf(symbol));
    if (!opened.ok) return refuse(`${what}. Not placed: ${opened.error}`);
    const p = opened.position;
    const story = setupJson(engine, s, state);
    const check = engine.validation();
    if (check.time === s.bos.time && check.direction === s.direction) {
      story.pattern = check.pattern;
      story.previousLevel2 = check.previousLevel2;
    }
    story.status = "entered"; // as every trade's story: the setup when its trade opened
    story.signalTime = at;
    story.addedAfterwards = why;
    const usdRate = dollarPair(symbol) ? state.usdRate : 1;
    if (usdRate !== 1) {
      story.usdRate = usdRate;
      story.quoteCurrency = quoteCurrency(symbol);
    }
    acc.account.describe(p.id, settings.interval, JSON.stringify(story));

    // ---- followed from its entry, minute by minute (as runTick() follows a position) ----
    const trailR = settings.risk.trail_r;
    const bePct = settings.risk.breakeven_pct;
    const followed = followMinutes(acc.account, p, minutes.map((c) => ({ when: Math.min(now, c.openTime + 60_000), open: c.open, last: c.close, high: c.high, low: c.low })),
                                   settings, "taken afterwards");
    const { closed, trail, moves, stop } = followed;
    const newest = minutes[minutes.length - 1];
    const lots = p.quantity / usdRate / lotUnits(symbol);
    const how = !closed ? `It reached neither its stop nor its target: it is open (last ${p8(newest.close)}), and the bot follows it from here.`
      : `It reached its ${closed.reason === "take_profit" ? "target" : closed.reason === "stop_loss" ? "stop" : closed.reason === "trailing_stop" ? "trailing stop" : "break-even stop"} `
        + `in the minute to ${utcText(closed.closedAt)}.`;
    const lines = [
      `Opened ${buy ? "long" : "short"} ${displayName(symbol)} afterwards: ${what}, an entry the bot saw too late and recorded as missed. It is the trade the bot would have made, `
      + `not one at the price now: at its own entry ${p8(p.entry)} (${utcText(at)}), ${lotText(symbol, lots)}, ${decision.riskAmount.toFixed(2)} at risk at the stop `
      + `(${riskWords(settings.risk)}${decision.reducedByBalance ? ", the size limited by the account's free margin" : ""}), stop ${p8(s.stop)}, target ${p8(target)} (paper). `
      + `Followed on the one-minute prices from its entry. ${how}`,
      ...moves,
    ];
    const still = acc.account.positions().find((x) => x.id === p.id);
    const taken: TakenAfterwards = {
      id: s.id, symbol, interval: settings.interval, model: modelName(s), side, status: statusName(s.status), entry: p.entry, entryTime: at, stop: s.stop, target,
      committed: commit, positionId: p.id, quantity: p.quantity, lots: lotText(symbol, lots), riskAmount: decision.riskAmount,
      result: closed ? closed.reason : "open", exit: closed ? closed.exit : 0, closedAt: closed ? closed.closedAt : 0,
      pnl: closed ? closed.pnl : moveValue(inverseOf(symbol), p.entry, newest.close, buy ? p.quantity : -p.quantity),
      last: newest.close, followedTo: newest.openTime, stopNow: still ? still.stop : stop, log: lines,
    };
    if (!commit) return { error: "", taken };

    // ---- written: the account first (were anything after it to fail, the position is there and a
    // second take is refused), where the bot goes on from, the setup's record, the alert, the log, the chart ----
    await afterAccountChange(acc, settings, true, now);
    if (!closed) {
      const checked = await getJson<Record<string, Seen>>("bot:checked", {});
      checked[p.id] = { time: newest.openTime, high: newest.high, low: newest.low };
      await setJson("bot:checked", checked);
      if (trail) {
        const trails = await getJson<Record<string, Trail>>("bot:trail", {});
        trails[p.id] = trail;
        await setJson("bot:trail", trails);
      }
    }
    if (!state.traded.includes(s.id)) state.traded.push(s.id);
    state.placed.push(s.id);
    state.outcomes[s.id] = `Placed on the paper account afterwards (${utcText(now)}), at its own entry: the bot had seen it too late.`;
    state.lastDecision = { id: s.id, signal, decision };
    await saveMarketState(settings, state);
    await pushAlert({
      time: at, type: "open", ref: p.id, symbol, side: buy ? "buy" : "sell", lots, units: p.quantity / usdRate,
      entry: p.entry, sl: s.stop, tp: target, riskUsd: decision.riskAmount, ...riskOf(settings, acc.account),
      trailR, bePct, model: modelName(s), interval: settings.interval,
    }).catch(() => {});
    for (const line of lines) await log("trade", line);
    if (closed) await recordClosed([closed]);
    // The chart, as the bot's next run would write it: the setup is traded now.
    const key = marketKey(settings);
    await setJson(`view:${key}`, buildView(engine, settings, state, acc.account, acc.halted, candles[candles.length - 1].close, candles.length, now, key));
    return { error: "", taken };
  });
  return result ?? refuse("The bot is busy; try again in a moment.");
}

// A trade the bot closed at its stop, opened again with its stop where you say
// it should have been (apexforex reopen-stopped, scripts/reopen-stopped.ts).
// The close is undone on the paper account (the trade comes off the history
// and the balance gets back what the stop took), and the trade goes on from
// its own entry, the same size, with the new stop: followed minute by minute
// on the one-minute prices as the bot follows every position, so it is open
// again when the price reached neither the new stop nor the target since, or
// closed where it reached its target (or the trailing stop) first. It is
// refused when the price reached the new stop too: that would only be a
// larger loss. Marked in the trade's story, the log and the setup's record;
// its alert carries the entry's time, so the MT5 bridge and the cTrader copier
// do not place it late. 'commit' false: a dry run, nothing is written.
export interface Reopened {
  symbol: string;
  interval: string;
  model: string;
  side: "BUY" | "SELL";
  tradeId: number;
  entry: number;
  entryTime: number;
  oldStop: number;
  oldExit: number;
  oldClosedAt: number;
  oldPnl: number;
  newStop: number;
  target: number;
  quantity: number;
  lots: string;
  riskAmount: number; // what the new stop loses, in the account's dollars
  lowest: number; // the extremes since the entry
  highest: number;
  result: string; // "open", or why it closed since: take_profit, trailing_stop, break_even
  exit: number;
  closedAt: number;
  pnl: number; // closed: what it made; open: what it stands at, at the last price
  last: number;
  followedTo: number;
  stopNow: number;
  committed: boolean;
  log: string[];
}

// 'opts' say which trade when it is not simply the newest stop on that market
// and timeframe: its number, its model ("3"), its side, its entry price, and
// 'closedAfter' (only a stop since then: never an old trade by mistake).
export async function reopenStopped(symbol: string, strategy: string | undefined, newStop: number,
                                    opts: { tradeId?: number; model?: string; side?: "buy" | "sell"; entry?: number; closedAfter?: number } = {},
                                    commit = false): Promise<{ error: string; reopened: Reopened | null }> {
  const refuse = (error: string) => ({ error, reopened: null as Reopened | null });
  const result = await withLock("tick", 55_000, async () => {
    const base = forDevice(await loadSettings(), strategy);
    if (strategy && base.interval !== strategy) return refuse(`This account does not trade the ${strategy} timeframe.`);
    const settings = onMarket(base, symbol);
    const name = `${displayName(symbol)} ${settings.interval}`;
    const now = Date.now();
    const acc = await loadAccount(settings);
    const here = (x: { symbol: string; interval: string }) => onFrame(x, symbol, settings.interval);
    const plain = (x: string) => x.replace(/[^0-9a-z]/gi, "").toLowerCase();
    const wanted = plain(opts.model ?? "");
    const t = acc.account.trades()
      .filter((x) => here(x) && x.reason === "stop_loss" && (!opts.tradeId || x.id === opts.tradeId) && (!wanted || plain(modelOfReasoning(x.reasoning)) === wanted)
        && (!opts.side || x.isLong === (opts.side === "buy")) && (!opts.closedAfter || x.closedAt >= opts.closedAfter)
        && (!opts.entry || Math.abs(x.entry - opts.entry) <= Math.abs(opts.entry) * 1e-6))
      .sort((a, b) => b.closedAt - a.closedAt)[0];
    if (!t) return refuse(`No ${wanted ? `Model ${opts.model} ` : ""}trade closed at its stop is on record on ${name}${opts.tradeId ? ` with the number ${opts.tradeId}` : ""}.`);
    const buy = t.isLong;
    const side = buy ? "BUY" : "SELL";
    const model = modelOfReasoning(t.reasoning);
    const what = `${model ? `SBT Model ${model} ` : ""}${side} on ${name} (trade ${t.id}, entry ${p8(t.entry)} at ${utcText(t.openedAt)})`;
    if (!Number.isFinite(newStop) || !(newStop > 0)) return refuse(`${what}: the new stop is not a price.`);
    if (buy ? newStop >= t.entry : newStop <= t.entry) return refuse(`${what}: the stop of a ${side} is ${buy ? "below" : "above"} its entry; ${p8(newStop)} is not.`);
    if (buy ? newStop >= t.stop : newStop <= t.stop)
      return refuse(`${what}: it closed at its stop ${p8(t.stop)}; a stop at ${p8(newStop)} is not beyond that, so it would have been stopped all the same.`);
    if (t.takeProfit > 0 && (buy ? newStop >= t.takeProfit : newStop <= t.takeProfit)) return refuse(`${what}: the new stop is on the wrong side of its target.`);
    const inTrade = acc.account.positions().find((x) => x.symbol === symbol);
    if (inTrade) return refuse(`${what}: the account is in a trade on ${tradeOn(inTrade)} now (position ${inTrade.id}). One trade per chart.`);
    const since = acc.account.trades().find((x) => x.symbol === symbol && x.id !== t.id && x.closedAt > t.openedAt);
    if (since) return refuse(`${what}: the account has traded ${tradeOn(since)} again since that stop (trade ${since.id}, ${utcText(since.openedAt)} to ${utcText(since.closedAt)}). One trade per chart.`);

    // ---- the one-minute prices from its entry on ----
    const src = sourceFor(settings.source);
    const read = await minutesBetween(src, symbol, t.openedAt - 2 * 60_000, now + 60_000, 6);
    if (!read.length || read[0].openTime > t.openedAt) return refuse(`${what}: the one-minute prices of ${displayName(symbol)} no longer reach back to its entry.`);
    const minutes: MinuteSeen[] = [];
    let lowest = t.entry, highest = t.entry, lowestAt = t.openedAt, highestAt = t.openedAt;
    for (const c of read) {
      if (c.openTime + 60_000 <= t.openedAt) continue; // before the entry
      const when = Math.min(now, c.openTime + 60_000);
      // The minute of the entry counts only by its close: its high and low may be from before the entry.
      const m = c.openTime <= t.openedAt ? { when, open: NaN, last: c.close, high: c.close, low: c.close } : { when, open: c.open, last: c.close, high: c.high, low: c.low };
      minutes.push(m);
      if (m.low < lowest) { lowest = m.low; lowestAt = when; }
      if (m.high > highest) { highest = m.high; highestAt = when; }
    }
    if (!minutes.length) return refuse(`${what}: no one-minute price since its entry.`);
    const newest = read[read.length - 1];

    // ---- the close undone, the position back with the new stop, and followed from its entry ----
    const open = { reason: "" as const, price: 0, at: 0, last: t.entry, high: t.entry, low: t.entry, highAt: t.openedAt, lowAt: t.openedAt };
    if (!undoClose(acc.account, { ...t, stop: newStop }, open)) return refuse(`${what}: the account did not take the trade back.`);
    const p = acc.account.positions().find((x) => x.id === t.id);
    if (!p) return refuse(`${what}: the account did not take the trade back.`);
    let story: Record<string, unknown> = {};
    try { story = (JSON.parse(t.setup || "{}") as Record<string, unknown>) ?? {}; } catch { story = {}; }
    delete story.firstStop;
    delete story.stopMoves;
    story.reopened = { at: now, stop: t.stop, exit: t.exit, closedAt: t.closedAt, pnl: t.pnl, newStop };
    acc.account.describe(p.id, t.interval, JSON.stringify(story));
    const followed = followMinutes(acc.account, p, minutes, settings, "opened again");
    const closed = followed.closed;
    const far = buy ? `lowest ${p8(lowest)} in the minute to ${utcText(lowestAt)}` : `highest ${p8(highest)} in the minute to ${utcText(highestAt)}`;
    if (closed && closed.reason === "stop_loss")
      return refuse(`${what}: with its stop at ${p8(newStop)} it would have been stopped too, in the minute to ${utcText(closed.closedAt)} (${far}): ${closed.pnl.toFixed(2)} USD instead of ${t.pnl.toFixed(2)}. Nothing was changed.`);

    const usdRate = usdRateOfSetup(t.setup);
    const lots = p.quantity / usdRate / lotUnits(symbol);
    const riskAmount = Math.abs(moveValue(inverseOf(symbol), t.entry, newStop, p.quantity));
    const was = `It was closed at its stop ${p8(t.stop)} at ${utcText(t.closedAt)} (${t.pnl >= 0 ? "+" : ""}${t.pnl.toFixed(2)} USD).`;
    const how = !closed
      ? `Since its entry the price has reached neither that stop nor the target ${p8(t.takeProfit)} (${far}): the close is undone and the trade is open again (last ${p8(newest.close)}); the bot follows it from here.`
      : `With that stop it went on and reached its ${closed.reason === "take_profit" ? "target" : closed.reason === "trailing_stop" ? "trailing stop" : "break-even stop"} in the minute to ${utcText(closed.closedAt)}: `
        + `${closed.pnl >= 0 ? "+" : ""}${closed.pnl.toFixed(2)} USD instead.`;
    const lines = [
      `Opened again: ${what}. ${was} Its stop is set to ${p8(newStop)} by hand (where it should have stood), ${lotText(symbol, lots)} as before, ${riskAmount.toFixed(2)} USD at risk at the new stop. ${how}`,
      ...followed.moves,
    ];
    const still = acc.account.positions().find((x) => x.id === p.id);
    const reopened: Reopened = {
      symbol, interval: settings.interval, model: model ? `SBT Model ${model}` : "", side, tradeId: t.id, entry: t.entry, entryTime: t.openedAt,
      oldStop: t.stop, oldExit: t.exit, oldClosedAt: t.closedAt, oldPnl: t.pnl, newStop, target: t.takeProfit, quantity: p.quantity, lots: lotText(symbol, lots), riskAmount,
      lowest, highest, result: closed ? closed.reason : "open", exit: closed ? closed.exit : 0, closedAt: closed ? closed.closedAt : 0,
      pnl: closed ? closed.pnl : moveValue(inverseOf(symbol), t.entry, newest.close, buy ? p.quantity : -p.quantity),
      last: newest.close, followedTo: newest.openTime, stopNow: still ? still.stop : followed.stop, committed: commit, log: lines,
    };
    if (!commit) return { error: "", reopened };

    // ---- written: the account first, then where the bot goes on from, the setup's record, the alert, the log ----
    await afterAccountChange(acc, settings, true, now);
    if (!closed) {
      const checked = await getJson<Record<string, Seen>>("bot:checked", {});
      checked[p.id] = { time: newest.openTime, high: newest.high, low: newest.low };
      await setJson("bot:checked", checked);
      if (followed.trail) {
        const trails = await getJson<Record<string, Trail>>("bot:trail", {});
        trails[p.id] = followed.trail;
        await setJson("bot:trail", trails);
      }
    }
    const setupId = String(story.setupId ?? "");
    const state = setupId ? await marketState(settings) : null;
    if (state && setupId) {
      state.outcomes[setupId] = `Opened again by hand (${utcText(now)}): its stop is ${p8(newStop)} now; the stop at ${p8(t.stop)} was undone.`;
      await saveMarketState(settings, state);
    }
    await pushAlert({
      time: t.openedAt, type: "open", ref: p.id, symbol, side: buy ? "buy" : "sell", lots, units: p.quantity / usdRate,
      entry: t.entry, sl: newStop, tp: t.takeProfit, riskUsd: riskAmount, ...riskOf(settings, acc.account),
      trailR: settings.risk.trail_r, bePct: settings.risk.breakeven_pct, model: model ? `SBT Model ${model}` : "", interval: settings.interval,
    }).catch(() => {});
    for (const line of lines) await log("trade", line);
    if (closed) await recordClosed([closed]);
    return { error: "", reopened };
  });
  return result ?? refuse("The bot is busy; try again in a moment.");
}

async function priceNow(settings: Settings, symbol: string): Promise<number> {
  const src = samePrices(sourceFor(settings.source));
  const c = await src.candles(symbol, "1m", 2);
  return c.length ? c[c.length - 1].close : 0;
}

export async function closeByHand(id: number): Promise<string> {
  const result = await withLock("tick", 55_000, async () => {
    const settings = await loadSettings();
    const acc = await loadAccount(settings);
    const p = acc.account.positions().find((x) => x.id === id);
    if (!p) return "No such open position.";
    let price = p.lastPrice;
    try {
      price = (await priceNow(settings, p.symbol)) || price;
    } catch {
      /* the last price seen */
    }
    const closed = acc.account.close(id, price, Date.now(), "manual");
    if (!closed) return "The position could not be closed.";
    await recordClosed([closed]);
    await afterAccountChange(acc, settings, true);
    return "";
  });
  return result ?? "The bot is busy; try again in a moment.";
}

// "SELL 7A on XAU/USD": a trade, in the log.
const tradeName = (p: { isLong: boolean; reasoning: string; symbol: string }) =>
  `${p.isLong ? "BUY" : "SELL"}${modelOfReasoning(p.reasoning) ? ` ${modelOfReasoning(p.reasoning)}` : ""} on ${displayName(p.symbol)}`;

// The record of a trade's stop: the bot's, or a new one from the stop it opened with.
const trailOf = (p: { id: number; entry: number; stop: number; setup: string }, trails: Record<string, Trail>): Trail | null =>
  trails[p.id] ?? startTrail({ entry: p.entry, stop: firstStopOf(p.setup) || p.stop });

// The stop of an open trade, set by hand (the admin dashboard): back at the
// stop it opened with ("sl"), at the entry ("be"), following the price 'r' R
// behind ("trail"), or by the account's own rules again ("auto"). It holds for
// this trade until it is changed again (lib/trail.ts). The minutes since the
// bot's last look are weighed first: a trade that has reached its stop or
// target meanwhile is left for the bot to close. The MT5 bridge is told with an
// alert; the cTrader copier follows the stop by itself.
export async function changeStop(id: number, mode: StopMode, r = 1): Promise<string> {
  const result = await withLock("tick", 55_000, async () => {
    const settings = await loadSettings();
    const acc = await loadAccount(settings);
    const p = acc.account.positions().find((x) => x.id === id);
    if (!p) return "This trade is no longer open.";
    const trails = await getJson<Record<string, Trail>>("bot:trail", {});
    const trail = trailOf(p, trails);
    if (!trail) return "This trade has no stop to measure from.";
    const checked = await getJson<Record<string, Seen>>("bot:checked", {});
    const seen = checked[p.id];
    const since = seen ? seen.time : p.openedAt;
    const src = samePrices(sourceFor(settings.source));
    let recent: Candle[];
    try {
      recent = (await candlesSince(src, p.symbol, since)).filter((c) => c.openTime + 60_000 > since);
    } catch (e) {
      return e instanceof MarketError ? e.message : `The price of ${displayName(p.symbol)} could not be read; try again in a moment.`;
    }
    if (!recent.length) return `There is no price for ${displayName(p.symbol)} now; try again in a moment.`;
    for (const m of minutesSince(recent, seen, p.openedAt)) {
      if ((p.stop > 0 && (p.isLong ? m.low <= p.stop : m.high >= p.stop)) || (p.takeProfit > 0 && (p.isLong ? m.high >= p.takeProfit : m.low <= p.takeProfit)))
        return "The price has just reached this trade's stop or target; the bot is closing it.";
      trail.best = p.isLong ? Math.max(trail.best, m.high) : Math.min(trail.best, m.low);
    }
    const now = Date.now();
    const newest = recent[recent.length - 1];
    const price = newest.close, was = p.stop;
    if (mode === "auto" && !trail.mode) return "";
    const next = handStop(p, trail, mode, price, r);
    if (next.error) return next.error;
    const p8 = (x: number) => +x.toPrecision(8);
    const to = mode === "sl" ? `back to the first stop, ${p8(next.stop)}` : mode === "be" ? `to the entry (break-even), ${p8(next.stop)}`
      : mode === "trail" ? `to a trailing stop ${r}R behind the price, now ${p8(next.stop)}` : "";
    const note = mode === "sl" ? "Set by hand: back to the first stop" : mode === "be" ? "Set by hand: break-even, at the entry"
      : mode === "trail" ? `Set by hand: trailing stop, ${r}R behind the price` : "";
    if (note && !moveStop(acc.account, p.id, next.stop, trail.first, now, note)) return "The stop cannot be moved there: it would be past the target.";
    acc.account.reprice(p.id, price);
    trails[p.id] = next.trail;
    // What this minute has done so far was weighed against the old stop, not the new one.
    checked[p.id] = { time: newest.openTime, high: newest.high, low: newest.low, at: src.readAt(p.symbol, "1m") || now };
    await setJson("bot:trail", trails);
    await setJson("bot:checked", checked);
    await afterAccountChange(acc, settings, false, now);
    markUrgent();
    const units = p.quantity / usdRateOfSetup(p.setup);
    const model = modelOfReasoning(p.reasoning);
    await pushAlert({
      time: now, type: "stop", ref: p.id, symbol: p.symbol, side: p.isLong ? "buy" : "sell", lots: units / lotUnits(p.symbol), units,
      entry: p.entry, sl: next.stop, tp: p.takeProfit, riskUsd: 0, riskPct: 0, trailR: mode === "trail" ? r : mode === "auto" ? settings.risk.trail_r : 0,
      bePct: mode === "auto" ? settings.risk.breakeven_pct : 0, model: model ? (model === "QML" ? "QML model" : `SBT Model ${model}`) : "", interval: p.interval, reason: mode,
    }).catch(() => {});
    if (mode !== "auto" && next.stop !== was) await noteTrade("stop", p, mode === "sl" ? "first_stop" : mode === "be" ? "break_even" : "trailing_stop", next.stop, trail.first, now);
    await log("trade", mode === "auto" ? `Stop: ${tradeName(p)} ${p.interval} follows the account's own rules again; its stop is ${p8(p.stop)}.`
      : `Stop moved by the admin: ${tradeName(p)} ${p.interval}, from ${p8(p.stop)} ${to}. It stays so until it is changed again.`);
    return "";
  });
  return result ?? BUSY;
}

export const BUSY = "The bot is busy; try again in a moment.";

// Closed trades taken off the history by you (on the admin dashboard), as if
// they had not been made: the balance gives back what each made, or gets
// back what each lost. All of them go, or none.
export async function removeTrades(ids: readonly number[]): Promise<string> {
  const wanted = [...new Set(ids.filter((id) => Number.isInteger(id)))];
  if (!wanted.length) return "No trade was chosen.";
  const result = await withLock("tick", 55_000, async () => {
    const settings = await loadSettings();
    const acc = await loadAccount(settings);
    const known = new Set(acc.account.trades().map((t) => t.id));
    const missing = wanted.filter((id) => !known.has(id));
    if (missing.length) return missing.length === wanted.length && wanted.length === 1 ? "No such closed trade." : "Some of these trades are no longer in the history; reload and try again.";
    const gone = dropTrades(acc.account, wanted);
    if (!gone.length) return wanted.length === 1 ? "It cannot be removed: the balance would go below zero without its profit."
      : "They cannot be removed together: the balance would go below zero without their profit.";
    for (const t of gone) await log("trade", `Removed from the history by you: ${removedText(t)}. The balance is as if it had not been made.`);
    await afterAccountChange(acc, settings, true);
    return "";
  });
  return result ?? "The bot is busy; try again in a moment.";
}

export const removeTrade = (id: number) => removeTrades([id]);

export async function resetAccount(): Promise<string> {
  const result = await withLock("tick", 55_000, async () => {
    const settings = await loadSettings();
    const account = new PaperAccount(paperSettings(settings));
    await clearEquity();
    await saveAccount(account, false, 0);
    await log("info", `Paper account reset to ${settings.paper.starting_balance.toFixed(2)} USD.`);
    await afterAccountChange({ account, halted: false, lastCurve: 0 }, settings, true);
    return "";
  });
  return result ?? "The bot is busy; try again in a moment.";
}

export async function resumeTrading(): Promise<string> {
  const settings = await loadSettings();
  const acc = await loadAccount(settings);
  if (!acc.halted) return "";
  // The peak starts again from here; otherwise the limit would halt trading
  // again on the very next price.
  const state = acc.account.state();
  state.peakEquity = acc.account.equity();
  acc.account.restore(state);
  await saveAccount(acc.account, false, acc.lastCurve);
  await log("risk", "Trading resumed by you. Drawdown is measured from the current equity.");
  return "";
}

// The setup on the chart now, with its engine and candles, for the AI team's
// review (asked for by the user only; never before a trade).
export async function reviewContext(symbol?: string, strategy?: string): Promise<
  | { ok: true; settings: Settings; engine: Engine; setup: Setup; candles: Candle[]; higher: Candle[] | null; state: MarketState; setupJson: Record<string, unknown> }
  | { ok: false; error: string }
> {
  const settings = onChart(forDevice(await loadSettings(), strategy), symbol);
  const state = await marketState(settings);
  const view = await viewOf(settings);
  if (!state || !view?.sbt) return { ok: false, error: `No SBT setup on ${displayName(settings.symbol)} ${settings.interval} to review yet.` };
  if (!["armed", "triggered", "entered"].includes(view.sbt.status)) return { ok: false, error: "This setup is finished; there is nothing to review." };
  const src = sourceFor(settings.source);
  const candles = await history(src, settings.symbol, settings.interval);
  const engine = replay(settings, candles, state);
  const setup = engine.setups().find((x) => x.id === view.sbt!.id);
  if (!setup) return { ok: false, error: "The setup is not on the chart any more." };
  const up = higherInterval(settings.interval);
  let higher: Candle[] | null = null;
  if (up) higher = await src.candles(settings.symbol, up, 300).catch(() => null);
  return { ok: true, settings, engine, setup, candles, higher, state, setupJson: setupJson(engine, setup, state) };
}
