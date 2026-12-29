// SPDX-License-Identifier: GPL-3.0-or-later
// The account's limits (Risk page) on its MT5 account: the daily loss limit, the
// drawdown halt and the number of open positions, counted on the MT5's own money.
// The website's own account has the same limits for itself (lib/core/risk.ts); the
// bot decides its trades there. Here is worked out where the MT5's limits lie; its
// EA (Limit in public/mt5/ApexForexBridge.mq5) is told (limitLine) and looks at the
// equity and the open trades of that very moment before it places a trade.
//
// The day is the UTC day, as on the website's account, and open trades count. The
// drawdown is counted from the first time the MT5 was seen here, or from the last
// 'Resume'. Money paid in or taken out is neither a gain nor a loss.
import { asUser, getJson, log, setJson } from "./db";
import { historyDeals } from "./mt5history";
import { cents, made, type Deal } from "./mt5trades";
import { loadSettings } from "./settings";

const KEY = "mt5:limits";
const DAY = 86_400_000;
const SAVE_MS = 60_000;
const SETTLE_MS = 60_000;

export interface Watch {
  login: string;
  server: string;
  day: number; // the UTC day
  start: number; // the equity at its start
  paid: number; // paid in (or taken out: less than 0) since
  peak: number; // the highest equity since
  since: number;
  halted: number; // since when; 0: not
  told: number; // the day whose loss limit was written into the activity
  deal: string; // the newest deal that is counted: "time|ticket"
  opening: number; // the balance less all its deals: the same as long as both are up to date
  left: number; // older deals that are not kept
  odd: number; // since when they do not agree (0: they do)
}
export interface Limits { dayPct: number; belowPct: number; open: number }
export interface Seen { now: number; balance: number; equity: number; deals: Deal[]; left: number; utc: (ms: number) => number }

const paidIn = (d: Deal) => d[2] === 2 || d[2] === 3 || d[2] === 6; // DEAL_TYPE_BALANCE, _CREDIT, _BONUS
const sum = (deals: Deal[]) => cents(deals.reduce((n, d) => n + made(d), 0));
const key = (d: Deal | undefined) => (d ? `${d[1]}|${d[0]}` : "0|0");
const after = (deals: Deal[], last: string): Deal[] => {
  let at = deals.length - 1;
  while (at >= 0 && key(deals[at]) !== last) at--;
  return at >= 0 ? deals.slice(at + 1) : deals.filter((d) => d[1] > Number(last.split("|")[0]));
};

// The next look at the account. Null: it has never been seen with money on it.
export function look(w: Watch | null, login: string, server: string, s: Seen, limits: Limits): Watch | null {
  if (!w && !(s.balance > 0) && !(s.equity > 0)) return null;
  // The balance has changed and the deal that did it is not here yet (or the other way
  // round): what was paid in would look like a gain. It comes in a moment.
  const opening = cents(s.balance - sum(s.deals.filter((d) => d[2] !== 3)));
  if (w && Math.abs(opening - w.opening) > 0.015 && s.left === w.left) {
    if (!w.odd) return { ...w, odd: s.now };
    if (s.now - w.odd < SETTLE_MS) return w;
  }
  const next: Watch = w ? { ...w } : { login, server, day: -1, start: 0, paid: 0, peak: s.equity, since: s.now, halted: 0, told: -1, deal: "", opening: 0, left: 0, odd: 0 };
  const paid = w ? sum(after(s.deals, w.deal).filter(paidIn)) : 0;
  if (paid) {
    next.paid = cents(next.paid + paid);
    // As far below the peak as before.
    next.peak = s.equity - paid > 0 ? (next.peak * Math.max(0, s.equity)) / (s.equity - paid) : s.equity;
  }
  Object.assign(next, { opening, left: s.left, odd: 0, deal: key(s.deals[s.deals.length - 1]) });
  const day = Math.floor(s.now / DAY);
  if (next.day !== day) {
    // Seen for the first time today: what was closed since midnight belongs to today.
    const today = sum(s.deals.filter((d) => !paidIn(d) && s.utc(d[1]) >= day * DAY));
    Object.assign(next, { day, start: cents(s.equity - today), paid: 0 });
  }
  next.peak = Math.max(next.peak, s.equity);
  if (!next.halted && under(s.equity, floors(next, limits).below)) next.halted = s.now;
  return next;
}

// Where the limits lie, as equity: at or under it no new trade is placed (0: no such limit).
export function floors(w: Watch | null, limits: Limits): { day: number; below: number } {
  if (!w) return { day: 0, below: 0 };
  const base = w.start + Math.max(0, w.paid);
  return { day: Math.max(0, cents(w.start + w.paid - (base * limits.dayPct) / 100)), below: Math.max(0, cents(w.peak * (1 - limits.belowPct / 100))) };
}

const under = (equity: number, floor: number) => floor > 0 && equity <= floor; // as in the EA (Limit)

export interface Mt5Limits {
  why: "" | "halt" | "day" | "open"; // why no new trade is placed now
  dayPct: number; // lost today, open trades included (0: nothing)
  dayLimit: number;
  belowPct: number; // under the highest equity
  belowLimit: number;
  since: number; // the highest since then; 0: not known yet
  open: number;
  most: number;
}
export function verdict(w: Watch | null, equity: number, open: number, limits: Limits, now: number): Mt5Limits {
  const base = w ? w.start + Math.max(0, w.paid) : 0;
  const today = !!w && w.day === Math.floor(now / DAY);
  const dayPct = w && base > 0 && today ? Math.max(0, ((w.start + w.paid - equity) / base) * 100) : 0;
  const belowPct = w && w.peak > 0 ? Math.max(0, (1 - equity / w.peak) * 100) : 0;
  return {
    why: w?.halted ? "halt" : today && under(equity, floors(w, limits).day) ? "day" : open >= limits.open ? "open" : "",
    dayPct, dayLimit: limits.dayPct, belowPct, belowLimit: limits.belowPct, since: w?.since ?? 0, open, most: limits.open,
  };
}

// ---- kept with the account -------------------------------------------------------------------

const memory: { of: Map<string, Watch | null>; saved: Map<string, number> } =
  ((globalThis as { __mt5limits?: typeof memory }).__mt5limits ??= { of: new Map(), saved: new Map() });

// Only for the tests: as after a restart of the server.
export function forgetLimitsMemory(): void {
  for (const m of Object.values(memory)) m.clear();
}

async function watchOf(user: string, login: string, server: string): Promise<Watch | null> {
  if (!memory.of.has(user)) {
    const stored = await asUser(user, () => getJson<Watch | null>(KEY, null));
    if (!memory.of.has(user)) memory.of.set(user, stored);
  }
  const w = memory.of.get(user);
  return w && w.login === login && w.server === server ? w : null;
}

async function keep(user: string, w: Watch, now: number): Promise<void> {
  memory.of.set(user, w);
  memory.saved.set(user, now);
  await asUser(user, () => setJson(KEY, w));
}

export async function dropLimits(user: string): Promise<void> {
  memory.of.delete(user);
  memory.saved.delete(user);
  await asUser(user, async () => { if (await getJson(KEY, null)) await setJson(KEY, null); });
}

export const limitsOf = (user: string): Promise<Limits> => asUser(user, async () => {
  const { risk } = await loadSettings();
  return { dayPct: risk.max_daily_loss_pct, belowPct: risk.max_drawdown_pct, open: risk.max_open_positions };
});

interface Figures { balance: number; equity: number; positions: readonly unknown[] }

// What the EA told of its account just now. Until its history is here nothing is known of the day.
export async function watchMt5(user: string, login: string, server: string, s: Figures, now: number): Promise<void> {
  const h = await historyDeals(user, login, server, now);
  if (!h.ready) return;
  const limits = await limitsOf(user), was = await watchOf(user, login, server);
  const w = look(was, login, server, { now, balance: s.balance, equity: s.equity, deals: h.deals, left: h.left, utc: h.utc }, limits);
  if (!w || w === was) return;
  const v = verdict(w, s.equity, s.positions.length, limits, now), n = (x: number) => String(Math.round(x * 10) / 10);
  const halted = !!w.halted && !was?.halted, stopped = v.why === "day" && w.told !== w.day;
  if (stopped) w.told = w.day;
  if (halted || stopped || !was || was.day !== w.day || was.paid !== w.paid || now - (memory.saved.get(user) ?? 0) > SAVE_MS) await keep(user, w, now);
  else memory.of.set(user, w);
  if (halted) await asUser(user, () => log("risk", `MT5 account ${login}: no new trades. It is ${n(v.belowPct)} % below its highest value (limit ${n(limits.belowPct)} %). Open trades keep their stops; it goes on when you resume it on the Risk Manager page.`));
  else if (stopped) await asUser(user, () => log("risk", `MT5 account ${login}: no more new trades today. ${n(v.dayPct)} % is lost (limit ${n(limits.dayPct)} %). Open trades keep their stops.`));
}

// For the EA, among its alerts: M|<open trades allowed>|<equity: daily loss limit>|<equity: drawdown limit>|<halted: 1 or 0>
export async function limitLine(user: string, login: string, server: string): Promise<string> {
  const limits = await limitsOf(user), w = await watchOf(user, login, server), f = floors(w, limits);
  return `M|${limits.open}|${f.day.toFixed(2)}|${f.below.toFixed(2)}|${w?.halted ? 1 : 0}\n`;
}

export async function limitsView(user: string, login: string, server: string, s: Figures, now: number): Promise<Mt5Limits> {
  return verdict(await watchOf(user, login, server), s.equity, s.positions.length, await limitsOf(user), now);
}

// After a drawdown halt: the drawdown is counted from the equity of now, or it would halt at once again.
export async function resumeMt5(user: string, login: string, server: string, equity: number, now: number): Promise<void> {
  const w = await watchOf(user, login, server);
  if (!w?.halted) return;
  await keep(user, { ...w, halted: 0, peak: equity, since: now }, now);
  await asUser(user, () => log("risk", `MT5 account ${login}: new trades resumed by you. The drawdown is counted from its equity of now.`));
}
