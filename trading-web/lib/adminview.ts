// SPDX-License-Identifier: GPL-3.0-or-later
// Every account at a glance, for the admin dashboard: its balance, its open
// trades with where their stops are, and how it has done; and the entries the
// bot has left, which can still be opened by hand.
import { listAccounts } from "./accounts";
import { mfaEnabled } from "./authstore";
import { loadAccount, onMarket, scanList, viewOf } from "./bot";
import { accountViewOf, drawdownPct } from "./core";
import { asUser, getJson } from "./db";
import { displayName, intervalMs, offeredTimeframes } from "./market";
import { loadSettings } from "./settings";
import { positionViewsOf } from "./state";
import type { Trail } from "./trail";
import type { PositionView } from "./view";

export interface AdminAccount {
  username: string;
  createdAt: number;
  lastLogin: number;
  mfa: boolean;
  autoTrade: boolean;
  halted: boolean;
  timeframes: string[];
  balance: number;
  equity: number;
  unrealized: number;
  realizedToday: number;
  totalPnl: number;
  trades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  drawdownPct: number;
  riskPct: number; // the risk per trade
  riskFixed: number; // or this fixed amount; 0: the percentage
  trailR: number; // the account's own rules for a stop (0: off)
  bePct: number;
  lastRun: number; // when the bot last ran it
  positions: PositionView[];
}

export async function adminAccounts(now = Date.now()): Promise<AdminAccount[]> {
  const list = await listAccounts();
  return Promise.all(list.map((a) => asUser(a.username, async (): Promise<AdminAccount> => {
    const settings = await loadSettings();
    const { account, halted } = await loadAccount(settings);
    const timeframes = offeredTimeframes(settings);
    const [trails, runs, mfa] = await Promise.all([
      getJson<Record<string, Trail>>("bot:trail", {}),
      Promise.all(timeframes.map((t) => getJson<number>(`bot:lastRun:${t}`, 0))),
      mfaEnabled("user", a.username).catch(() => false),
    ]);
    const positions = positionViewsOf(account, trails, settings);
    const stats = account.stats();
    return {
      username: a.username, createdAt: a.createdAt, lastLogin: a.lastLogin, mfa,
      autoTrade: settings.autoTrade, halted, timeframes,
      balance: account.balance(), equity: account.equity(), unrealized: positions.reduce((sum, p) => sum + p.pnl, 0),
      realizedToday: accountViewOf(account, settings.symbol, now, { halted }).realizedToday,
      totalPnl: stats.totalPnl, trades: stats.trades, wins: stats.wins, losses: stats.losses, winRatePct: stats.winRatePct,
      drawdownPct: drawdownPct(account.equity(), account.peakEquity()),
      riskPct: settings.risk.risk_per_trade_pct, riskFixed: settings.risk.risk_per_trade_usd, trailR: settings.risk.trail_r, bePct: settings.risk.breakeven_pct,
      lastRun: Math.max(0, ...runs), positions,
    };
  })));
}

// What a manager gets of it (lib/managers.ts): the open trades and what the pages need, not how much money there is.
export const forManager = (a: AdminAccount): AdminAccount =>
  ({ ...a, balance: 0, equity: 0, unrealized: 0, realizedToday: 0, totalPnl: 0, trades: 0, wins: 0, losses: 0, winRatePct: 0, drawdownPct: 0 });

export interface OpenEntry {
  user: string; symbol: string; name: string; interval: string; setup: string; // the setup's id
  model: string; side: "buy" | "sell"; time: number; entry: number; stop: number; takeProfit: number; rewardRisk: number;
  why: string; // why the bot did not take it
}

// The entries that lib/bot.ts placeByHand() would take: made on live prices no more than two candles ago,
// within the risk rules, and not taken by the bot (auto-trade is off, as a rule).
export async function openEntries(now = Date.now()): Promise<OpenEntry[]> {
  const found = await Promise.all((await listAccounts()).map((a) => asUser(a.username, async () => {
    const settings = await loadSettings();
    const views = await Promise.all(offeredTimeframes(settings).flatMap((interval) =>
      scanList(settings).map((symbol) => viewOf(onMarket({ ...settings, interval }, symbol)))));
    return views.flatMap((v): OpenEntry[] => {
      const s = v?.sbt, g = v?.signal;
      if (!s || !g?.placeable || now - s.entryTime > 2 * intervalMs(g.interval)) return [];
      return [{ user: a.username, symbol: g.symbol, name: displayName(g.symbol), interval: g.interval, setup: s.id, model: s.label, side: s.direction === "bullish" ? "buy" : "sell",
        time: s.entryTime, entry: g.entry, stop: g.stop, takeProfit: g.takeProfit, rewardRisk: g.rewardRisk, why: s.outcome }];
    });
  })));
  return found.flat().sort((a, b) => b.time - a.time);
}
