// SPDX-License-Identifier: GPL-3.0-or-later
// The history of an MT5 account: its deals, as its MetaTrader 5 tells them
// (Deals in public/mt5/ApexForexBridge.mq5), made into closed trades and into
// the figures of the MT5 page. Every trade of the account counts, the bot's and
// the ones placed by hand. Nothing here reads or writes anything (mt5history.ts does).
import { isWin } from "./core/win";
import { csvField } from "./report";

// One deal, kept as a short list: ticket, time (ms, the broker's clock), type,
// entry, position, symbol, lots, price, profit, commission, swap, fee, stop
// loss, take profit, reason, placed by the bot (1 or 0), comment.
export type Deal = [ticket: string, ms: number, type: number, entry: number, position: string, symbol: string, lots: number, price: number, profit: number,
  commission: number, swap: number, fee: number, sl: number, tp: number, reason: number, bot: number, comment: string];

const BUY = 0, SELL = 1, BALANCE = 2, CREDIT = 3; // DEAL_TYPE_...
const IN = 0, INOUT = 2; // DEAL_ENTRY_...

const num = (v: string) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
export const cents = (v: number) => Math.round(v * 100) / 100 || 0;
const clip = (v: string, n: number) => v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, n);

// D|<ticket>|<time>|<type>|<entry>|<position>|<symbol>|<lots>|<price>|<profit>|<commission>|<swap>|<fee>|<sl>|<tp>|<reason>|<bot>|<comment>
export function readDeal(line: string): Deal | null {
  const f = line.split("|");
  if (f[0] !== "D" || f.length < 18 || !/^\d{1,20}$/.test(f[1]) || !(num(f[2]) > 0)) return null;
  return [f[1], num(f[2]), num(f[3]), num(f[4]), clip(f[5], 20), clip(f[6], 32), num(f[7]), num(f[8]), num(f[9]), num(f[10]), num(f[11]), num(f[12]), num(f[13]), num(f[14]), num(f[15]), f[16] === "1" ? 1 : 0, clip(f[17], 32)];
}

// What a deal did to the balance (or, one of credit, to the credit).
export const made = (d: Deal) => d[8] + d[9] + d[10] + d[11];

// By time, then by ticket (a number that can be longer than JavaScript counts exactly).
export const inOrder = (a: Deal, b: Deal) => a[1] - b[1] || a[0].length - b[0].length || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);

// ---- the broker's clock --------------------------------------------------------------------

// Summer time in New York: from the second Sunday of March to the first of November, 02:00.
function newYorkSummer(ms: number): boolean {
  const year = new Date(ms).getUTCFullYear();
  const sunday = (month: number, nth: number) => { const first = new Date(Date.UTC(year, month, 1)).getUTCDay(); return Date.UTC(year, month, 1 + ((7 - first) % 7) + 7 * (nth - 1)); };
  return ms >= sunday(2, 2) + 7 * 3_600_000 && ms < sunday(10, 1) + 6 * 3_600_000;
}

// Most brokers' days end with New York's (17:00 there is midnight), so their clock is 2
// hours ahead of GMT in winter and 3 in summer: a trade of July is told in July's time,
// also when it is read in December. Any other clock is taken to be as far ahead as now.
export function toUtc(aheadSeconds: number, now: number): (ms: number) => number {
  const ahead = aheadSeconds * 1000;
  if (ahead !== (newYorkSummer(now) ? 3 : 2) * 3_600_000) return (ms) => ms - ahead;
  return (ms) => ms - (newYorkSummer(ms - 7_200_000) ? 3 : 2) * 3_600_000;
}

// ---- closed trades ------------------------------------------------------------------------

export type CloseReason = "take_profit" | "stop_loss" | "break_even" | "trailing_stop" | "manual" | "program" | "stop_out" | "broker";
export interface Mt5Trade {
  id: string; // the position's number at the broker
  ref: number; // the website's trade number (0: not one of the bot's)
  model: string; // "7A"; "" when not known
  bot: boolean;
  symbol: string;
  side: "buy" | "sell";
  lots: number;
  open: number; // 0: opened before the history that is kept
  close: number;
  sl: number; // at the end
  tp: number;
  openedAt: number;
  closedAt: number;
  profit: number;
  costs: number; // commission, swap and fees
  net: number;
  reason: CloseReason;
  win: boolean;
  part: boolean; // the rest of it is still open
}

// Closed trades, the newest first.
export function tradesOf(deals: Deal[], utc: (ms: number) => number = (ms) => ms): Mt5Trade[] {
  const positions = new Map<string, Deal[]>();
  for (const d of deals) {
    if ((d[2] !== BUY && d[2] !== SELL) || !d[4] || d[4] === "0") continue;
    const list = positions.get(d[4]);
    if (list) list.push(d); else positions.set(d[4], [d]);
  }
  const out: Mt5Trade[] = [];
  for (const [id, list] of positions) {
    const ins = list.filter((d) => d[3] === IN || d[3] === INOUT), outs = list.filter((d) => d[3] !== IN);
    if (!outs.length) continue; // still open
    const first = ins[0], last = outs[outs.length - 1];
    const sum = (of: Deal[], what: (d: Deal) => number) => of.reduce((n, d) => n + what(d), 0);
    const lots = sum(outs, (d) => d[6]), had = sum(ins, (d) => d[6]);
    const mean = (of: Deal[], all: number) => (all > 0 ? sum(of, (d) => d[7] * d[6]) / all : 0);
    const side = (first ? first[2] === BUY : last[2] === SELL) ? "buy" : "sell";
    const profit = cents(sum(list, (d) => d[8])), costs = cents(sum(list, (d) => d[9] + d[10] + d[11]));
    const open = mean(ins, had), named = list.map((d) => /^Apex #(\d+)(?: M(\w+))?/.exec(d[16])).find(Boolean);
    const net = cents(profit + costs);
    const reason = why(last, side, open, net);
    out.push({
      id, ref: num(named?.[1] ?? ""), model: named?.[2] ?? "", bot: !!named || list.some((d) => d[15] === 1), symbol: last[5] || first?.[5] || "", side,
      lots: Math.round(lots * 1e4) / 1e4, open, close: mean(outs, lots), sl: last[12] || first?.[12] || 0, tp: last[13] || first?.[13] || 0,
      openedAt: first ? utc(first[1]) : 0, closedAt: utc(last[1]), profit, costs, net, reason, win: isWin({ pnl: net, reason }), part: had > 0 && lots < had - 1e-6,
    });
  }
  return out.sort((a, b) => b.closedAt - a.closedAt || (a.id < b.id ? 1 : -1));
}

// Why it closed. A stop at the entry is a break-even, one beyond it a trailing stop
// (as on the website); a stop beyond it that made nothing after costs counts as a break-even too.
function why(d: Deal, side: "buy" | "sell", open: number, net: number): CloseReason {
  switch (d[14]) {
    case 0: case 1: case 2: return "manual"; // the desktop, the phone, the web
    case 3: return "program";
    case 5: return "take_profit";
    case 6: return "stop_out";
    case 4: {
      const gained = side === "buy" ? d[12] - open : open - d[12];
      if (!(open > 0) || !(d[12] > 0) || gained < -open * 1e-6) return "stop_loss";
      return gained <= open * 1e-6 || net <= 0 ? "break_even" : "trailing_stop";
    }
    default: return "broker";
  }
}

// ---- the figures --------------------------------------------------------------------------

export interface Mt5Filter { since: number; market: string; by: "" | "bot" | "hand"; tz: number } // tz: minutes east of UTC
export interface Mt5Group { name: string; trades: number; wins: number; net: number }
export interface Mt5Stats {
  trades: number; wins: number; losses: number; winRate: number | null;
  net: number; growthPct: number | null; // the trades only: money paid in or out does not count
  grossProfit: number; grossLoss: number; profitFactor: number | null;
  expectancy: number | null; avgWin: number | null; avgLoss: number | null; best: number | null; worst: number | null;
  drawdown: number; drawdownPct: number | null; belowPct: number | null; // the largest; and how far below its peak it is after the last trade
  winStreak: number; lossStreak: number; holdMinutes: number | null; lots: number;
  buys: Mt5Group; sells: Mt5Group;
  commission: number; swap: number; fees: number;
  deposits: number; withdrawals: number; other: number; // what the broker added or took outside the trades
  firstAt: number; lastAt: number;
}
export interface Mt5Money { time: number; amount: number; kind: "deposit" | "withdrawal" | "credit" | "other"; text: string }
export interface Mt5Figures {
  stats: Mt5Stats;
  curve: { t: number; v: number }[]; // the balance; of some of the trades only (market, by): what they made together
  isBalance: boolean;
  steps: { by: "day" | "month"; list: Mt5Group[] }; // the oldest first
  markets: Mt5Group[];
  models: Mt5Group[];
  reasons: Mt5Group[];
  money: Mt5Money[]; // the newest first
  trades: Mt5Trade[]; // the newest first
}

const DAY = 86_400_000, POINTS = 1500;

function groups<K extends string>(trades: Mt5Trade[], name: (t: Mt5Trade) => K): Mt5Group[] {
  const all = new Map<string, Mt5Group>();
  for (const t of trades) {
    const key = name(t), g = all.get(key) ?? { name: key, trades: 0, wins: 0, net: 0 };
    g.trades++;
    if (t.win) g.wins++;
    g.net = cents(g.net + t.net);
    all.set(key, g);
  }
  return [...all.values()];
}

// 'before': the balance before the first deal that is kept (0: the whole history is).
export function figures(deals: Deal[], utc: (ms: number) => number, f: Mt5Filter, before = 0): Mt5Figures {
  const trades = tradesOf(deals, utc).filter((t) => t.closedAt >= f.since && (!f.market || t.symbol === f.market) && (!f.by || t.bot === (f.by === "bot")));
  const isBalance = !f.market && !f.by;
  const sums = { commission: 0, swap: 0, fees: 0, deposits: 0, withdrawals: 0, other: 0 };
  const money: Mt5Money[] = [], curve: { t: number; v: number }[] = [];
  let made = 0, peak = 0, drawdown = 0, index = 1, top = 1, drawdownPct = 0;
  // What the trades made, one after the other; 'on': the balance it was made on.
  const step = (gain: number, on: number) => {
    made += gain;
    peak = Math.max(peak, made);
    drawdown = Math.max(drawdown, peak - made);
    if (on > 0) index *= Math.max(0, on + gain) / on;
    top = Math.max(top, index);
    if (top > 0) drawdownPct = Math.max(drawdownPct, (1 - index / top) * 100);
  };
  let balance = before;
  for (const d of deals) {
    const time = utc(d[1]), amount = cents(d[8] + d[9] + d[10] + d[11]), late = time >= f.since;
    const credit = d[2] === CREDIT, traded = d[2] === BUY || d[2] === SELL;
    if (late && isBalance && !curve.length) curve.push({ t: Math.max(f.since, time - 60_000), v: cents(balance) });
    if (late && !traded && amount) {
      const kind = credit ? "credit" : d[2] !== BALANCE ? "other" : amount > 0 ? "deposit" : "withdrawal";
      money.push({ time, amount, kind, text: d[16] });
      if (kind === "deposit") sums.deposits += amount;
      else if (kind === "withdrawal") sums.withdrawals -= amount;
      else if (kind === "other") sums.other += amount;
    }
    if (credit || !amount) continue; // credit is lent, not part of the balance
    if (late && isBalance && d[2] !== BALANCE) step(amount, balance);
    balance += amount;
    if (late && isBalance) curve.push({ t: time, v: cents(balance) });
  }
  const old = [...trades].reverse();
  if (!isBalance && old.length) {
    curve.push({ t: old[0].closedAt - 60_000, v: 0 });
    for (const t of old) {
      step(t.net, 0);
      curve.push({ t: t.closedAt, v: cents(made) });
    }
  }
  const mine = new Set(trades.map((t) => t.id));
  for (const d of deals) {
    if ((d[2] !== BUY && d[2] !== SELL) || !mine.has(d[4])) continue;
    sums.commission += d[9]; sums.swap += d[10]; sums.fees += d[11];
  }

  const plus = trades.filter((t) => t.net > 0), minus = trades.filter((t) => t.net < 0);
  const total = (list: Mt5Trade[]) => cents(list.reduce((n, t) => n + t.net, 0));
  const grossProfit = total(plus), grossLoss = -total(minus) || 0, net = total(trades), wins = trades.filter((t) => t.win).length;
  let winStreak = 0, lossStreak = 0, run = 0;
  for (const t of old) {
    run = t.win ? Math.max(1, run + 1) : Math.min(-1, run - 1);
    winStreak = Math.max(winStreak, run);
    lossStreak = Math.max(lossStreak, -run);
  }
  const held = trades.filter((t) => t.openedAt > 0);
  const side = (name: "buy" | "sell") => groups(trades.filter((t) => t.side === name), () => name)[0] ?? { name, trades: 0, wins: 0, net: 0 };
  const local = (ms: number) => new Date(ms + f.tz * 60_000).toISOString();
  const by = old.length && old[old.length - 1].closedAt - old[0].closedAt > 92 * DAY ? "month" as const : "day" as const;
  const most = (list: Mt5Group[]) => list.sort((a, b) => b.trades - a.trades || (a.name < b.name ? -1 : 1));
  return {
    stats: {
      trades: trades.length, wins, losses: trades.length - wins, winRate: trades.length ? (wins / trades.length) * 100 : null,
      net, growthPct: isBalance && curve.length && index !== 1 ? (index - 1) * 100 : null,
      grossProfit, grossLoss, profitFactor: grossLoss > 0 ? grossProfit / grossLoss : null,
      expectancy: trades.length ? net / trades.length : null, avgWin: plus.length ? grossProfit / plus.length : null, avgLoss: minus.length ? -grossLoss / minus.length : null,
      best: trades.length ? Math.max(...trades.map((t) => t.net)) : null, worst: trades.length ? Math.min(...trades.map((t) => t.net)) : null,
      drawdown: cents(drawdown), drawdownPct: isBalance ? drawdownPct : null, belowPct: isBalance && top > 0 ? (1 - index / top) * 100 : null, winStreak, lossStreak,
      holdMinutes: held.length ? held.reduce((n, t) => n + t.closedAt - t.openedAt, 0) / held.length / 60_000 : null, lots: Math.round(trades.reduce((n, t) => n + t.lots, 0) * 100) / 100,
      buys: side("buy"), sells: side("sell"),
      commission: cents(sums.commission), swap: cents(sums.swap), fees: cents(sums.fees), deposits: cents(sums.deposits), withdrawals: cents(sums.withdrawals), other: cents(sums.other),
      firstAt: old[0]?.closedAt ?? 0, lastAt: trades[0]?.closedAt ?? 0,
    },
    curve: thin(curve), isBalance,
    steps: { by, list: groups(old, (t) => local(t.closedAt).slice(0, by === "day" ? 10 : 7)) },
    markets: most(groups(trades, (t) => t.symbol)), models: most(groups(trades.filter((t) => t.model), (t) => t.model)), reasons: most(groups(trades, (t) => t.reason)),
    money: money.reverse(), trades,
  };
}

// No more points than a screen shows; the first and the last stay, and of the others each stretch's lowest and highest.
export function thin(list: { t: number; v: number }[], points = POINTS): { t: number; v: number }[] {
  if (list.length <= points) return list;
  const out = [list[0]], size = (list.length - 2) / (points / 2 - 1);
  for (let i = 0; i < points / 2 - 1; i++) {
    const part = list.slice(1 + Math.floor(i * size), 1 + Math.floor((i + 1) * size));
    if (!part.length) continue;
    const low = part.reduce((a, b) => (b.v < a.v ? b : a)), high = part.reduce((a, b) => (b.v > a.v ? b : a));
    out.push(...(low === high ? [low] : low.t <= high.t && part.indexOf(low) < part.indexOf(high) ? [low, high] : [high, low]));
  }
  out.push(list[list.length - 1]);
  return out;
}

export const REASONS: Record<CloseReason, string> = {
  take_profit: "target", stop_loss: "stop", break_even: "break-even", trailing_stop: "trailing stop", manual: "by hand", program: "by the program", stop_out: "margin stop-out", broker: "by the broker",
};

// The closed trades as a table for Excel. The times are the reader's own.
export function tradesCsv(trades: Mt5Trade[], tz: number): string {
  const time = (ms: number) => (ms > 0 ? new Date(ms + tz * 60_000).toISOString().slice(0, 19).replace("T", " ") : "");
  const digits = (v: number) => Number(v.toFixed(8));
  const head = ["Position", "Opened", "Closed", "Market", "Side", "Lots", "Entry", "Exit", "Stop loss", "Take profit", "Closed by", "Placed by", "Website trade", "Model", "Profit", "Commission, swap and fees", "Net"];
  const rows = trades.map((t) => [t.id, time(t.openedAt), time(t.closedAt), t.symbol, t.side, t.lots, digits(t.open), digits(t.close), digits(t.sl), digits(t.tp), REASONS[t.reason], t.bot ? "bot" : "by hand", t.ref || "", t.model, t.profit, t.costs, t.net]);
  return `\ufeff${[head, ...rows].map((r) => r.map((v) => csvField(String(v))).join(",")).join("\r\n")}\r\n`;
}
