// SPDX-License-Identifier: GPL-3.0-or-later
// The history of each account's MT5 (lib/mt5host.ts): its MetaTrader 5 tells the
// deals of the account a hundred at a time after the newest one kept here (the line
// H|... of what the VPS is told says which), so a trade shows here within seconds of
// its close and nothing is sent twice. Kept with the account it belongs to; gone when
// its MT5 login is changed or removed (another login tells its own).
import { asUser, getJson, setJson } from "./db";
import { figures, inOrder, readDeal, toUtc, tradesOf, tradesCsv, type Deal, type Mt5Figures, type Mt5Filter } from "./mt5trades";

const KEY = "mt5:history";
const KEEP = 10_000; // deals, as in the EA (APX_KEPT)
const SAVE_MS = 15_000; // at most this often while a long history comes in
const AGAIN_MS = 3_600_000; // read from the start again (what is kept is not what the broker has) at most this often

interface History {
  login: string;
  server: string;
  deals: Deal[]; // in order
  total: number; // the account's, as last told
  more: number; // still to come
  left: number; // older ones the EA leaves out
  ahead: number; // seconds the broker's clock is ahead of GMT
  balance: number; // when all of it was here
  at: number; // last told (0: never)
  restarted: number;
  gap: number; // so many deals are missing after all of it was read again: no use reading it once more
}
interface Whole { deals: Deal[]; of: string; out: Mt5Figures; credit: number }
const memory: { of: Map<string, History>; again: Map<string, Deal[]>; saved: Map<string, number>; whole: Map<string, Whole> } =
  ((globalThis as { __mt5history?: typeof memory }).__mt5history ??= { of: new Map(), again: new Map(), saved: new Map(), whole: new Map() });

// Only for the tests: as after a restart of the server.
export function forgetHistoryMemory(): void {
  for (const m of Object.values(memory)) m.clear();
}

async function historyOf(user: string, login: string, server: string): Promise<History> {
  let h = memory.of.get(user);
  if (!h) {
    const stored = await asUser(user, () => getJson<History | null>(KEY, null));
    h = memory.of.get(user) ?? stored ?? undefined;
  }
  if (!h || h.login !== login || h.server !== server) h = { login, server, deals: [], total: 0, more: 0, left: 0, ahead: 0, balance: 0, at: 0, restarted: 0, gap: 0 };
  memory.of.set(user, h);
  return h;
}

export async function dropHistory(user: string): Promise<void> {
  memory.of.delete(user);
  memory.again.delete(user);
  memory.saved.delete(user);
  memory.whole.delete(user);
  await asUser(user, async () => { if (await getJson(KEY, null)) await setJson(KEY, null); });
}

const newest = (deals: Deal[]) => { const d = deals[deals.length - 1]; return d ? `${d[1]}|${d[0]}` : "0|0"; };

// For the VPS: after which deal the EA goes on, and whether there is more to come at once.
export async function historyAsk(user: string, login: string, server: string): Promise<{ line: string; more: boolean }> {
  const h = await historyOf(user, login, server);
  return { line: `H|${newest(memory.again.get(user) ?? h.deals)}\n`, more: h.more > 0 || memory.again.has(user) };
}

// What the EA told (its lines T| and D|); the account's balance at that moment.
export async function takeHistory(user: string, login: string, server: string, status: string, balance: number, now: number): Promise<void> {
  const lines = status.split(/\r?\n/), head = lines.find((l) => l.startsWith("T|"))?.split("|");
  if (!head || head.length < 7) return;
  const h = await historyOf(user, login, server), again = memory.again.get(user);
  // An answer to an earlier question (the EA has not seen the newest one yet): the next one is coming.
  if (`${head[5]}|${head[6]}` !== newest(again ?? h.deals)) return;
  const whole = (v: string) => { const n = Math.trunc(Number(v)); return Number.isFinite(n) && n > 0 ? n : 0; };
  const have = new Set((again ?? h.deals).map((d) => d[0]));
  const came = lines.map(readDeal).filter((d): d is Deal => !!d && !have.has(d[0]));
  // What was announced must have arrived whole.
  const list = came.length ? [...(again ?? h.deals), ...came].sort(inOrder).slice(-KEEP) : again ?? h.deals;
  const was = { total: h.total, more: h.more };
  h.total = whole(head[1]);
  h.more = whole(head[2]);
  h.ahead = Math.trunc(Number(head[3])) || 0;
  h.left = whole(head[4]);
  const first = !h.at;
  h.at = now;
  if (again && h.more) memory.again.set(user, list);
  else {
    memory.again.delete(user);
    h.deals = list;
  }
  if (!h.more) {
    h.balance = balance;
    // Not as many as the broker has: some came late to its terminal, or were taken out. Read again, from the start.
    const gap = h.total - h.deals.length;
    if (again) h.gap = gap;
    else if (gap && gap !== h.gap && now - h.restarted > AGAIN_MS) {
      h.restarted = now;
      memory.again.set(user, []);
    }
  }
  if (!came.length && !first && !again && was.total === h.total && was.more === h.more) return;
  if (h.more && now - (memory.saved.get(user) ?? 0) < SAVE_MS) return;
  memory.saved.set(user, now);
  await asUser(user, () => setJson(KEY, h));
}

export interface Mt5HistoryView extends Mt5Figures {
  login: string;
  server: string;
  at: number; // last told (0: nothing yet)
  have: number; // deals read so far, of
  total: number;
  left: number; // older deals that are not kept
  all: string[]; // every market of the account
  count: number; // closed trades that match; 'trades' holds the first of them
}

const PAGE = 50, MOST = 6000;

async function read(user: string, login: string, server: string, f: Mt5Filter, now: number) {
  const h = await historyOf(user, login, server), utc = toUtc(h.ahead, now);
  // The oldest deals are not kept: the balance before the first one follows from the one of now.
  const before = h.left > 0 ? h.balance - h.deals.reduce((n, d) => n + (d[2] === 3 ? 0 : d[8] + d[9] + d[10] + d[11]), 0) : 0;
  return { h, utc, out: figures(h.deals, utc, f, before) };
}

export async function historyView(user: string, login: string, server: string, f: Mt5Filter, limit = PAGE, now = Date.now()): Promise<Mt5HistoryView> {
  const { h, utc, out } = await read(user, login, server, f, now);
  return {
    ...out, trades: out.trades.slice(0, Math.min(MOST, Math.max(PAGE, Math.trunc(limit) || PAGE))), count: out.trades.length, money: out.money.slice(0, 100),
    login, server, at: h.at, have: h.deals.length, total: Math.max(h.total, h.deals.length), left: h.left, all: [...new Set(tradesOf(h.deals, utc).map((t) => t.symbol))].sort(),
  };
}

// The figures of all of it, for the pages that show the MT5 account (lib/mt5book.ts): asked
// every few seconds, worked out again only when a deal came (or the broker's clock moved).
export async function historyWhole(user: string, login: string, server: string, now = Date.now()): Promise<{ at: number; reading: boolean; figures: Mt5Figures; credit: number }> {
  const h = await historyOf(user, login, server);
  const of = [login, server, h.ahead, h.left, h.left ? h.balance : 0, Math.floor(now / 86_400_000)].join("|");
  let w = memory.whole.get(user);
  if (!w || w.deals !== h.deals || w.of !== of) {
    const { out } = await read(user, login, server, { since: 0, market: "", by: "", tz: 0 }, now);
    w = { deals: h.deals, of, out, credit: out.money.reduce((n, m) => n + (m.kind === "credit" ? m.amount : 0), 0) };
    memory.whole.set(user, w);
  }
  return { at: h.at, reading: !h.at || h.more > 0, figures: w.out, credit: w.credit };
}

// The deals themselves, for the limits (lib/mt5limits.ts); not ready while they are still coming in.
export async function historyDeals(user: string, login: string, server: string, now: number): Promise<{ ready: boolean; deals: Deal[]; left: number; utc: (ms: number) => number }> {
  const h = await historyOf(user, login, server);
  return { ready: h.at > 0 && !h.more && !memory.again.has(user), deals: h.deals, left: h.left, utc: toUtc(h.ahead, now) };
}

export async function historyCsv(user: string, login: string, server: string, f: Mt5Filter, now = Date.now()): Promise<string> {
  return tradesCsv((await read(user, login, server, f, now)).out.trades, f.tz);
}

// ?days=30&market=XAUUSD&by=bot|hand&tz=300&limit=100 (days: 0 or missing: all of it).
export function filterOf(url: string, now = Date.now()): { filter: Mt5Filter; limit: number; csv: boolean } {
  const q = new URL(url).searchParams;
  const days = Math.min(3660, Math.max(0, Math.trunc(Number(q.get("days"))) || 0)), by = q.get("by");
  return {
    filter: { since: days ? now - days * 86_400_000 : 0, market: (q.get("market") ?? "").slice(0, 32), by: by === "bot" || by === "hand" ? by : "", tz: Math.min(840, Math.max(-720, Math.trunc(Number(q.get("tz"))) || 0)) },
    limit: Number(q.get("limit")) || PAGE, csv: q.get("csv") === "1",
  };
}
