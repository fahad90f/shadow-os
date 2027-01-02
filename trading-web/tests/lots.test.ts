// SPDX-License-Identifier: GPL-3.0-or-later
// Every trade is sized by the risk per trade: its stop loses that share of the
// account (1 %: 100 of 10,000), up to what the account's free margin at its
// leverage carries; there are no lot sizes of your own. The paper account's
// leverage (the website's addition to the core): at 1 every number is the
// desktop's. And a trade's size in lots (lib/lots.ts).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Action, accountViewOf, makeAccountView, makePaperSettings, makeSignal, PaperAccount } from "@/lib/core";
import { lotText } from "@/lib/lots";
import { lotUnitName, lotUnits } from "@/lib/market/types";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-lots-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
delete process.env.OANDA_TOKEN;
delete process.env.MARKET_SOURCE;
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const NOW = 1_800_000_000_000;
const buy = (entry: number, stop: number, target: number) =>
  makeSignal({ action: Action.Buy, leaning: Action.Buy, entry, stop, takeProfit: target, confidence: 100, voters: 1, agreeing: 1 });

describe("one lot of each market", () => {
  it("is the standard lot", () => {
    expect(["EURUSD", "GBPUSD", "AUDUSD", "NZDUSD", "USDJPY", "USDCHF", "USDCAD"].map(lotUnits)).toEqual(Array(7).fill(100000));
    expect(["XAUUSD", "PAXGUSD", "XAUTUSD"].map(lotUnits)).toEqual([100, 100, 100]);
    expect([lotUnits("XAGUSD"), lotUnits("USOIL"), lotUnits("NAS100"), lotUnits("US30")]).toEqual([5000, 1000, 1, 1]);
    expect(["XAUUSD", "XAGUSD", "PAXGUSD", "XAUTUSD", "EURUSD", "USDJPY", "USOIL", "NAS100"].map(lotUnitName))
      .toEqual(["oz", "oz", "PAXG", "XAUT", "EUR", "USD", "barrels", "index"]);
    expect(lotText("XAUUSD", 0.1)).toBe("0.10 lot (10 oz)");
    expect(lotText("EURUSD", 1)).toBe("1.00 lot (100,000 EUR)");
    expect(lotText("EURUSD", 0.01)).toBe("0.01 lot (1,000 EUR)");
    expect(lotText("US30", 2.5)).toBe("2.50 lot (2.5 index)");
  });
});

describe("the paper account's leverage", () => {
  it("at 1 (the desktop's) a position reserves its whole value", () => {
    const a = new PaperAccount(makePaperSettings({ feePct: 0, slippagePct: 0 }));
    expect(a.settings().leverage).toBe(1);
    expect(a.open("XAUUSD", true, 10, 4200, 4180, 4260, NOW).error).toBe("The balance does not cover this order."); // 42,000
    expect(a.open("XAUUSD", true, 2, 4200, 4180, 4260, NOW).ok).toBe(true);
    expect([a.marginInUse(), a.available()]).toEqual([8400, 1600]);
  });
  it("at 100 it reserves a hundredth, and the profit and loss are the same", () => {
    const a = new PaperAccount(makePaperSettings({ feePct: 0, slippagePct: 0, leverage: 100 }));
    expect(a.open("XAUUSD", true, 10, 4200, 4180, 4260, NOW).ok).toBe(true); // 0.10 lot
    expect([a.marginInUse(), a.available(), a.balance()]).toEqual([420, 9580, 10000]);
    // More than the balance covers even so.
    expect(a.open("EURUSD", true, 9_000_000, 1.16, 1.15, 1.18, NOW).error).toBe("The balance does not cover this order.");
    const closed = a.onPrice("XAUUSD", 4180, 4200, 4180, NOW + 60_000);
    expect(closed.length).toBe(1);
    expect(closed[0].reason).toBe("stop_loss");
    expect(closed[0].pnl).toBeCloseTo(-200, 9); // 10 oz x 20: what the price moved, not a hundred times it
    expect(a.balance()).toBeCloseTo(9800, 9);
    expect(a.available()).toBeCloseTo(9800, 9);
  });
  it("is set on an account read from its file, and bad values are ignored", () => {
    const a = new PaperAccount(makePaperSettings({ feePct: 0, slippagePct: 0 }));
    expect(a.open("XAUUSD", true, 2, 4200, 4180, 4260, NOW).ok).toBe(true);
    const b = PaperAccount.fromJSON(a.toJSON())!;
    expect(b.settings().leverage).toBe(1); // the file has none
    b.setLeverage(50);
    expect(b.marginInUse()).toBeCloseTo(168, 9);
    for (const bad of [0, 0.5, -3, NaN, Infinity]) b.setLeverage(bad);
    expect(b.settings().leverage).toBe(50);
    // Kept through state() and restore() (the resume after a drawdown halt).
    const c = new PaperAccount();
    expect(c.restore(b.state())).toBe(true);
    expect(c.settings().leverage).toBe(50);
    expect(new PaperAccount(makePaperSettings({ leverage: NaN })).settings().leverage).toBe(1);
  });
});

describe("every trade's size: the risk per trade", () => {
  const account = (equity = 10000) => makeAccountView({ equity, available: equity, dayStartEquity: equity, peakEquity: equity });
  it("loses 1 % of the account at the stop: 100 of 10,000, on every market", async () => {
    const { defaults } = await import("@/lib/settings");
    const { riskSettings, weigh } = await import("@/lib/bot");
    const s = defaults();
    expect(s.risk.risk_per_trade_pct).toBe(1);
    expect(s.paper.starting_balance).toBe(10000);
    expect(riskSettings(s).maxLeverage).toBe(100); // the paper account's leverage, not 1:1
    // Gold, a stop 20 away: 5 oz (0.05 lot).
    const gold = weigh(buy(4200, 4180, 4260), account(), s, NOW);
    expect(gold.allowed).toBe(true);
    expect(gold.riskAmount).toBeCloseTo(100, 9);
    expect(gold.quantity).toBeCloseTo(5, 9);
    expect(gold.reducedByBalance).toBe(false);
    expect(gold.checks.at(-1)!.detail).toBe("100.00 at risk (1.00 % of equity)");
    expect(lotText("XAUUSD", gold.quantity / lotUnits("XAUUSD"))).toBe("0.05 lot (5 oz)");
    // EUR/USD, a stop 20 pips away: 50,000 EUR (0.50 lot); a near stop gives a bigger position.
    const eur = weigh(buy(1.16, 1.158, 1.165), account(), s, NOW);
    expect([eur.riskAmount, eur.quantity]).toEqual([expect.closeTo(100, 6), expect.closeTo(50000, 3)]);
    const near = weigh(buy(1.16, 1.159, 1.165), account(), s, NOW);
    expect(near.quantity).toBeCloseTo(100000, 3);
    expect(near.riskAmount).toBeCloseTo(100, 6);
    // USD/JPY, counted in dollars: the yen lost at the stop is 100 dollars.
    const jpy = weigh(buy(155.2, 154.7, 156.4), { ...account(), inverse: true }, s, NOW);
    expect(jpy.riskAmount).toBeCloseTo(100, 6);
    expect(jpy.quantity).toBeCloseTo((100 * 154.7) / 0.5, 3);
    // It follows the account and the setting: 95 of 9,500; 2 %: 200.
    expect(weigh(buy(4200, 4180, 4260), account(9500), s, NOW).riskAmount).toBeCloseTo(95, 9);
    expect(weigh(buy(4200, 4180, 4260), account(), { ...s, risk: { ...s.risk, risk_per_trade_pct: 2 } }, NOW).riskAmount).toBeCloseTo(200, 9);
  });
  it("loses a fixed amount where that is set, never more than 5 % of the account", async () => {
    const { changeSetting, defaults, loadSettings } = await import("@/lib/settings");
    const { weigh } = await import("@/lib/bot");
    const d = defaults(), s = { ...d, risk: { ...d.risk, risk_per_trade_usd: 50 } };
    const gold = weigh(buy(4200, 4180, 4260), account(), s, NOW);
    expect([gold.riskAmount, gold.quantity]).toEqual([expect.closeTo(50, 9), expect.closeTo(2.5, 9)]);
    expect(weigh(buy(4200, 4180, 4260), account(20000), s, NOW).riskAmount).toBeCloseTo(50, 9); // whatever the account is worth
    expect(weigh(buy(4200, 4180, 4260), account(400), s, NOW).riskAmount).toBeCloseTo(20, 9);
    expect(await changeSetting("risk", "risk_per_trade_usd", 75)).toBe("");
    expect((await loadSettings()).risk.risk_per_trade_usd).toBe(75);
    expect(await changeSetting("risk", "risk_per_trade_usd", -1)).not.toBe("");
    expect(await changeSetting("risk", "risk_per_trade_usd", 0)).toBe("");
  });
  it("is cut only when the account's free margin at its leverage cannot carry the position", async () => {
    const { defaults } = await import("@/lib/settings");
    const { weigh } = await import("@/lib/bot");
    const s = defaults();
    // At 1:1 the free margin carries 9,950 of value (half a percent kept for costs): gold's 5 oz (21,000) is cut.
    const one = weigh(buy(4200, 4180, 4260), account(), { ...s, paper: { ...s.paper, leverage: 1 } }, NOW);
    expect(one.reducedByBalance).toBe(true);
    expect(one.quantity).toBeCloseTo(9950 / 4200, 6);
    expect(one.checks.at(-1)!.detail).toBe("47.38 at risk (0.47 % of equity), size limited by the account");
    // At 1:100 a very near stop gets its full risk: 3 pips on EUR/USD wants 333,333 EUR (386,667 of value),
    // which the free margin carries (no 1/N share of the account per position any more).
    const tight = weigh(buy(1.16, 1.1597, 1.165), account(), s, NOW);
    expect(tight.reducedByBalance).toBe(false);
    expect(tight.riskAmount).toBeCloseTo(100, 6);
    expect(tight.quantity).toBeCloseTo(100 / 0.0003, 3);
  });
  it("is what the account then opens and reserves", async () => {
    const { defaults } = await import("@/lib/settings");
    const { weigh } = await import("@/lib/bot");
    const a = new PaperAccount(makePaperSettings({ feePct: 0, slippagePct: 0, leverage: 100 }));
    const d = weigh(buy(4200, 4180, 4260), accountViewOf(a, "XAUUSD", NOW), defaults(), NOW);
    expect(a.open("XAUUSD", true, d.quantity, 4200, 4180, 4260, NOW).ok).toBe(true);
    expect(a.marginInUse()).toBeCloseTo(210, 9); // 5 oz at 4,200, a hundredth
    const closed = a.onPrice("XAUUSD", 4180, 4200, 4180, NOW + 60_000);
    expect(closed[0].pnl).toBeCloseTo(-100, 9); // the stop: 1 % of the account
  });
});

describe("the settings", () => {
  it("have no lot sizes: the setting is refused, and lot sizes saved before are dropped", async () => {
    const settings = await import("@/lib/settings");
    expect(await settings.changeSetting("lots", "XAUUSD", 0.1)).toBe("Lot sizes are not used: every trade is sized by the risk per trade (Risk Manager).");
    expect("lots" in (await settings.loadSettings())).toBe(false);
    expect("lots" in settings.normalize({ lots: { XAUUSD: 0.1 } } as never)).toBe(false);
    expect((await settings.loadSettings()).paper.leverage).toBe(100);
    // The leverage: a whole number from 1 to 500.
    expect(await settings.changeSetting("paper", "leverage", 30)).toBe("");
    expect(await settings.changeSetting("paper", "leverage", 0)).toBe("That value is outside the allowed range (1 to 500).");
    expect((await settings.loadSettings()).paper.leverage).toBe(30);
    expect(settings.normalize({ paper: { starting_balance: 500, fee_pct: 0, slippage_pct: 0 } as never }).paper.leverage).toBe(100); // saved before there was one
  });
  it("trades every model by its own rules: the shared validation is off unless switched on", async () => {
    const { defaults, normalize } = await import("@/lib/settings");
    const { sbtRules } = await import("@/lib/bot");
    expect(defaults().sbt.validation).toBe(false);
    expect(normalize({}).sbt.validation).toBe(false);
    expect(normalize({ sbt: { validation: true } as never }).sbt.validation).toBe(true); // a choice made in Settings stays
    expect(sbtRules(defaults()).validation).toBe(false);
  });

  it("enters after the test candle closed, at the next open: settings saved with the touch entry switch once", async () => {
    const { defaults, normalize } = await import("@/lib/settings");
    const { sbtRules } = await import("@/lib/bot");
    expect(defaults().sbt.touch_entry).toBe(false);
    expect(sbtRules(defaults()).touchEntry).toBe(false);
    expect(normalize({}).sbt.touch_entry).toBe(false);
    // Saved before the change (no entry version) with the touch entry on: switched to the close rule, once.
    expect(normalize({ sbt: { touch_entry: true } as never }).sbt.touch_entry).toBe(false);
    expect(normalize({ sbt: { touch_entry: true } as never }).entryVersion).toBe(defaults().entryVersion);
    // Switched on again in Settings afterwards: it stays on.
    expect(normalize({ entryVersion: defaults().entryVersion, sbt: { touch_entry: true } as never }).sbt.touch_entry).toBe(true);
  });
});
