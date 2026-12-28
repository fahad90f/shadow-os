// SPDX-License-Identifier: GPL-3.0-or-later
// Trades closed at a stop or a target the price never reached after the entry.
//
// Each run of the bot is for one strategy timeframe (every browser runs its
// own: 5m or 15m; the timer runs them all), all on one paper account.
// Until this was fixed, a run checked every open position against its own
// timeframe's candles, and on a longer timeframe the candle forming then had
// begun before the trade opened: its high or low could be from before the
// entry. A sell opened at 15:33 was "stopped out" by a high made at 15:05,
// which the 15:00 one-hour candle carried. The positions are now followed on
// one-minute candles from their own entry on (lib/bot.ts). This undoes what
// was closed that way before: every stop or target close since REPAIR_FROM
// is checked once against the one-minute prices. A close at a level the
// price never reached after the entry is undone, and the trade goes on as
// the rules take it: closed where the price really reached its stop or its
// target first, or open again when it reached neither.
//
// Below: closed trades taken off the history (a Remove button in Trade
// History, and once the trades you listed), as if they had not been made.
import { getJson, log, setJson } from "./db";
import { makePosition, makeTrade, moveValue, notionalOf, type PaperAccount, type Trade } from "./core";
import { displayName, type Candle, type MarketSource } from "./market";
import { editedOf } from "./edited";
import { modelOfReasoning } from "./report";

const MINUTE = 60_000;
// The browsers' own timeframes came on 3 December 2026; the days before are
// checked too (a change of the site's timeframe could do the same).
export const REPAIR_FROM = Date.UTC(2026, 11, 1);
const REPAIR_VERSION = 1;
const PER_RUN = 6; // closes checked per run of the bot (a request or two each)
const MAX_TRIES = 20; // a close whose prices cannot be read is left as it is after this

interface RepairState {
  version: number;
  until: number; // closes up to this time are checked (the first run of this version)
  done: boolean;
  checked: number[]; // trade ids
  tries: Record<string, number>;
}

/** Whether a minute reached a level: below it (a long's stop, a short's target) or above it. */
function reaches(c: Candle, level: number, below: boolean, tol: number): boolean {
  return below ? c.low <= level + tol : c.high >= level - tol;
}

/**
 * Was this close right? True when the price reached the level the trade was
 * closed at (its stop, or its target) after the entry and by the close. The
 * minute of the entry counts whole: in doubt, the close stands. Null when
 * the minutes do not reach back to the entry.
 */
export function closeWasReached(t: Trade, minutes: readonly Candle[]): boolean | null {
  if (!minutes.length || minutes[0].openTime > t.openedAt) return null;
  const stop = t.reason === "stop_loss";
  const level = stop ? t.stop : t.takeProfit;
  const below = stop === t.isLong;
  const tol = Math.abs(level) * 2e-5; // a rounding of the feed, not a move
  return minutes.some((c) => c.openTime + MINUTE > t.openedAt && c.openTime <= t.closedAt && reaches(c, level, below, tol));
}

export interface Outcome {
  reason: "stop_loss" | "take_profit" | ""; // "": neither yet, the position is still open
  price: number; // where it closes, before slippage
  at: number; // when: the end of the minute it happened in
  last: number; // the newest price
  high: number; // the extremes while it was open, and when
  low: number;
  highAt: number;
  lowAt: number;
}

/**
 * What the rules make of a position from its entry on, minute by minute, as
 * the bot's checks do: the minute of the entry counts only by its close (its
 * high and low may be from before the entry), every later minute whole. The
 * first minute that reaches the stop or the target closes it, the stop first
 * when one minute reached both; a stop fills at the stop, or at the open of a
 * later minute that opened beyond it. Null when the minutes do not reach back to the entry.
 */
export function replayFrom(p: { isLong: boolean; entry: number; stop: number; takeProfit: number; openedAt: number },
                           minutes: readonly Candle[], nowMs: number): Outcome | null {
  if (!minutes.length || minutes[0].openTime > p.openedAt) return null;
  const o: Outcome = { reason: "", price: 0, at: 0, last: p.entry, high: p.entry, low: p.entry, highAt: p.openedAt, lowAt: p.openedAt };
  for (const c of minutes) {
    if (c.openTime + MINUTE <= p.openedAt) continue; // before the entry
    const end = Math.min(c.openTime + MINUTE, nowMs);
    const first = c.openTime <= p.openedAt;
    const hi = first ? c.close : c.high;
    const lo = first ? c.close : c.low;
    o.last = c.close;
    if (hi > o.high) { o.high = hi; o.highAt = end; }
    if (lo < o.low) { o.low = lo; o.lowAt = end; }
    const stopHit = p.isLong ? lo <= p.stop : hi >= p.stop;
    const targetHit = p.isLong ? hi >= p.takeProfit : lo <= p.takeProfit;
    if (stopHit) {
      const from = first ? p.stop : c.open; // opened beyond the stop: filled there
      const price = p.isLong ? Math.min(p.stop, from) : Math.max(p.stop, from);
      return { ...o, reason: "stop_loss", price, at: end };
    }
    if (targetHit) return { ...o, reason: "take_profit", price: p.takeProfit, at: end };
  }
  return o;
}

/** The one-minute candles from 'from' to 'to', oldest first, read back from 'to' a page at a time. */
export async function minutesBetween(src: MarketSource, symbol: string, from: number, to: number, pages = 4): Promise<Candle[]> {
  const page = src.page ?? 5000;
  let out: Candle[] = [];
  let before = to;
  for (let i = 0; i < pages && before > from; i++) {
    const want = Math.max(1, Math.min(page, Math.ceil((before - from) / MINUTE) + 2));
    // An end in the future is refused (OANDA): the newest candles then.
    const got = (await src.candles(symbol, "1m", want, before > Date.now() - MINUTE ? undefined : before)).filter((c) => c.openTime < before);
    if (!got.length) break;
    out = [...got, ...out];
    if (got[0].openTime <= from || got.length < want) break;
    before = got[0].openTime;
  }
  return out;
}

const num = (x: number) => +x.toPrecision(8);

/**
 * Undo a wrong close on the account: the trade comes off the list and the
 * balance loses what the close added. Then the trade is closed again where
 * the replay closed it, or it is a position again. False when the account
 * refuses the result (it is then left as it was).
 */
export function undoClose(account: PaperAccount, t: Trade, o: Outcome): boolean {
  const s = account.state();
  const index = s.trades.findIndex((x) => x.id === t.id);
  if (index < 0) return false;
  const fee = s.settings.feePct / 100;
  const slip = s.settings.slippagePct / 100;
  const openFee = Math.max(0, t.fees - notionalOf(t.inverse, t.exit, t.quantity) * fee);
  s.balance -= t.pnl + openFee; // the close added its gross profit less its own fee
  s.trades.splice(index, 1);
  const story = { high: o.high, low: o.low, highAt: o.highAt, lowAt: o.lowAt };
  if (o.reason) {
    const exit = o.reason === "stop_loss" ? o.price * (t.isLong ? 1 - slip : 1 + slip) : o.price;
    const closeFee = notionalOf(t.inverse, exit, t.quantity) * fee;
    const value = moveValue(t.inverse, t.entry, exit, t.quantity);
    const gross = t.isLong ? value : -value;
    s.balance += gross - closeFee;
    const fixed = makeTrade({ ...t, ...story, exit, closedAt: o.at, reason: o.reason, fees: openFee + closeFee });
    if (exit > fixed.high) { fixed.high = exit; fixed.highAt = o.at; }
    if (exit < fixed.low) { fixed.low = exit; fixed.lowAt = o.at; }
    fixed.pnl = gross - fixed.fees;
    fixed.pnlPct = (fixed.pnl / notionalOf(t.inverse, t.entry, t.quantity)) * 100;
    s.trades.push(fixed);
    s.trades.sort((a, b) => a.closedAt - b.closedAt);
  } else {
    s.positions.push(makePosition({
      id: t.id, symbol: t.symbol, isLong: t.isLong, inverse: t.inverse, quantity: t.quantity, entry: t.entry,
      stop: t.stop, takeProfit: t.takeProfit, openedAt: t.openedAt, openFee, lastPrice: o.last, confidence: t.confidence,
      lead: t.lead, reasoning: t.reasoning, interval: t.interval, setup: t.setup, ...story,
    }));
  }
  return account.restore(s);
}

type Verdict = "right" | "corrected" | "later";

async function checkClose(src: MarketSource, account: PaperAccount, t: Trade, now: number): Promise<Verdict> {
  if (!(t.stop > 0) || !(t.takeProfit > 0)) return "right"; // no levels to replay: left as it is
  const around = await minutesBetween(src, t.symbol, t.openedAt - 2 * MINUTE, t.closedAt + MINUTE);
  const reached = closeWasReached(t, around);
  if (reached === null) return "later";
  if (reached) return "right";
  const minutes = await minutesBetween(src, t.symbol, t.openedAt - 2 * MINUTE, now + MINUTE, 6);
  const o = replayFrom(t, minutes, now);
  if (!o) return "later";
  // A newer position on that market and timeframe: one at a time (one per timeframe, lib/bot.ts).
  if (!o.reason && account.positions().some((p) => p.symbol === t.symbol && (p.interval === "" || t.interval === "" || p.interval === t.interval))) return "later";
  if (!undoClose(account, t, o)) return "later";
  const side = t.isLong ? "buy" : "sell";
  const was = t.reason === "stop_loss" ? `stopped out at ${num(t.exit)}` : `closed at its target ${num(t.exit)}`;
  const after = account.trades().find((x) => x.id === t.id);
  const then = !o.reason
    ? `It is open again with its stop ${num(t.stop)} and target ${num(t.takeProfit)}.`
    : `By the rules it ${o.reason === "take_profit" ? "reached its target" : "was stopped out"} later, at ${num(after?.exit ?? o.price)}: ${(after?.pnl ?? 0) >= 0 ? "+" : ""}${(after?.pnl ?? 0).toFixed(2)} USD.`;
  await log("trade", `Corrected: the ${displayName(t.symbol)} ${side} from ${num(t.entry)} was ${was} (${t.pnl >= 0 ? "+" : ""}${t.pnl.toFixed(2)} USD), but the price never got there after the entry: a check on a longer timeframe counted a candle from before the trade opened. ${then}`);
  return "corrected";
}

/**
 * Check the stop and target closes made before this ran first (a few per
 * run); true when the account changed (the caller saves it).
 */
export async function repairCloses(src: MarketSource, account: PaperAccount, now: number): Promise<boolean> {
  const saved = await getJson<RepairState | null>("bot:repair", null);
  if (saved?.version === REPAIR_VERSION && saved.done) return false;
  const state: RepairState = saved?.version === REPAIR_VERSION ? saved
    : { version: REPAIR_VERSION, until: now, done: false, checked: [], tries: {} };
  const markets = new Set(src.markets());
  const tries = state.tries;
  const due = account.trades()
    .filter((t) => (t.reason === "stop_loss" || t.reason === "take_profit") && t.closedAt >= REPAIR_FROM && t.closedAt <= state.until
                   && !state.checked.includes(t.id) && markets.has(t.symbol) && !editedOf(t.setup))
    .sort((a, b) => (tries[a.id] ?? 0) - (tries[b.id] ?? 0) || b.closedAt - a.closedAt);
  let changed = false;
  for (const t of due.slice(0, PER_RUN)) {
    let verdict: Verdict = "later";
    try {
      verdict = await checkClose(src, account, t, now);
    } catch {
      /* the prices could not be read: tried again on a later run */
    }
    if (verdict === "corrected") changed = true;
    if (verdict === "later" && (tries[t.id] = (tries[t.id] ?? 0) + 1) < MAX_TRIES) continue;
    state.checked.push(t.id);
    delete tries[t.id];
  }
  state.done = due.every((t) => state.checked.includes(t.id));
  await setJson("bot:repair", state);
  return changed;
}

// ---- trades taken off the history -----------------------------------------------

/**
 * Closed trades taken off the history, as if they had not been made: the
 * balance gives back what they made, or gets back what they lost. Returns
 * the trades removed; none when the account refuses the result (a balance
 * below zero) and it is then left as it was.
 */
export function dropTrades(account: PaperAccount, ids: readonly number[]): Trade[] {
  const s = account.state();
  const gone = s.trades.filter((t) => ids.includes(t.id));
  if (!gone.length) return [];
  s.trades = s.trades.filter((t) => !ids.includes(t.id));
  for (const t of gone) s.balance -= t.pnl;
  return account.restore(s) ? gone : [];
}

/** How the log names a trade taken off the history. */
export function removedText(t: Trade): string {
  const model = modelOfReasoning(t.reasoning);
  const pnl = `${t.pnl >= 0 ? "+" : "−"}${Math.abs(t.pnl).toFixed(2)} USD`;
  return `${displayName(t.symbol)}${t.interval ? ` ${t.interval}` : ""} ${t.isLong ? "BUY" : "SELL"}${model ? ` ${model}` : ""} `
    + `from ${num(t.entry)} to ${num(t.exit)} (${pnl})`;
}

// The trades you asked on 7 December 2026 to have taken off the history, as
// the list showed them: the market, the side, the entry, the exit and the
// P&L, all closed on 3 December. Each goes once, when exactly one trade
// matches it.
export interface Listed { symbol: string; isLong: boolean; entry: number; exit: number; pnl: number }
export const LISTED: readonly Listed[] = [
  { symbol: "USDCHF", isLong: true, entry: 0.84928, exit: 0.847997, pnl: -5.04 },
  { symbol: "NZDUSD", isLong: false, entry: 0.540012, exit: 0.5394, pnl: -2.88 },
  { symbol: "EURUSD", isLong: false, entry: 1.08124, exit: 1.08208, pnl: -9.23 },
];
const LISTED_FROM = Date.UTC(2026, 11, 2, 12), LISTED_TO = Date.UTC(2026, 11, 4, 12);
const shown = (a: number, b: number) => Math.abs(a - b) <= Math.abs(b) * 6e-6; // the list rounds the prices

/** The one trade a listed line names, or null (none, or more than one). */
export function tradeListed(trades: readonly Trade[], l: Listed): Trade | null {
  const found = trades.filter((t) => t.symbol === l.symbol && t.isLong === l.isLong && shown(t.entry, l.entry) && shown(t.exit, l.exit)
                                  && Math.abs(t.pnl - l.pnl) < 0.006 && t.closedAt >= LISTED_FROM && t.closedAt < LISTED_TO);
  return found.length === 1 ? found[0] : null;
}

/** Take the listed trades off the history, once; true when the account changed (the caller saves it). */
export async function removeListed(account: PaperAccount): Promise<boolean> {
  const state = await getJson<{ version: number; removed: number[]; runs: number; done: boolean } | null>("bot:removed", null);
  if (state?.version === 1 && state.done) return false;
  const st = state?.version === 1 ? state : { version: 1, removed: [], runs: 0, done: false };
  let changed = false;
  for (const [i, l] of LISTED.entries()) {
    if (st.removed.includes(i)) continue;
    const t = tradeListed(account.trades(), l);
    if (!t || !dropTrades(account, [t.id]).length) continue;
    st.removed.push(i);
    changed = true;
    await log("trade", `Removed from the history, as you asked: ${removedText(t)}. The balance is as if it had not been made.`);
  }
  st.runs += 1;
  st.done = st.removed.length === LISTED.length || st.runs >= 60;
  await setJson("bot:removed", st);
  return changed;
}
