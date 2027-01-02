// SPDX-License-Identifier: GPL-3.0-or-later
// An account's MT5 as the pages show it: with an MT5 account connected, Live,
// Portfolio, History and Risk show its balance, open trades, closed trades and
// risk instead of the website's own (paper) account. Which setups become trades
// is decided on the website's account (lib/bot.ts); the MT5 takes those trades
// within its own limits (lib/mt5limits.ts).
import type { Mt5Limits } from "./mt5limits";
import { ownMt5, type Mt5Position, type Mt5Settings, type OwnMt5 } from "./mt5host";
import { historyWhole } from "./mt5history";
import { thin, type Mt5Trade } from "./mt5trades";

const DAY = 86_400_000, LOST_MS = 45_000;
const RECENT = 8, POINTS = 300;

export interface Mt5Book {
  login: string;
  server: string;
  kind: string; // demo, real, contest
  currency: string;
  live: boolean; // connected to the broker now; else these are the last figures it told
  at: number; // when it last told
  text: string; // how it stands, in words
  trading: boolean; // the bot's new trades go there
  size: Pick<Mt5Settings, "sizeBy" | "riskPct" | "riskMoney" | "fixedLots" | "multiplier">;
  closeWithSite: boolean;
  limits: Mt5Limits; // the Risk page's limits on this account
  balance: number;
  equity: number;
  free: number; // margin
  floating: number; // the open trades' profit, all of them
  atRisk: number; // what is lost if every open stop is hit
  noStop: number; // open trades without a stop: not in 'atRisk'
  positions: Mt5Position[];
  reading: boolean; // the history is still coming in: what follows is not complete
  today: { net: number; pct: number | null; trades: number; wins: number }; // closed since 00:00 UTC, the day of the daily loss limit
  trades: number;
  wins: number;
  losses: number;
  winRate: number | null;
  net: number;
  growthPct: number | null; // money paid in or taken out does not count
  drawdownPct: number; // the largest
  belowPct: number; // below its peak now, open trades included
  recent: Mt5Trade[]; // the newest first
  curve: { t: number; v: number }[]; // the balance
}

const cents = (v: number) => Math.round(v * 100) / 100 || 0;

// Null: no MT5 account is connected, or it has not signed in at its broker yet.
export function bookOf({ ready, online, account: a }: OwnMt5, h: Awaited<ReturnType<typeof historyWhole>>, now: number): Mt5Book | null {
  const s = a.status;
  if (!ready || !a.login || !s?.currency || !a.limits) return null;
  const { stats, trades, curve } = h.figures;
  const floating = cents(s.equity - s.balance - h.credit);
  const closed = trades.filter((t) => t.closedAt >= Math.floor(now / DAY) * DAY), today = cents(closed.reduce((n, t) => n + t.net, 0));
  const below = s.balance > 0 ? Math.max(0, 100 - (100 - (stats.belowPct ?? 0)) * Math.max(0, s.balance + floating) / s.balance) : 0;
  return {
    login: a.login, server: a.server, kind: s.kind, currency: s.currency,
    live: online && now - s.at < LOST_MS && s.stop !== "offline" && s.stop !== "login", at: s.at, text: a.text, trading: a.trading,
    size: { sizeBy: a.settings.sizeBy, riskPct: a.settings.riskPct, riskMoney: a.settings.riskMoney, fixedLots: a.settings.fixedLots, multiplier: a.settings.multiplier }, closeWithSite: a.settings.closeWithSite, limits: a.limits,
    balance: s.balance, equity: s.equity, free: s.freeMargin, floating,
    atRisk: cents(s.positions.reduce((n, p) => n + Math.max(0, -(p.atStop ?? 0)), 0)), noStop: s.positions.filter((p) => !(p.sl > 0)).length, positions: s.positions,
    reading: h.reading,
    today: { net: today, pct: s.balance - today > 0 ? (today / (s.balance - today)) * 100 : null, trades: closed.length, wins: closed.filter((t) => t.win).length },
    trades: stats.trades, wins: stats.wins, losses: stats.losses, winRate: stats.winRate, net: stats.net, growthPct: stats.growthPct,
    drawdownPct: Math.max(stats.drawdownPct ?? 0, below), belowPct: below, recent: trades.slice(0, RECENT), curve: thin(curve, POINTS),
  };
}

export async function mt5Book(user: string, now = Date.now()): Promise<Mt5Book | null> {
  const own = await ownMt5(user, now);
  return own.account.login ? bookOf(own, await historyWhole(user, own.account.login, own.account.server, now), now) : null;
}
