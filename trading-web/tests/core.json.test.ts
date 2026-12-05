// SPDX-License-Identifier: GPL-3.0-or-later
//
// What the TypeScript port adds around the C++ core, beyond test_core.cpp:
// the paper account's JSON (the desktop application's paper.json), the
// account view and the SBT risk rules the engine derives, and the printf
// formatting the texts rely on.

import { describe, expect, it } from "vitest";

import {
  Action,
  accountViewOf,
  dayNumber,
  evaluate,
  formatFixed,
  makePaperSettings,
  makeRiskSettings,
  makeSignal,
  MAX_STORED_TRADES,
  PaperAccount,
  paperStateFromJson,
  paperStateToJson,
  sbtRisk,
} from "@/lib/core";

const t0 = 20000 * 86400000 + 3600000;

function busyAccount(): PaperAccount {
  const account = new PaperAccount(makePaperSettings({ startingBalance: 10000, feePct: 0.1, slippagePct: 0.02 }));
  expect(account.open("BTCUSDT", true, 1, 100, 95, 110, t0, 72, "anthropic", "why").ok).toBe(true);
  expect(account.describe(1, "15m", '{"label":"4"}')).toBe(true);
  expect(account.open("USDCHF", false, 2000, 0.8, 0.84, 0.72, t0 + 5, 50, "", "", true).ok).toBe(true);
  expect(account.open("ETHUSDT", false, 2, 50, 55, 40, t0 + 10).ok).toBe(true);
  account.onPrice("BTCUSDT", 111, 111, 99, t0 + 1000); // target
  account.onPrice("ETHUSDT", 56, 56, 49, t0 + 2000); // stop
  account.onPrice("USDCHF", 0.79, 0.81, 0.78, t0 + 86400000); // next day, still open
  return account;
}

describe("paper account JSON", () => {
  it("round-trips every field of the state through JSON text", () => {
    const account = busyAccount();
    const text = JSON.stringify(account);
    const copy = PaperAccount.fromJSON(text);
    expect(copy).not.toBeNull();
    expect(copy!.state()).toEqual(account.state());
    expect(copy!.equity()).toBe(account.equity());
    expect(copy!.stats()).toEqual(account.stats());
    // and through an object
    expect(PaperAccount.fromJSON(JSON.parse(text))!.state()).toEqual(account.state());
  });

  it("writes the desktop application's paper.json keys", () => {
    const json = busyAccount().toJSON();
    expect(Object.keys(json)).toEqual([
      "version",
      "settings",
      "balance",
      "peak_equity",
      "day_start_equity",
      "day",
      "max_drawdown_pct",
      "next_id",
      "positions",
      "trades",
    ]);
    expect(json.version).toBe(1);
    expect(json.settings).toEqual({ starting_balance: 10000, fee_pct: 0.1, slippage_pct: 0.02 });
    expect(json.positions[0]).toMatchObject({ symbol: "USDCHF", long: false, inverse: true, take_profit: 0.72 });
    expect(json.trades[0]).toMatchObject({ symbol: "BTCUSDT", reason: "take_profit", interval: "15m", setup: '{"label":"4"}' });
  });

  it("reads a desktop paper.json: costs from the caller, Qt's defaults for what is missing", () => {
    const desktop = {
      version: 1,
      settings: { starting_balance: 5000 },
      balance: 4990.5,
      peak_equity: 5100,
      day_start_equity: 5000,
      day: 20000,
      max_drawdown_pct: 2.5,
      next_id: 4,
      halted: true, // the engine's, not the account's: ignored here
      positions: [{ id: 3, symbol: "BTCUSDT", quantity: 0.01, entry: 30000, stop: 29000, take_profit: 33000 }],
      trades: [{ id: 2, symbol: "ETHUSDT", long: false, pnl: -3.5, closed_at: t0 }],
      equity_curve: [[t0, 5000]],
    };
    const account = PaperAccount.fromJSON(desktop, { feePct: 0.05, slippagePct: 0 });
    expect(account).not.toBeNull();
    const state = account!.state();
    // No leverage in the desktop's file: 1, the desktop's own margin (the website sets its own after reading).
    expect(state.settings).toEqual({ startingBalance: 5000, feePct: 0.05, slippagePct: 0, leverage: 1 });
    expect(state.positions[0].isLong).toBe(true); // toBool(true)
    expect(state.positions[0].inverse).toBe(false);
    expect(state.trades[0].isLong).toBe(false);
    expect(state.nextId).toBe(4);
    expect(account!.lastLossOn("ETHUSDT")).toBe(t0);
    // Without costs the file's own are used, else the defaults.
    expect(PaperAccount.fromJSON(desktop)!.settings()).toEqual({ startingBalance: 5000, feePct: 0.1, slippagePct: 0.02, leverage: 1 });
    // next_id missing: 1, then raised past the ids in use by restore()
    const { next_id: _drop, ...noNextId } = desktop;
    void _drop;
    expect(paperStateFromJson(noNextId)!.nextId).toBe(1);
    expect(PaperAccount.fromJSON(noNextId)!.state().nextId).toBe(4);
  });

  it("refuses what the desktop refuses, and leaves the account as it was", () => {
    const account = busyAccount();
    const before = account.state();
    expect(account.restoreJSON("not json")).toBe(false);
    expect(account.restoreJSON({})).toBe(false); // root.isEmpty()
    expect(account.restoreJSON([])).toBe(false);
    expect(account.restoreJSON({ version: 1 })).toBe(false); // no starting balance, balance -1
    const json = account.toJSON();
    expect(account.restoreJSON({ ...json, balance: -5 })).toBe(false);
    expect(account.restoreJSON({ ...json, positions: [{ ...json.positions[0], quantity: 0 }] })).toBe(false);
    expect(account.state()).toEqual(before);
    expect(PaperAccount.fromJSON("{")).toBeNull();
  });

  it("keeps only the newest trades when asked to, as the desktop's save() does", () => {
    const account = busyAccount();
    const state = account.state();
    expect(paperStateToJson(state).trades).toHaveLength(2);
    const trimmed = paperStateToJson(state, 1);
    expect(trimmed.trades).toHaveLength(1);
    expect(trimmed.trades[0].symbol).toBe("ETHUSDT");
    expect(MAX_STORED_TRADES).toBe(2000);
  });
});

describe("the engine's helpers", () => {
  it("accountViewOf() is TradingEngine::accountView()", () => {
    const account = busyAccount();
    const now = t0 + 86400000 + 5;
    const view = accountViewOf(account, "ETHUSDT", now, { halted: true });
    expect(view).toEqual({
      equity: account.equity(),
      available: account.available(),
      dayStartEquity: account.dayStartEquity(),
      peakEquity: account.peakEquity(),
      realizedToday: account.realizedOn(PaperAccount.dayNumber(now)),
      openPositions: 1,
      positionOnSymbol: false,
      lastLossOnSymbolMs: t0 + 2000,
      halted: true,
      inverse: false,
    });
    expect(accountViewOf(account, "USDCHF", now, { inverse: true })).toMatchObject({ positionOnSymbol: true, inverse: true });
  });

  it("sbtRisk() keeps the account's limits and drops the signal's", () => {
    const r = sbtRisk(makeRiskSettings({ maxOpenPositions: 5, cooldownMinutes: 45 }));
    expect(r).toMatchObject({ minConfidence: 0, minAgreeing: 0, minRewardRisk: 0, minStopPct: 0, maxStopPct: 1e9 });
    expect(r).toMatchObject({ cooldownMinutes: 0, maxOpenPositions: 5, riskPerTradePct: 1, maxDrawdownPct: 10 });
    // A strategy signal: one voter, confidence 100, a wide stop and a poor reward/risk still trade.
    const signal = makeSignal({ action: Action.Sell, confidence: 100, entry: 100, stop: 120, takeProfit: 99, voters: 1, agreeing: 1 });
    const account = new PaperAccount();
    const decision = evaluate(signal, accountViewOf(account, "X", t0), r, t0);
    expect(decision.allowed).toBe(true);
    expect(decision.quantity).toBeCloseTo(5, 12); // 100 at risk over a 20-point stop
  });
});

describe("printf formatting", () => {
  it("rounds exact ties to even and keeps the sign, as glibc does", () => {
    expect(formatFixed(0.125, 2)).toBe("0.12");
    expect(formatFixed(0.375, 2)).toBe("0.38");
    expect(formatFixed(2.5, 0)).toBe("2");
    expect(formatFixed(3.5, 0)).toBe("4");
    expect(formatFixed(-0.001, 2)).toBe("-0.00");
    expect(formatFixed(-0, 0)).toBe("-0");
    expect(formatFixed(2.675, 2)).toBe("2.67"); // 2.67499999… in binary
    expect(formatFixed(0, 0, true)).toBe("+0");
    expect(formatFixed(-8, 0, true)).toBe("-8");
    expect(formatFixed(1e21, 1)).toBe("1000000000000000000000.0");
    expect(formatFixed(Number.NaN, 2)).toBe("nan");
    expect(formatFixed(-Infinity, 2)).toBe("-inf");
  });

  it("days are truncated toward zero, as C++ integer division is", () => {
    expect(dayNumber(t0)).toBe(20000);
    expect(dayNumber(-1)).toBe(0);
    expect(dayNumber(-86400001)).toBe(-1);
    expect(dayNumber(Number.MAX_SAFE_INTEGER)).toBe(104249991);
  });
});
