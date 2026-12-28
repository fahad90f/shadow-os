// SPDX-License-Identifier: GPL-3.0-or-later
// A closed trade changed on the admin dashboard: its result as it would have
// been with its first stop left where it was, with break-even, or with a
// trailing stop. No result is typed in: the trade is followed again from its
// entry on the real one-minute prices, by the bot's own rules
// (lib/bot.ts followMinutes), and closes where that stop or its target was
// reached. The balance is corrected by the difference. The trade says from then
// on, in every list, its story and the CSV, that it was changed and what it had
// really made (lib/edited.ts), and that result can be put back.
//
// Only this site's record changes. Nothing is sent to a broker: a copy on
// cTrader or MT5 closed where it closed. The strategy goes on from what really
// happened (lib/bot.ts closedTrades), and other trades keep their size.
import { afterAccountChange, followMinutes, loadAccount, type MinuteSeen } from "./bot";
import { makeTrade, PaperAccount, type PaperState, type Trade } from "./core";
import { log, withLock } from "./db";
import { BE_PCT_MAX, BE_PCT_MIN, editedOf, ruleText, type Edited, type EditMode, type Made } from "./edited";
import { displayName, MarketError, sourceFor, type Candle, type MarketSource } from "./market";
import { undoClose } from "./repair";
import { modelOfReasoning } from "./report";
import { loadSettings, type Settings } from "./settings";
import { firstStopOf, TRAIL_R_MAX, TRAIL_R_MIN } from "./trail";

const MINUTE = 60_000, DAY = 86_400_000;
const REACH = [1, 3, 7, 14, 30]; // days after the entry that are read, more only while the trade has not closed
const SAME_ENTRY = 3 * MINUTE; // the same trade on another account opened within this of it

const num = (x: number) => +x.toPrecision(8);
const usd = (x: number) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(2)} USD`;
const REASON: Record<string, string> = { take_profit: "target", stop_loss: "stop loss", break_even: "break-even", trailing_stop: "trailing stop", manual: "closed by hand" };
const reasonText = (r: string) => REASON[r] ?? r;

export interface Result { exit: number; reason: string; pnl: number; closedAt: number }
export interface Preview {
  user: string;
  id: number;
  name: string;
  interval: string;
  now: Result;
  then: Result | null; // null: 'error' says why not
  error: string;
  overlaps: number; // trades the account took on the same market and timeframe before this one would have closed
}
const resultOf = (t: Trade): Result => ({ exit: t.exit, reason: t.reason, pnl: t.pnl, closedAt: t.closedAt });

/** What is wrong with a change asked for ("" nothing). */
export function ruleError(mode: EditMode, value: number): string {
  if (mode === "be" && !(value >= BE_PCT_MIN && value <= BE_PCT_MAX)) return `Break-even is between ${BE_PCT_MIN} and ${BE_PCT_MAX} % of the way to the target.`;
  if (mode === "trail" && !(value >= TRAIL_R_MIN && value <= TRAIL_R_MAX)) return `The trailing distance is between ${TRAIL_R_MIN} and ${TRAIL_R_MAX} R.`;
  return "";
}

// ---- the one-minute prices, a day at a time --------------------------------------

// Days read lately: the same ones serve every account, and the change after its preview.
const days = new Map<string, Promise<Candle[]>>();
const KEEP_DAYS = 24;

function dayOf(src: MarketSource, symbol: string, day: number, now: number): Promise<Candle[]> {
  const from = day * DAY, to = from + DAY;
  const read = async () => {
    const before = to > now - MINUTE ? undefined : to; // an end in the future is refused (OANDA)
    const got = await src.candles(symbol, "1m", Math.ceil((Math.min(to, now) - from) / MINUTE) + 1, before);
    return got.filter((c) => c.openTime >= from && c.openTime < to);
  };
  if (to > now - 2 * MINUTE) return read(); // not over yet
  const key = `${src.name}:${symbol}:${day}`;
  let had = days.get(key);
  if (!had) {
    days.set(key, had = read());
    had.catch(() => days.delete(key));
    for (const old of days.keys()) if (days.size > KEEP_DAYS) days.delete(old); else break;
  }
  return had;
}

export const forgetDays = () => days.clear();

async function minutesFrom(src: MarketSource, symbol: string, from: number, to: number, now: number): Promise<Candle[]> {
  if (!src.older) return (await src.candles(symbol, "1m", src.page ?? 720)).filter((c) => c.openTime < to); // all there is
  const list: Promise<Candle[]>[] = [];
  for (let day = Math.floor(from / DAY); day * DAY < Math.min(to, now); day++) list.push(dayOf(src, symbol, day, now));
  return (await Promise.all(list)).flat().filter((c) => c.openTime < to);
}

// ---- the trade under another stop ------------------------------------------------

function storyOf(setup: string): Record<string, unknown> {
  try {
    return (JSON.parse(setup || "{}") as Record<string, unknown> | null) ?? {};
  } catch {
    return {};
  }
}

// The trade with the result it really had.
export function asMade(t: Trade): Trade {
  const e = editedOf(t.setup);
  if (!e) return t;
  const { firstStop, stopMoves, ...was } = e.was;
  const story = storyOf(t.setup);
  delete story.edited;
  delete story.firstStop;
  delete story.stopMoves;
  if (firstStop > 0) story.firstStop = firstStop;
  if (stopMoves?.length) story.stopMoves = stopMoves;
  return makeTrade({ ...t, ...was, setup: JSON.stringify(story) });
}

function madeOf(t: Trade): Made {
  const story = storyOf(t.setup);
  return {
    exit: t.exit, stop: t.stop, closedAt: t.closedAt, reason: t.reason, fees: t.fees, pnl: t.pnl, pnlPct: t.pnlPct, high: t.high, low: t.low, highAt: t.highAt, lowAt: t.lowAt,
    firstStop: firstStopOf(t.setup), stopMoves: Array.isArray(story.stopMoves) ? (story.stopMoves as unknown[]) : [],
  };
}

/** The closed trade 't' of the account as it would have been. The account itself is not touched. */
export async function under(account: PaperAccount, settings: Settings, src: MarketSource, t: Trade, mode: EditMode, value: number, now: number):
  Promise<{ error: string; trade: Trade | null }> {
  const refuse = (error: string) => ({ error, trade: null });
  const edited = editedOf(t.setup);
  const real = asMade(t);
  if (mode === "original") return edited ? { error: "", trade: real } : refuse("This trade has its original result.");
  const wrong = ruleError(mode, value);
  if (wrong) return refuse(wrong);
  const first = firstStopOf(real.setup) || real.stop;
  const rightSide = t.isLong ? first < t.entry && t.takeProfit > t.entry : first > t.entry && t.takeProfit < t.entry && t.takeProfit > 0;
  if (!(first > 0) || !rightSide) return refuse("The stop and target this trade opened with are not on record.");
  const rules: Settings = { ...settings, risk: { ...settings.risk, trail_r: mode === "trail" ? value : 0, breakeven_pct: mode === "be" ? value : 0 } };
  const story = storyOf(real.setup);
  delete story.firstStop;
  delete story.stopMoves;
  const noted: Omit<Edited, "was"> = { at: now, mode, value };

  for (const [i, reach] of REACH.entries()) {
    const to = Math.min(now, t.openedAt + reach * DAY);
    let read: Candle[];
    try {
      read = await minutesFrom(src, t.symbol, t.openedAt - 10 * MINUTE, to, now);
    } catch (e) {
      return refuse(e instanceof MarketError ? e.message : `The prices of ${displayName(t.symbol)} could not be read; try again in a moment.`);
    }
    if (!read.length || read[0].openTime > t.openedAt) return refuse(`The one-minute prices of ${displayName(t.symbol)} do not reach back to this trade.`);
    const minutes: MinuteSeen[] = [];
    for (const c of read) {
      if (c.openTime + MINUTE <= t.openedAt) continue; // before the entry
      const when = Math.min(now, c.openTime + MINUTE);
      // The minute of the entry counts only by its close: its high and low may be from before the entry.
      minutes.push(c.openTime <= t.openedAt ? { when, open: NaN, last: c.close, high: c.close, low: c.close } : { when, open: c.open, last: c.close, high: c.high, low: c.low });
    }
    // On a copy of the account: open again with its first stop, and followed.
    const copy = new PaperAccount();
    if (!copy.restore(account.state())) return refuse("The account could not be read.");
    const open = { reason: "" as const, price: 0, at: 0, last: t.entry, high: t.entry, low: t.entry, highAt: t.openedAt, lowAt: t.openedAt };
    if (!undoClose(copy, { ...t, stop: first, setup: JSON.stringify(story) }, open)) return refuse("The account cannot do without this trade's profit.");
    const p = copy.positions().find((x) => x.id === t.id);
    const closed = p ? followMinutes(copy, p, minutes, rules, "changed").closed : null;
    if (closed) {
      if (mode === "trail" && closed.reason === "break_even") closed.reason = "trailing_stop"; // less than a whole R locked is still its stop
      if (closed.reason === t.reason && Math.abs(closed.exit - t.exit) <= Math.abs(t.exit) * 1e-7) return refuse("The result would be the same as now.");
      const after = storyOf(closed.setup);
      after.edited = { ...noted, was: madeOf(real) } satisfies Edited;
      return { error: "", trade: { ...closed, setup: JSON.stringify(after) } };
    }
    if (to >= now) return refuse("With this stop the trade would still be open now. A closed trade is not opened again.");
    if (i === REACH.length - 1) break;
  }
  return refuse(`In the ${REACH[REACH.length - 1]} days after its entry the price reached neither this stop nor the target.`);
}

// The highest balance the closed trades led to.
function closedPeak(start: number, trades: readonly Trade[]): number {
  let balance = start, peak = start;
  for (const t of trades) peak = Math.max(peak, balance += t.pnl);
  return peak;
}

/** 'next' in the place of the closed trade with its id; false when the account refuses it (it is then left as it was). */
export function putResult(account: PaperAccount, next: Trade, now: number): boolean {
  const s: PaperState = account.state();
  const i = s.trades.findIndex((x) => x.id === next.id);
  if (i < 0) return false;
  const old = s.trades[i];
  const before = closedPeak(s.settings.startingBalance, s.trades);
  s.trades[i] = { ...next };
  s.trades.sort((a, b) => a.closedAt - b.closedAt);
  s.balance += next.pnl - old.pnl;
  // The peak and the start of today move with the trades that led to them: a
  // change of an old trade is neither a drawdown nor a loss of today.
  s.peakEquity += closedPeak(s.settings.startingBalance, s.trades) - before;
  const today = PaperAccount.dayNumber(now);
  if (s.day === today)
    s.dayStartEquity += (PaperAccount.dayNumber(next.closedAt) < today ? next.pnl : 0) - (PaperAccount.dayNumber(old.closedAt) < today ? old.pnl : 0);
  return account.restore(s);
}

// ---- on the accounts ---------------------------------------------------------------

const kindOf = (t: Trade) => `${t.symbol}|${t.isLong}|${t.interval}|${modelOfReasoning(t.reasoning)}`;

/** The same trade on this account: the market, side, timeframe and model, entered at the same time. */
export function sameOn(account: PaperAccount, t: Trade): Trade | null {
  const near = account.trades().filter((x) => kindOf(x) === kindOf(t) && Math.abs(x.openedAt - t.openedAt) <= SAME_ENTRY);
  return near.sort((a, b) => Math.abs(a.openedAt - t.openedAt) - Math.abs(b.openedAt - t.openedAt))[0] ?? null;
}

/** What a change would make of a closed trade of the account signed in as; nothing is written. */
export async function previewEdit(user: string, find: number | Trade, mode: EditMode, value: number, now = Date.now()): Promise<Preview | null> {
  const settings = await loadSettings();
  const { account } = await loadAccount(settings);
  const t = typeof find === "number" ? account.trades().find((x) => x.id === find) : sameOn(account, find);
  if (!t) return null;
  const { error, trade } = await under(account, settings, sourceFor(settings.source), t, mode, value, now);
  const other = (x: { id: number; symbol: string; interval: string; openedAt: number }) =>
    trade !== null && x.id !== t.id && x.symbol === t.symbol && x.interval === t.interval && x.openedAt >= t.closedAt && x.openedAt < trade.closedAt;
  return {
    user, id: t.id, name: displayName(t.symbol), interval: t.interval, now: resultOf(t), then: trade && resultOf(trade), error,
    overlaps: [...account.trades(), ...account.positions()].filter(other).length,
  };
}

export const EDIT_BUSY = "The bot is busy; try again in a moment.";

/** Changes a closed trade of the account signed in as. "" when it is done, else why not. */
export async function editTrade(id: number, mode: EditMode, value: number): Promise<string> {
  const now = Date.now();
  const settings = await loadSettings();
  // Worked out before the account is held: reading old prices can take a moment.
  const { account } = await loadAccount(settings);
  const t = account.trades().find((x) => x.id === id);
  if (!t) return "This trade is no longer in the history.";
  const { error, trade } = await under(account, settings, sourceFor(settings.source), t, mode, value, now);
  if (!trade) return error;
  const result = await withLock("tick", 55_000, async () => {
    const acc = await loadAccount(settings);
    const still = acc.account.trades().find((x) => x.id === id);
    if (!still || still.closedAt !== t.closedAt || still.pnl !== t.pnl || still.setup !== t.setup) return "This trade was changed meanwhile; reload and try again.";
    if (!putResult(acc.account, trade, Date.now())) return "It cannot be changed: the balance would go below zero.";
    await afterAccountChange(acc, settings, true);
    const model = modelOfReasoning(t.reasoning);
    await log("trade", `Changed in the history by the admin: ${displayName(t.symbol)}${t.interval ? ` ${t.interval}` : ""} ${t.isLong ? "BUY" : "SELL"}${model ? ` ${model}` : ""} from ${num(t.entry)}, `
      + `${mode === "original" ? "back to its original result" : `as with ${ruleText(mode, value)}`}: ${reasonText(trade.reason)} at ${num(trade.exit)} (${usd(trade.pnl)}) instead of ${reasonText(t.reason)} at ${num(t.exit)} (${usd(t.pnl)}). `
      + `The balance is corrected by ${usd(trade.pnl - t.pnl)}.`);
    return "";
  });
  return result ?? EDIT_BUSY;
}
