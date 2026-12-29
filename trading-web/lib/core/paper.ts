// SPDX-License-Identifier: GPL-3.0-or-later
//
// The paper account: orders are simulated against live prices, with fees and
// slippage, and no order ever leaves the computer. It is the "Execution
// Engine" behind the Paper Trading mode.
//
// The account works like a margin account at 1x: opening a position (long or
// short) reserves its value from the available balance; profit and loss are
// settled into the balance when the position closes.
//
// The website's one addition: PaperSettings.leverage (1: the above; N: a
// position reserves its value / N). The desktop application has none, and at
// 1 every number here is the desktop's.
//
// A faithful port of applications/trading/core/paper.{h,cpp}: same names,
// same defaults, same texts, same arithmetic in the same order. Times are
// epoch milliseconds. Plain data in and out (every object handed out is a
// copy), no I/O; the JSON form (toJSON/fromJSON) is the one the desktop
// application keeps in paper.json (TradingEngine::save/load).

import { stdMax, stdMin, usable } from "./cstd";
import { isWin } from "./win";

export interface PaperSettings {
  startingBalance: number; // 10000.0: quote currency (USDT)
  feePct: number; // 0.10: per side, of the order value
  slippagePct: number; // 0.02: market and stop orders fill this much worse than the price
  leverage: number; // 1.0: a position reserves its value / leverage (not in the C++ core, see above)
}

/** PaperSettings with the C++ default member values, overridden by `init`. */
export function makePaperSettings(init: Partial<PaperSettings> = {}): PaperSettings {
  return { startingBalance: 10000.0, feePct: 0.1, slippagePct: 0.02, leverage: 1.0, ...init };
}

// What a quantity of the base currency is worth, and what a price move earns,
// in the account's currency. Two kinds of market:
//  - linear: the price is in the account's currency (BTC/USDT on a USDT
//    account, EUR/USD on a dollar account). Value = price x quantity.
//  - inverse: the account's currency is the base, and the price is in
//    another currency (USD/CHF on a dollar account). The quantity is already
//    in the account's currency, and a profit in the quote currency is turned
//    back at the price it is taken at.
export function notionalOf(inverse: boolean, price: number, quantity: number): number {
  return inverse ? quantity : price * quantity;
}

/** For a long position; a short earns the opposite. */
export function moveValue(inverse: boolean, entry: number, price: number, quantity: number): number {
  return inverse ? ((price - entry) * quantity) / price : (price - entry) * quantity;
}

/** The UTC day of a time: ms / 86400000, truncated toward zero as C++ integer division is. */
export function dayNumber(ms: number): number {
  // Exact for every safe integer (a plain Math.trunc(ms / 86400000) can round
  // up across a day boundary for very large values).
  return (ms - (ms % 86400000)) / 86400000;
}

export interface Position {
  id: number;
  symbol: string;
  isLong: boolean; // default true
  inverse: boolean; // see notionalOf()
  quantity: number;
  entry: number; // fill price
  stop: number;
  takeProfit: number;
  openedAt: number; // ms since the epoch
  openFee: number;
  lastPrice: number; // most recent price seen, for unrealized profit
  confidence: number; // of the signal that opened it
  lead: string; // the analyst that led that signal
  reasoning: string;
  // The trade's story: the chart's timeframe it was opened on, what the
  // strategy saw (a JSON object, kept as text: the setup's levels and
  // times), and the highest and lowest price while it was open, with when.
  interval: string;
  setup: string;
  high: number;
  low: number;
  highAt: number;
  lowAt: number;
}

/** A Position with the C++ default member values, overridden by `init`. */
export function makePosition(init: Partial<Position> = {}): Position {
  return {
    id: 0,
    symbol: "",
    isLong: true,
    inverse: false,
    quantity: 0,
    entry: 0,
    stop: 0,
    takeProfit: 0,
    openedAt: 0,
    openFee: 0,
    lastPrice: 0,
    confidence: 0,
    lead: "",
    reasoning: "",
    interval: "",
    setup: "",
    high: 0,
    low: 0,
    highAt: 0,
    lowAt: 0,
    ...init,
  };
}

export type TradeReason = "take_profit" | "stop_loss" | "manual" | "signal_flip" | "risk_halt";

export interface Trade {
  id: number;
  symbol: string;
  isLong: boolean; // default true
  inverse: boolean;
  quantity: number;
  entry: number;
  exit: number;
  stop: number; // the position's stop and target when it closed (0: none)
  takeProfit: number;
  openedAt: number;
  closedAt: number;
  fees: number; // both sides
  pnl: number; // net of fees
  pnlPct: number; // pnl / the order's value * 100
  reason: string; // TradeReason: "take_profit" | "stop_loss" | "manual" | "signal_flip" | "risk_halt"
  confidence: number;
  lead: string;
  reasoning: string;
  interval: string; // as on the position (see Position)
  setup: string;
  high: number; // the highest and lowest price while it was open
  low: number;
  highAt: number;
  lowAt: number;
}

/** A Trade with the C++ default member values, overridden by `init`. */
export function makeTrade(init: Partial<Trade> = {}): Trade {
  return {
    id: 0,
    symbol: "",
    isLong: true,
    inverse: false,
    quantity: 0,
    entry: 0,
    exit: 0,
    stop: 0,
    takeProfit: 0,
    openedAt: 0,
    closedAt: 0,
    fees: 0,
    pnl: 0,
    pnlPct: 0,
    reason: "",
    confidence: 0,
    lead: "",
    reasoning: "",
    interval: "",
    setup: "",
    high: 0,
    low: 0,
    highAt: 0,
    lowAt: 0,
    ...init,
  };
}

export interface PaperStats {
  trades: number;
  wins: number;
  losses: number; // the others (win.ts isWin)
  winRatePct: number; // 0 with no trades
  totalPnl: number; // realized, net
  grossProfit: number;
  grossLoss: number; // positive number
  profitFactor: number; // grossProfit / grossLoss; 0 when there is no loss yet
  bestTrade: number;
  worstTrade: number;
  averageWin: number;
  averageLoss: number; // positive number
  maxDrawdownPct: number;
}

export interface OpenResult {
  ok: boolean;
  error: string;
  position: Position; // the opened position; a default one when !ok
}

/** Everything needed to continue after a restart (PaperAccount::State). */
export interface PaperState {
  settings: PaperSettings;
  balance: number;
  peakEquity: number;
  dayStartEquity: number;
  day: number;
  maxDrawdownPct: number;
  nextId: number; // default 1
  positions: Position[];
  trades: Trade[];
}

/** A PaperState with the C++ default member values, overridden by `init`. */
export function makePaperState(init: Partial<PaperState> = {}): PaperState {
  return {
    settings: makePaperSettings(),
    balance: 0,
    peakEquity: 0,
    dayStartEquity: 0,
    day: 0,
    maxDrawdownPct: 0,
    nextId: 1,
    positions: [],
    trades: [],
    ...init,
  };
}

function grossPnl(p: Position, price: number): number {
  const value = moveValue(p.inverse, p.entry, price, p.quantity);
  return p.isLong ? value : -value;
}

export class PaperAccount {
  private mSettings: PaperSettings = makePaperSettings();
  private mBalance = 0;
  private mPeakEquity = 0;
  private mDayStartEquity = 0;
  private mDay = 0;
  private mMaxDrawdownPct = 0;
  private mNextId = 1;
  private mPositions: Position[] = [];
  private mTrades: Trade[] = [];

  constructor(settings: PaperSettings = makePaperSettings()) {
    this.reset(settings);
  }

  settings(): PaperSettings {
    return { ...this.mSettings };
  }

  /** Fees and slippage of future orders; the balance is untouched. Negative or non-finite values are ignored. */
  setCosts(feePct: number, slippagePct: number): void {
    if (Number.isFinite(feePct) && feePct >= 0) this.mSettings.feePct = feePct;
    if (Number.isFinite(slippagePct) && slippagePct >= 0) this.mSettings.slippagePct = slippagePct;
  }

  /** The margin of every position, open ones too: its value / leverage. Below 1 or non-finite values are ignored. */
  setLeverage(leverage: number): void {
    if (Number.isFinite(leverage) && leverage >= 1) this.mSettings.leverage = leverage;
  }

  /** Start over with a fresh balance; positions and history are discarded. */
  reset(settings: PaperSettings): void {
    this.mSettings = { ...settings };
    if (!usable(this.mSettings.startingBalance)) this.mSettings.startingBalance = makePaperSettings().startingBalance;
    if (!(Number.isFinite(this.mSettings.leverage) && this.mSettings.leverage >= 1)) this.mSettings.leverage = 1.0;
    this.mBalance = this.mSettings.startingBalance;
    this.mPeakEquity = this.mBalance;
    this.mDayStartEquity = this.mBalance;
    this.mDay = 0;
    this.mMaxDrawdownPct = 0;
    this.mNextId = 1;
    this.mPositions = [];
    this.mTrades = [];
  }

  balance(): number {
    return this.mBalance;
  }

  marginInUse(): number {
    let margin = 0;
    for (const p of this.mPositions) margin += notionalOf(p.inverse, p.entry, p.quantity);
    return margin / this.mSettings.leverage; // at 1 (the desktop's): the positions' value
  }

  /** balance - margin, never below 0 */
  available(): number {
    return stdMax(0.0, this.mBalance - this.marginInUse());
  }

  /** At the last price seen for each position. */
  unrealized(): number {
    let total = 0;
    for (const p of this.mPositions) total += grossPnl(p, usable(p.lastPrice) ? p.lastPrice : p.entry);
    return total;
  }

  equity(): number {
    return this.mBalance + this.unrealized();
  }

  peakEquity(): number {
    return this.mPeakEquity;
  }

  dayStartEquity(): number {
    return this.mDayStartEquity;
  }

  /** Net profit of the trades closed on that UTC day (see dayNumber()). */
  realizedOn(day: number): number {
    let total = 0;
    for (const t of this.mTrades) {
      if (dayNumber(t.closedAt) === day) total += t.pnl;
    }
    return total;
  }

  static dayNumber(ms: number): number {
    return dayNumber(ms);
  }

  /** Copies of the open positions, oldest first. */
  positions(): Position[] {
    return this.mPositions.map((p) => ({ ...p }));
  }

  /** How many positions are open (positions().size() without the copies). */
  positionCount(): number {
    return this.mPositions.length;
  }

  /** Copies of the closed trades, oldest first. */
  trades(): Trade[] {
    return this.mTrades.map((t) => ({ ...t }));
  }

  /** How many trades were closed (trades().size() without the copies). */
  tradeCount(): number {
    return this.mTrades.length;
  }

  /** A copy of the position on 'symbol', or null (the C++ returns nullptr). */
  positionOn(symbol: string): Position | null {
    for (const p of this.mPositions) {
      if (p.symbol === symbol) return { ...p };
    }
    return null;
  }

  /** Close time of the last losing trade on 'symbol', 0 when there is none. */
  lastLossOn(symbol: string): number {
    for (let i = this.mTrades.length - 1; i >= 0; --i) {
      const t = this.mTrades[i];
      if (t.symbol === symbol && t.pnl < 0) return t.closedAt;
    }
    return 0;
  }

  stats(): PaperStats {
    const s: PaperStats = {
      trades: 0,
      wins: 0,
      losses: 0,
      winRatePct: 0,
      totalPnl: 0,
      grossProfit: 0,
      grossLoss: 0,
      profitFactor: 0,
      bestTrade: 0,
      worstTrade: 0,
      averageWin: 0,
      averageLoss: 0,
      maxDrawdownPct: this.mMaxDrawdownPct,
    };
    for (const t of this.mTrades) {
      ++s.trades;
      s.totalPnl += t.pnl;
      if (isWin(t)) {
        ++s.wins;
        s.grossProfit += t.pnl;
      } else {
        ++s.losses;
        s.grossLoss += -t.pnl;
      }
      s.bestTrade = s.trades === 1 ? t.pnl : stdMax(s.bestTrade, t.pnl);
      s.worstTrade = s.trades === 1 ? t.pnl : stdMin(s.worstTrade, t.pnl);
    }
    if (s.trades > 0) s.winRatePct = (100.0 * s.wins) / s.trades;
    if (s.wins > 0) s.averageWin = s.grossProfit / s.wins;
    if (s.losses > 0) s.averageLoss = s.grossLoss / s.losses;
    if (s.grossLoss > 0) s.profitFactor = s.grossProfit / s.grossLoss;
    return s;
  }

  /**
   * A market order at 'marketPrice'. Refused when the quantity or price is
   * not positive, the levels are on the wrong side of the fill price, a
   * position on the symbol exists, or the balance does not cover the order
   * value (its margin, with leverage) plus its fee.
   *
   * 'allowSameSymbol' is the website's own (the C++ has one position per
   * symbol): the bot never sets it for a trade it opens (one trade per chart,
   * lib/bot.ts); a closed trade added to the history afterwards may
   * lie beside a position opened since (lib/addtrade.ts).
   */
  open(
    symbol: string,
    isLong: boolean,
    quantity: number,
    marketPrice: number,
    stop: number,
    takeProfit: number,
    nowMs: number,
    confidence = 0,
    lead = "",
    reasoning = "",
    inverse = false,
    allowSameSymbol = false,
  ): OpenResult {
    const result: OpenResult = { ok: false, error: "", position: makePosition() };
    if (symbol === "" || !usable(quantity) || !usable(marketPrice)) {
      result.error = "The order has no usable symbol, quantity or price.";
      return result;
    }
    if (!allowSameSymbol && this.mPositions.some((p) => p.symbol === symbol)) {
      result.error = "There is already a position on " + symbol + ".";
      return result;
    }
    // A buy fills above the price, a sell below it.
    const slip = this.mSettings.slippagePct / 100.0;
    const fill = marketPrice * (isLong ? 1.0 + slip : 1.0 - slip);
    const levels =
      usable(stop) && usable(takeProfit) && (isLong ? stop < fill && takeProfit > fill : stop > fill && takeProfit < fill);
    if (!levels) {
      result.error = "The stop and target are not on the right sides of the fill price.";
      return result;
    }
    const notional = notionalOf(inverse, fill, quantity);
    const fee = (notional * this.mSettings.feePct) / 100.0;
    if (notional / this.mSettings.leverage + fee > this.available() + 1e-9) {
      result.error = "The balance does not cover this order.";
      return result;
    }

    const p = makePosition({
      id: this.mNextId++,
      symbol,
      isLong,
      inverse,
      quantity,
      entry: fill,
      stop,
      takeProfit,
      openedAt: nowMs,
      openFee: fee,
      lastPrice: marketPrice,
      high: fill,
      low: fill,
      highAt: nowMs,
      lowAt: nowMs,
      confidence,
      lead,
      reasoning,
    });
    this.mBalance -= fee;
    this.mPositions.push(p);
    this.mark(nowMs);
    result.ok = true;
    result.position = { ...p };
    return result;
  }

  private settle(index: number, fillPrice: number, nowMs: number, reason: string): Trade {
    const p = this.mPositions[index];
    this.mPositions.splice(index, 1);

    const closeFee = (notionalOf(p.inverse, fillPrice, p.quantity) * this.mSettings.feePct) / 100.0;
    const gross = grossPnl(p, fillPrice);
    this.mBalance += gross - closeFee;

    const t = makeTrade({
      id: p.id,
      symbol: p.symbol,
      isLong: p.isLong,
      inverse: p.inverse,
      quantity: p.quantity,
      entry: p.entry,
      exit: fillPrice,
      stop: p.stop,
      takeProfit: p.takeProfit,
      openedAt: p.openedAt,
      closedAt: nowMs,
      fees: p.openFee + closeFee,
      reason,
      confidence: p.confidence,
      lead: p.lead,
      reasoning: p.reasoning,
      interval: p.interval,
      setup: p.setup,
      high: p.high,
      low: p.low,
      highAt: p.highAt,
      lowAt: p.lowAt,
    });
    t.pnl = gross - t.fees; // the opening fee left the balance when the position opened
    t.pnlPct = (t.pnl / notionalOf(p.inverse, p.entry, p.quantity)) * 100.0;
    if (t.high <= 0 || fillPrice > t.high) {
      t.high = fillPrice;
      t.highAt = nowMs;
    }
    if (t.low <= 0 || fillPrice < t.low) {
      t.low = fillPrice;
      t.lowAt = nowMs;
    }
    this.mTrades.push(t);
    return { ...t };
  }

  /**
   * The timeframe and the strategy's setup (JSON text) of an open position,
   * kept with it and with its trade. False when there is none.
   */
  describe(positionId: number, interval: string, setup: string): boolean {
    for (const p of this.mPositions) {
      if (p.id === positionId) {
        p.interval = interval;
        p.setup = setup;
        return true;
      }
    }
    return false;
  }

  /** The price now of one position, for its unrealized result alone: its stop and target are not weighed. */
  reprice(positionId: number, last: number): void {
    const p = this.mPositions.find((x) => x.id === positionId);
    if (p && usable(last)) p.lastPrice = last;
  }

  /**
   * A new price for 'symbol': 'last' is the current price, 'high' and 'low'
   * the extremes since the previous update. Closes the position on the
   * symbol if its stop or target was reached, the stop first when both were
   * (the cautious assumption), and returns the trades this produced.
   */
  onPrice(symbol: string, last: number, high: number, low: number, nowMs: number): Trade[] {
    const closed: Trade[] = [];
    if (!usable(last)) return closed;
    if (!usable(high) || high < last) high = last;
    if (!usable(low) || low > last) low = last;

    const slip = this.mSettings.slippagePct / 100.0;
    for (let i = 0; i < this.mPositions.length; ++i) {
      const p = this.mPositions[i];
      if (p.symbol !== symbol) continue;
      p.lastPrice = last;
      if (p.high <= 0 || high > p.high) {
        p.high = high;
        p.highAt = nowMs;
      }
      if (p.low <= 0 || low < p.low) {
        p.low = low;
        p.lowAt = nowMs;
      }
      const stopHit = p.isLong ? low <= p.stop : high >= p.stop;
      const targetHit = p.isLong ? high >= p.takeProfit : low <= p.takeProfit;
      if (stopHit) {
        // A stop becomes a market order: it fills at the stop or, when
        // the price has already gone past it, at the price, and then
        // slips further.
        const trigger = p.isLong ? stdMin(p.stop, last) : stdMax(p.stop, last);
        const fill = trigger * (p.isLong ? 1.0 - slip : 1.0 + slip);
        closed.push(this.settle(i, fill, nowMs, "stop_loss"));
      } else if (targetHit) {
        // A target is a resting limit order: it fills at its price.
        closed.push(this.settle(i, p.takeProfit, nowMs, "take_profit"));
      }
      break; // one position per symbol
    }
    this.mark(nowMs);
    return closed;
  }

  /**
   * The website's own (not in the C++): onPrice() for one position, by id.
   * Two positions can share a market (one per timeframe, from before the bot
   * kept to one trade per chart); each is
   * followed from its own entry, so a minute from before one of them opened
   * never reaches it, and onPrice()'s one-position-per-symbol stop does not
   * leave the second unchecked. The same rules as onPrice().
   */
  onPriceFor(positionId: number, last: number, high: number, low: number, nowMs: number): Trade[] {
    const closed: Trade[] = [];
    if (!usable(last)) return closed;
    if (!usable(high) || high < last) high = last;
    if (!usable(low) || low > last) low = last;

    const slip = this.mSettings.slippagePct / 100.0;
    for (let i = 0; i < this.mPositions.length; ++i) {
      const p = this.mPositions[i];
      if (p.id !== positionId) continue;
      p.lastPrice = last;
      if (p.high <= 0 || high > p.high) {
        p.high = high;
        p.highAt = nowMs;
      }
      if (p.low <= 0 || low < p.low) {
        p.low = low;
        p.lowAt = nowMs;
      }
      const stopHit = p.isLong ? low <= p.stop : high >= p.stop;
      const targetHit = p.isLong ? high >= p.takeProfit : low <= p.takeProfit;
      if (stopHit) {
        const trigger = p.isLong ? stdMin(p.stop, last) : stdMax(p.stop, last);
        const fill = trigger * (p.isLong ? 1.0 - slip : 1.0 + slip);
        closed.push(this.settle(i, fill, nowMs, "stop_loss"));
      } else if (targetHit) {
        closed.push(this.settle(i, p.takeProfit, nowMs, "take_profit"));
      }
      break;
    }
    this.mark(nowMs);
    return closed;
  }

  /**
   * Close at the market. Null when no such position exists or the price is
   * not usable (the C++ returns false); otherwise the closed trade (the
   * C++'s out-parameter).
   */
  close(positionId: number, marketPrice: number, nowMs: number, reason: string): Trade | null {
    if (!usable(marketPrice)) return null;
    const slip = this.mSettings.slippagePct / 100.0;
    for (let i = 0; i < this.mPositions.length; ++i) {
      if (this.mPositions[i].id !== positionId) continue;
      const isLong = this.mPositions[i].isLong;
      const t = this.settle(i, marketPrice * (isLong ? 1.0 - slip : 1.0 + slip), nowMs, reason);
      this.mark(nowMs);
      return t;
    }
    return null;
  }

  /** Roll the day and track the equity peak and the deepest drawdown. Call after prices change. */
  mark(nowMs: number): void {
    const value = this.equity();
    const today = dayNumber(nowMs);
    if (today !== this.mDay) {
      this.mDay = today;
      this.mDayStartEquity = value;
    }
    if (value > this.mPeakEquity) this.mPeakEquity = value;
    if (this.mPeakEquity > 0)
      this.mMaxDrawdownPct = stdMax(this.mMaxDrawdownPct, ((this.mPeakEquity - value) / this.mPeakEquity) * 100.0);
  }

  /** Everything needed to continue after a restart (a deep copy). */
  state(): PaperState {
    return {
      settings: { ...this.mSettings },
      balance: this.mBalance,
      peakEquity: this.mPeakEquity,
      dayStartEquity: this.mDayStartEquity,
      day: this.mDay,
      maxDrawdownPct: this.mMaxDrawdownPct,
      nextId: this.mNextId,
      positions: this.mPositions.map((p) => ({ ...p })),
      trades: this.mTrades.map((t) => ({ ...t })),
    };
  }

  /**
   * False (and the account is left as it was) when the state is not sane:
   * a negative or non-finite balance, or a position without quantity.
   */
  restore(s: PaperState): boolean {
    if (!Number.isFinite(s.balance) || s.balance < 0 || !usable(s.settings.startingBalance)) return false;
    let highestId = 0;
    for (const p of s.positions) {
      if (p.symbol === "" || !usable(p.quantity) || !usable(p.entry) || !usable(p.stop) || !usable(p.takeProfit))
        return false;
      highestId = stdMax(highestId, p.id);
    }
    for (const t of s.trades) {
      if (!Number.isFinite(t.pnl)) return false;
      highestId = stdMax(highestId, t.id);
    }
    this.mSettings = { ...s.settings };
    if (!(Number.isFinite(this.mSettings.leverage) && this.mSettings.leverage >= 1)) this.mSettings.leverage = 1.0;
    this.mBalance = s.balance;
    this.mPositions = s.positions.map((p) => ({ ...p }));
    this.mTrades = s.trades.map((t) => ({ ...t }));
    this.mPeakEquity = usable(s.peakEquity) ? stdMax(s.peakEquity, this.equity()) : this.equity();
    this.mDayStartEquity = usable(s.dayStartEquity) ? s.dayStartEquity : this.equity();
    this.mDay = s.day;
    this.mMaxDrawdownPct = Number.isFinite(s.maxDrawdownPct) ? stdMax(0.0, s.maxDrawdownPct) : 0;
    // Never hand out an id twice, whatever the file said.
    this.mNextId = stdMax(s.nextId, highestId + 1);
    return true;
  }

  // ---- JSON ----------------------------------------------------------------------

  /** The account as paper.json keeps it (see paperStateToJson()); JSON.stringify(account) uses it. */
  toJSON(): PaperAccountJson {
    return paperStateToJson(this.state());
  }

  /**
   * Restore from paper.json (an object or its text). False, and the account
   * is left as it was, when the text is not JSON, the root is not a
   * non-empty object, or restore() refuses the state. 'costs' overrides the
   * fee and slippage kept in the file, as the desktop application takes them
   * from its settings.
   */
  restoreJSON(json: unknown, costs?: Partial<Pick<PaperSettings, "feePct" | "slippagePct">>): boolean {
    const state = paperStateFromJson(json, costs);
    return state !== null && this.restore(state);
  }

  /** A new account restored from paper.json, or null when restoreJSON() would refuse it. */
  static fromJSON(json: unknown, costs?: Partial<Pick<PaperSettings, "feePct" | "slippagePct">>): PaperAccount | null {
    const account = new PaperAccount();
    return account.restoreJSON(json, costs) ? account : null;
  }
}

/**
 * What TradingEngine::resumeTrading() does to the account when the user
 * resumes after the drawdown halt: the peak starts again from the equity now
 * (otherwise the limit would halt trading again on the very next price).
 * The halt flag itself is the caller's (AccountView.halted). Returns
 * restore()'s answer: false, and nothing changes, when the balance went
 * below zero (a short or an inverse position that gapped far past its stop),
 * exactly as in the desktop application.
 */
export function restartPeak(account: PaperAccount): boolean {
  const state = account.state();
  state.peakEquity = account.equity();
  return account.restore(state);
}

// ---- JSON: the desktop application's paper.json --------------------------------------
//
// TradingEngine::save()/load() in tradingengine.cpp, field for field and key
// for key, so a paper.json written by either can be read by the other. Two
// additions, both ignored by the desktop application: settings.fee_pct and
// settings.slippage_pct (the desktop takes the costs from its settings on
// load; here they come from the file unless 'costs' is given). The engine's
// own keys (halted, equity_curve, sbt_handled, sbt_placed) are not the
// account's: a caller adds them next to these and reads them back itself.
// Reading is as lenient as Qt's: a missing or mistyped value takes the
// default Qt's toDouble()/toInteger()/toBool()/toString() would give.

export const PAPER_JSON_VERSION = 1;
/** TradingEngine's kMaxStoredTrades: save() keeps only the newest 2000 trades. */
export const MAX_STORED_TRADES = 2000;

export interface PositionJson {
  inverse: boolean;
  id: number;
  symbol: string;
  long: boolean;
  quantity: number;
  entry: number;
  stop: number;
  take_profit: number;
  opened_at: number;
  open_fee: number;
  last_price: number;
  confidence: number;
  lead: string;
  reasoning: string;
  interval: string;
  setup: string;
  high: number;
  low: number;
  high_at: number;
  low_at: number;
}

export interface TradeJson {
  inverse: boolean;
  id: number;
  symbol: string;
  long: boolean;
  quantity: number;
  entry: number;
  exit: number;
  stop: number;
  take_profit: number;
  opened_at: number;
  closed_at: number;
  fees: number;
  pnl: number;
  pnl_pct: number;
  reason: string;
  confidence: number;
  lead: string;
  reasoning: string;
  interval: string;
  setup: string;
  high: number;
  low: number;
  high_at: number;
  low_at: number;
}

export interface PaperAccountJson {
  version: number;
  settings: { starting_balance: number; fee_pct: number; slippage_pct: number };
  balance: number;
  peak_equity: number;
  day_start_equity: number;
  day: number;
  max_drawdown_pct: number;
  next_id: number;
  positions: PositionJson[];
  trades: TradeJson[];
}

export function positionToJson(p: Position): PositionJson {
  return {
    inverse: p.inverse,
    id: p.id,
    symbol: p.symbol,
    long: p.isLong,
    quantity: p.quantity,
    entry: p.entry,
    stop: p.stop,
    take_profit: p.takeProfit,
    opened_at: p.openedAt,
    open_fee: p.openFee,
    last_price: p.lastPrice,
    confidence: p.confidence,
    lead: p.lead,
    reasoning: p.reasoning,
    interval: p.interval,
    setup: p.setup,
    high: p.high,
    low: p.low,
    high_at: p.highAt,
    low_at: p.lowAt,
  };
}

export function tradeToJson(t: Trade): TradeJson {
  return {
    inverse: t.inverse,
    id: t.id,
    symbol: t.symbol,
    long: t.isLong,
    quantity: t.quantity,
    entry: t.entry,
    exit: t.exit,
    stop: t.stop,
    take_profit: t.takeProfit,
    opened_at: t.openedAt,
    closed_at: t.closedAt,
    fees: t.fees,
    pnl: t.pnl,
    pnl_pct: t.pnlPct,
    reason: t.reason,
    confidence: t.confidence,
    lead: t.lead,
    reasoning: t.reasoning,
    interval: t.interval,
    setup: t.setup,
    high: t.high,
    low: t.low,
    high_at: t.highAt,
    low_at: t.lowAt,
  };
}

/**
 * The state as paper.json keeps it. With 'maxTrades' only the newest that
 * many trades are written, as the desktop's save() does with
 * MAX_STORED_TRADES; by default every trade is.
 */
export function paperStateToJson(state: PaperState, maxTrades = Infinity): PaperAccountJson {
  const first = state.trades.length > maxTrades ? state.trades.length - maxTrades : 0;
  return {
    version: PAPER_JSON_VERSION,
    settings: {
      starting_balance: state.settings.startingBalance,
      fee_pct: state.settings.feePct,
      slippage_pct: state.settings.slippagePct,
    },
    balance: state.balance,
    peak_equity: state.peakEquity,
    day_start_equity: state.dayStartEquity,
    day: state.day,
    max_drawdown_pct: state.maxDrawdownPct,
    next_id: state.nextId,
    positions: state.positions.map(positionToJson),
    trades: state.trades.slice(first).map(tradeToJson),
  };
}

type JsonObject = Record<string, unknown>;

function isObject(v: unknown): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
// QJsonValue::toDouble(default)
function jsonDouble(o: JsonObject, key: string, fallback = 0): number {
  const v = o[key];
  return typeof v === "number" ? v : fallback;
}
// QJsonValue::toInteger(default): a whole number, otherwise the default
function jsonInteger(o: JsonObject, key: string, fallback = 0): number {
  const v = o[key];
  return typeof v === "number" && Number.isInteger(v) ? v : fallback;
}
// QJsonValue::toBool(default)
function jsonBool(o: JsonObject, key: string, fallback: boolean): boolean {
  const v = o[key];
  return typeof v === "boolean" ? v : fallback;
}
// QJsonValue::toString()
function jsonString(o: JsonObject, key: string): string {
  const v = o[key];
  return typeof v === "string" ? v : "";
}
// QJsonValue::toObject()
function jsonObject(v: unknown): JsonObject {
  return isObject(v) ? v : {};
}
// QJsonValue::toArray()
function jsonArray(o: JsonObject, key: string): unknown[] {
  const v = o[key];
  return Array.isArray(v) ? v : [];
}

/** positionFrom() of tradingengine.cpp. */
export function positionFromJson(json: unknown): Position {
  const o = jsonObject(json);
  return makePosition({
    id: jsonInteger(o, "id"),
    symbol: jsonString(o, "symbol"),
    isLong: jsonBool(o, "long", true),
    inverse: jsonBool(o, "inverse", false),
    quantity: jsonDouble(o, "quantity"),
    entry: jsonDouble(o, "entry"),
    stop: jsonDouble(o, "stop"),
    takeProfit: jsonDouble(o, "take_profit"),
    openedAt: jsonInteger(o, "opened_at"),
    openFee: jsonDouble(o, "open_fee"),
    lastPrice: jsonDouble(o, "last_price"),
    confidence: jsonDouble(o, "confidence"),
    lead: jsonString(o, "lead"),
    reasoning: jsonString(o, "reasoning"),
    interval: jsonString(o, "interval"),
    setup: jsonString(o, "setup"),
    high: jsonDouble(o, "high"),
    low: jsonDouble(o, "low"),
    highAt: jsonInteger(o, "high_at"),
    lowAt: jsonInteger(o, "low_at"),
  });
}

/** tradeFrom() of tradingengine.cpp. */
export function tradeFromJson(json: unknown): Trade {
  const o = jsonObject(json);
  return makeTrade({
    inverse: jsonBool(o, "inverse", false),
    id: jsonInteger(o, "id"),
    symbol: jsonString(o, "symbol"),
    isLong: jsonBool(o, "long", true),
    quantity: jsonDouble(o, "quantity"),
    entry: jsonDouble(o, "entry"),
    exit: jsonDouble(o, "exit"),
    stop: jsonDouble(o, "stop"),
    takeProfit: jsonDouble(o, "take_profit"),
    openedAt: jsonInteger(o, "opened_at"),
    closedAt: jsonInteger(o, "closed_at"),
    fees: jsonDouble(o, "fees"),
    pnl: jsonDouble(o, "pnl"),
    pnlPct: jsonDouble(o, "pnl_pct"),
    reason: jsonString(o, "reason"),
    confidence: jsonDouble(o, "confidence"),
    lead: jsonString(o, "lead"),
    reasoning: jsonString(o, "reasoning"),
    interval: jsonString(o, "interval"),
    setup: jsonString(o, "setup"),
    high: jsonDouble(o, "high"),
    low: jsonDouble(o, "low"),
    highAt: jsonInteger(o, "high_at"),
    lowAt: jsonInteger(o, "low_at"),
  });
}

/**
 * The state of a paper.json (an object or its text), read as the desktop's
 * load() reads it; null when the text is not JSON or the root is not a
 * non-empty object. Whether the state is sane is restore()'s to decide.
 */
export function paperStateFromJson(
  json: unknown,
  costs?: Partial<Pick<PaperSettings, "feePct" | "slippagePct">>,
): PaperState | null {
  let root: unknown = json;
  if (typeof json === "string") {
    try {
      root = JSON.parse(json);
    } catch {
      return null;
    }
  }
  if (!isObject(root) || Object.keys(root).length === 0) return null;
  const settings = jsonObject(root["settings"]);
  const defaults = makePaperSettings();
  return {
    settings: {
      startingBalance: jsonDouble(settings, "starting_balance"),
      feePct: costs?.feePct ?? jsonDouble(settings, "fee_pct", defaults.feePct),
      slippagePct: costs?.slippagePct ?? jsonDouble(settings, "slippage_pct", defaults.slippagePct),
      leverage: defaults.leverage, // not in the file: the caller's (setLeverage)
    },
    balance: jsonDouble(root, "balance", -1),
    peakEquity: jsonDouble(root, "peak_equity"),
    dayStartEquity: jsonDouble(root, "day_start_equity"),
    day: jsonInteger(root, "day"),
    maxDrawdownPct: jsonDouble(root, "max_drawdown_pct"),
    nextId: jsonInteger(root, "next_id", 1),
    positions: jsonArray(root, "positions").map(positionFromJson),
    trades: jsonArray(root, "trades").map(tradeFromJson),
  };
}
