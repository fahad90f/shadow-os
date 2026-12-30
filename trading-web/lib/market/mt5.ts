// SPDX-License-Identifier: GPL-3.0-or-later
// The candles of the accounts' own broker, as its MetaTrader 5 shows them.
//
// One of the MT5s on the Windows VPS (lib/mt5host.ts) sends them: the first
// account whose login is at the broker below. This site asks for what it lacks
// (candleLine(), a line in the file that MT5's EA reads every second), and the
// EA writes the answer behind its status (Candles() in the .mq5), which the VPS
// brings here every 2 seconds (takeCandles()). Only the markets and timeframes
// somebody looks at are asked for: first the newest candles, then the older
// ones behind them. They live in this server's memory; after a restart they are
// asked for again.
//
// Prices of another service are never mixed in. While the VPS is silent there
// are no new candles, and who reads them is told so.
import { brokerById } from "../mt5brokers";
import { OANDA_MARKETS } from "./oanda";
import { cleanCandles, INTERVALS, intervalMs, MarketError, type Candle, type MarketSource } from "./types";

const BROKER = brokerById("icmarkets")!;
export const MT5_LABEL = `${BROKER.name} (MT5)`;

const FIRST = 1000; // candles asked for first: a chart's page
const MORE = 3000; // older ones asked for at a time
const DEPTH = 8000; // kept of a market and timeframe (lib/history.ts reads up to 7,000)
const DEEPEST = 40_000; // when a chart is scrolled further back
const SERIES_MOST = 60; // markets times timeframes at once
const UNWANTED_MS = 30 * 60_000; // nobody looked for this long: no longer asked for
const SILENT_MS = 45_000; // an MT5 silent for this long sends nothing any more
const WAIT_MS = 25_000; // a reader waits this long for candles that are on their way
const NO_OLDER = 8; // so many answers without an older candle: the broker has none

interface Series {
  symbol: string;
  interval: string;
  bars: Candle[]; // oldest first
  depth: number;
  wanted: number; // when somebody last looked
  at: number; // when its newest candles last came
  absent: number; // when the EA said the broker has no such market (0: it has)
  bare: number; // answers in a row that brought no older candle
}
interface Feed {
  user: string;
  server: string;
  alive: number; // when its MT5 was last connected
  steady: number; // seconds it had been connected by then
  wrong: string; // why its candles cannot be used
}
interface World { feed: Feed | null; series: Map<string, Series> }
const world: World = ((globalThis as { __mt5candles?: World }).__mt5candles ??= { feed: null, series: new Map() });

export function forgetMt5Candles(): void {
  Object.assign(world, { feed: null, series: new Map() });
}

// ---- the broker's clock ----------------------------------------------------------------
//
// An MT5 names its candles by the broker's own clock. This broker's day ends when
// New York's trading day does (17:00 there), so its clock is 7 hours ahead of New
// York all year: GMT+2, and GMT+3 while New York has its summer time.

const HOUR = 3_600_000;
const summers = new Map<number, [number, number]>();

// New York's summer time: from the second Sunday of March to the first of November, at 2:00 in the night.
function newYorkSummer(utc: number): boolean {
  const year = new Date(utc).getUTCFullYear();
  let s = summers.get(year);
  if (!s) {
    const sunday = (month: number, nth: number) => Date.UTC(year, month, 1 + ((7 - new Date(Date.UTC(year, month, 1)).getUTCDay()) % 7) + 7 * (nth - 1));
    summers.set(year, s = [sunday(2, 2) + 7 * HOUR, sunday(10, 1) + 6 * HOUR]);
  }
  return utc >= s[0] && utc < s[1];
}
export const clockAhead = (utc: number) => (newYorkSummer(utc) ? 3 : 2) * HOUR;
// A time of the broker's clock, in seconds as MT5 gives it, and back.
export const brokerTime = (utc: number) => (utc + clockAhead(utc)) / 1000;
export const utcOf = (seconds: number) => seconds * 1000 - (newYorkSummer(seconds * 1000 - 3 * HOUR) ? 3 : 2) * HOUR;

// ---- which MT5 sends them ----------------------------------------------------------------

// Is this account's MT5 the one that sends the candles? 'connected': it is signed in and has prices now;
// 'said': when it last said so (the VPS can bring a file its EA no longer writes).
export function feedsCandles(user: string, server: string, connected: boolean, now = Date.now(), said = now): boolean {
  const f = world.feed;
  if (f && f.user === user && f.server === server) {
    if (connected) f.alive = said;
    return true;
  }
  if (!connected || !BROKER.server.test(server) || (f && now - f.alive <= SILENT_MS && f.user !== user)) return false;
  if (f && f.server !== server) world.series.clear(); // another server's prices can differ: never joined to these
  world.feed = { user, server, alive: said, steady: 0, wrong: "" };
  return true;
}

// Null: no MT5 at this broker has been connected since this server started.
export function mt5Feed(now = Date.now()): { label: string; server: string; at: number; silent: boolean } | null {
  const f = world.feed;
  return f && { label: MT5_LABEL, server: f.server, at: f.alive, silent: now - f.alive > SILENT_MS };
}

// ---- what is asked for -----------------------------------------------------------------------

function wanted(symbol: string, interval: string, now: number): Series {
  const key = `${symbol}:${interval}`;
  let s = world.series.get(key);
  if (!s) world.series.set(key, s = { symbol, interval, bars: [], depth: DEPTH, wanted: now, at: 0, absent: 0, bare: 0 });
  s.wanted = now;
  return s;
}

// The question to the EA, "" when nothing is wanted:
// C|<market>:<minutes>:<from>:<before>:<count>,…  (times by the broker's clock)
//   from: the candles from that one on, the forming one with them (0: the newest <count>)
//   before: also the <count> candles before that one (0: none)
export function candleLine(now = Date.now()): string {
  const f = world.feed;
  const list = [...world.series.values()].sort((a, b) => b.wanted - a.wanted);
  for (const s of list.splice(SERIES_MOST)) world.series.delete(`${s.symbol}:${s.interval}`);
  const asks: string[] = [];
  for (const s of list) {
    if (now - s.wanted > UNWANTED_MS) { world.series.delete(`${s.symbol}:${s.interval}`); continue; }
    if (s.absent && now - s.absent < 600_000) continue;
    const name = `${s.symbol}:${intervalMs(s.interval) / 60_000}`, n = s.bars.length;
    if (!n) { asks.push(`${name}:0:0:${FIRST}`); continue; }
    // The last few again each time. More after a break: an MT5 that comes back fills in what it missed.
    const again = (f?.steady ?? 0) < 180 || now - s.at > 20_000 ? 60 : 3;
    const older = n < s.depth && s.bare < NO_OLDER;
    asks.push(`${name}:${brokerTime(s.bars[Math.max(0, n - 1 - again)].openTime)}:${older ? brokerTime(s.bars[0].openTime) : 0}:${older ? Math.min(MORE, s.depth - n) : 0}`);
  }
  return f && asks.length ? `C|${asks.join(",")}\n` : "";
}

// ---- what comes -------------------------------------------------------------------------------

// <candles since the one before>,<open>,<high>,<low>,<close>,<volume>;…  in points: the open from the close
// before it, the others from the open. Null: not such a text.
function readBars(first: number, step: number, digits: number, text: string): Candle[] | null {
  const scale = 10 ** digits, out: Candle[] = [];
  let time = first, close = 0;
  for (const one of text.split(";")) {
    const p = one.split(",").map(Number);
    if (p.length !== 6 || !p.every(Number.isInteger)) return null;
    time += p[0] * step;
    const open = close + p[1];
    close = open + p[4];
    out.push({ openTime: utcOf(time), open: open / scale, high: (open + p[2]) / scale, low: (open - p[3]) / scale, close: close / scale, volume: p[5], closed: true });
  }
  return cleanCandles(out);
}

// The first of 'bars' that opened at 'time' or later.
function from(bars: readonly Candle[], time: number): number {
  let lo = 0, hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].openTime < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// What the EA wrote behind its status (Candles() in the .mq5):
// F|<the broker's time>|<seconds its clock is ahead of GMT>|<seconds connected>
// B|<market>|<minutes>|<digits>|<n, o or x>|<before>|<the first one's time>|<the candles>
//   n: the newest ones, the forming one last; o: the ones before <before>; x: the broker has no such market
export function takeCandles(text: string, now = Date.now()): void {
  const f = world.feed;
  let clock = 0; // when the EA read them
  for (const line of text.split("\n")) {
    const p = line.trimEnd().split("|");
    if (p[0] === "F" && f) {
      const ahead = Number(p[2]) * 1000;
      f.steady = Number(p[3]) || 0;
      f.wrong = ahead === clockAhead(now) ? "" : `The broker's clock is ${ahead / HOUR} hours ahead of GMT, not ${clockAhead(now) / HOUR}: its candles cannot be put on this chart's time.`;
      clock = f.wrong ? 0 : utcOf(Number(p[1]));
    }
    if (p[0] !== "B" || !clock || p.length < 8) continue;
    const interval = INTERVALS.find((i) => intervalMs(i) === Number(p[2]) * 60_000);
    const s = interval && world.series.get(`${p[1]}:${interval}`);
    if (!s) continue;
    if (p[4] === "x") { s.absent = now; continue; }
    s.absent = 0;
    const step = intervalMs(s.interval);
    const bars = p[7] ? readBars(Number(p[6]), step / 1000, Number(p[3]), p[7]) : [];
    if (!bars) continue;
    if (p[4] === "o") {
      // For an oldest candle that is no longer the oldest: what is needed now is asked for again.
      if (!s.bars.length || Number(p[5]) !== brokerTime(s.bars[0].openTime)) continue;
      const older = bars.slice(0, from(bars, s.bars[0].openTime));
      s.bare = older.length ? 0 : s.bare + 1;
      if (older.length) s.bars = [...older, ...s.bars];
    } else if (p[4] === "n" && bars.length) {
      // Final when its time was over by a moment: the last price may still have been on its way.
      const last = bars[bars.length - 1];
      last.closed = clock >= last.openTime + step + 2000;
      s.at = now;
      if (s.bars.length && bars[0].openTime <= s.bars[s.bars.length - 1].openTime) s.bars = [...s.bars.slice(0, from(s.bars, bars[0].openTime)), ...bars];
      else { s.bars = bars; s.bare = 0; } // the first ones, or some are missing in between: read again from here back
      if (s.bars.length > s.depth + 2000) s.bars = s.bars.slice(-s.depth);
    }
  }
}

// ---- the price source ---------------------------------------------------------------------------

const time = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;

// The candles, waiting a while for those that are on their way.
async function read(symbol: string, interval: string, count: number, before: number, show: boolean): Promise<Candle[]> {
  if (!OANDA_MARKETS.includes(symbol) || !(INTERVALS as readonly string[]).includes(interval)) throw new MarketError(`${MT5_LABEL} does not offer ${symbol} ${interval} here.`, "unlisted");
  const until = Date.now() + WAIT_MS;
  for (;;) {
    const now = Date.now(), feed = mt5Feed(now);
    if (!feed) throw new MarketError(`No MetaTrader 5 at ${BROKER.name} is connected on the Windows VPS.`);
    if (world.feed!.wrong) throw new MarketError(world.feed!.wrong);
    const s = wanted(symbol, interval, now);
    const silent = `The MetaTrader 5 on the Windows VPS has sent nothing since ${time(feed.at)}: there are no new ${BROKER.name} candles until it is back.`;
    if (feed.silent && !show) throw new MarketError(silent);
    const end = before ? from(s.bars, before) : s.bars.length;
    const goal = Math.min(DEEPEST, s.bars.length - end + count);
    s.depth = Math.max(s.depth, goal);
    const current = show || !!before || now - s.at <= SILENT_MS; // an MT5 just back: not what it told before it went
    if (current && s.bars.length && (s.bars.length >= goal || s.bare >= NO_OLDER)) return s.bars.slice(Math.max(0, end - count), end);
    if (feed.silent) throw new MarketError(silent);
    if (s.absent) throw new MarketError(`${BROKER.name} has no ${symbol} on this MT5 account.`, "unlisted");
    if (now >= until) throw new MarketError(`The ${symbol} ${interval} candles are still coming from MetaTrader 5 (${s.bars.length} so far). Try again in a moment.`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

// 'show': only to be looked at; the candles there are, also while the VPS is silent. Else a silent VPS is an
// error: what trades on them must not take old candles for the market now.
export function mt5Source(show = false): MarketSource {
  const candles: MarketSource["candles"] = (symbol, interval, count, beforeMs) => read(symbol, interval, Math.max(1, count), beforeMs && beforeMs > 0 ? beforeMs : 0, show);
  return {
    name: "mt5",
    label: MT5_LABEL,
    markets: () => OANDA_MARKETS,
    page: 5000,
    older: true,
    candles,
    async ticker(symbol) {
      const days = await candles(symbol, "1d", 2), today = days[days.length - 1];
      const was = days.length > 1 ? days[0].close : today.open;
      return { symbol, price: today.close, high: today.high, low: today.low, changePct: was > 0 ? ((today.close - was) / was) * 100 : 0 };
    },
  };
}
