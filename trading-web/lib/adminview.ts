// SPDX-License-Identifier: GPL-3.0-or-later
// Every account at a glance, for the admin dashboard: its balance, its open
// trades with where their stops are, and how it has done.
import { listAccounts } from "./accounts";
import { mfaEnabled } from "./authstore";
import { loadAccount } from "./bot";
import { accountViewOf, drawdownPct } from "./core";
import { asUser, getJson } from "./db";
import { offeredTimeframes } from "./market";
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
      riskPct: settings.risk.risk_per_trade_pct, trailR: settings.risk.trail_r, bePct: settings.risk.breakeven_pct,
      lastRun: Math.max(0, ...runs), positions,
    };
  })));
}
