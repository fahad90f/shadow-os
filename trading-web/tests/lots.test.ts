// SPDX-License-Identifier: GPL-3.0-or-later
// A lot size of the user's own for a market (lib/lots.ts): the trade's size
// is that, the account reserves its value / leverage, and the other rules of
// the account stay. The paper account's leverage (the website's addition to
// the core): at 1 every number is the desktop's.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  Action, accountViewOf, evaluate, makeAccountView, makePaperSettings, makeRiskSettings, makeSignal, PaperAccount, sbtRisk,
} from "@/lib/core";
import { lotText, lotValue, withLots } from "@/lib/lots";
import { lotUnitName, lotUnits } from "@/lib/market/types";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-lots-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
delete process.env.OANDA_TOKEN;
delete process.env.MARKET_SOURCE;
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const NOW = 1_800_000_000_000;
const buy = (entry: number, stop: number, target: number) =>
  makeSignal({ action: Action.Buy, leaning: Action.Buy, entry, stop, takeProfit: target, confidence: 100, voters: 1, agreeing: 1 });
const rules = (lots: number, leverage = 100) => ({ lots, leverage, feePct: 0, riskPerTradePct: 1 });
const risk = sbtRisk(makeRiskSettings());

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
  it("is worth its units at the price, and reserves that / leverage", () => {
    expect(lotValue("XAUUSD", 0.1, 4200, false, 100)).toEqual({ quantity: 10, value: 42000, margin: 420 });
    const eur = lotValue("EURUSD", 0.5, 1.16, false, 50);
    expect(eur.quantity).toBe(50000);
    expect(eur.value).toBeCloseTo(58000, 6);
    expect(eur.margin).toBeCloseTo(1160, 6);
    // The dollar first: the quantity is in dollars, whatever the price.
    expect(lotValue("USDJPY", 0.2, 155.2, true, 100)).toEqual({ quantity: 20000, value: 20000, margin: 200 });
    expect(lotValue("US30", 1, 48000, false, 1)).toEqual({ quantity: 1, value: 48000, margin: 48000 });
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

describe("a trade's size with a lot size set", () => {
  const account = () => makeAccountView({ equity: 10000, available: 10000, dayStartEquity: 10000, peakEquity: 10000 });
  it("is left alone without one", () => {
    const signal = buy(4200, 4180, 4260);
    const decision = evaluate(signal, account(), risk, NOW);
    expect(withLots(decision, signal, account(), "XAUUSD", rules(0))).toBe(decision);
    expect(decision.quantity).toBeCloseTo(3333.3333 / 4200, 3); // a third of the account, by the risk per trade
  });
  it("is the lots, whatever the risk per trade would give", () => {
    const signal = buy(4200, 4180, 4260);
    const d = withLots(evaluate(signal, account(), risk, NOW), signal, account(), "XAUUSD", rules(0.1));
    expect(d.allowed).toBe(true);
    expect([d.quantity, d.notional, d.riskAmount, d.reducedByBalance]).toEqual([10, 42000, 200, false]);
    const size = d.checks.filter((c) => c.key === "size");
    expect(size.length).toBe(1);
    expect(size[0]).toEqual({
      key: "size", label: "Position size", pass: true,
      detail: "0.10 lot (10 oz), your lot size: 200.00 at risk (2.00 % of equity, above the 1 % risk per trade), margin 420.00 at 1:100",
    });
    expect(d.checks.map((c) => c.key)).toEqual(["signal", "confidence", "agreement", "stop", "reward", "positions", "daily_loss", "drawdown", "cooldown", "size"]);
    // A smaller lot: inside the risk per trade, and it says nothing about it.
    const small = withLots(evaluate(signal, account(), risk, NOW), signal, account(), "XAUUSD", rules(0.02));
    expect(small.quantity).toBe(2);
    expect(small.checks.at(-1)!.detail).toBe("0.02 lot (2 oz), your lot size: 40.00 at risk (0.40 % of equity), margin 84.00 at 1:100");
  });
  it("counts a pair with the dollar first in dollars", () => {
    const signal = buy(155.2, 154.7, 156.4);
    const view = { ...account(), inverse: true };
    const d = withLots(evaluate(signal, view, risk, NOW), signal, view, "USDJPY", rules(0.2));
    expect([d.allowed, d.quantity, d.notional]).toEqual([true, 20000, 20000]);
    expect(d.riskAmount).toBeCloseTo((0.5 * 20000) / 154.7, 9); // the yen lost, turned back at the stop
  });
  it("is refused when the margin is not free, with what to change", () => {
    const signal = buy(4200, 4180, 4260);
    const d = withLots(evaluate(signal, account(), risk, NOW), signal, account(), "XAUUSD", rules(5)); // 500 oz: 2.1 million
    expect([d.allowed, d.quantity, d.notional, d.riskAmount]).toEqual([false, 0, 0, 0]);
    expect(d.reason).toBe("Position size: 5.00 lot (500 oz) needs 21000.00 of margin at 1:100; 10000.00 is free. "
      + "Lower the lot size (Settings → Markets) or raise the leverage (Risk Manager)");
    // The same lots with more leverage, and with a fee that has to fit as well.
    expect(withLots(evaluate(signal, account(), risk, NOW), signal, account(), "XAUUSD", rules(5, 500)).allowed).toBe(true);
    const fee = withLots(evaluate(signal, account(), risk, NOW), signal, account(), "XAUUSD", { ...rules(2), feePct: 0.1 });
    expect(fee.checks.at(-1)!.detail).toContain("margin 9240.00 at 1:100"); // 8,400 and the fee of 840
    expect(withLots(evaluate(signal, account(), risk, NOW), signal, account(), "XAUUSD", { ...rules(2.2), feePct: 0.1 }).allowed).toBe(false);
  });
  it("keeps every other rule of the account", () => {
    const signal = buy(4200, 4180, 4260);
    const full = { ...account(), openPositions: 3 };
    const d = withLots(evaluate(signal, full, risk, NOW), signal, full, "XAUUSD", rules(0.1));
    expect([d.allowed, d.quantity]).toEqual([false, 0]);
    expect(d.reason).toBe("Open positions: 3 of 3");
    expect(d.checks.at(-1)!.pass).toBe(true); // the size itself was fine
    const halted = { ...account(), halted: true };
    expect(withLots(evaluate(signal, halted, risk, NOW), signal, halted, "XAUUSD", rules(0.1)).reason).toBe("Max drawdown: Trading is halted until you resume it");
    // A size the risk per trade found too small is not the lot's problem.
    const tiny = makeAccountView({ equity: 20, available: 20, dayStartEquity: 20, peakEquity: 20 });
    expect(evaluate(signal, tiny, risk, NOW).allowed).toBe(false);
    expect(withLots(evaluate(signal, tiny, risk, NOW), signal, tiny, "XAUUSD", rules(0.01, 500)).allowed).toBe(true); // 1 oz: margin 8.40
    // No valid stop and target: no size.
    const bad = buy(4200, 4210, 4260);
    const none = withLots(evaluate(bad, account(), risk, NOW), bad, account(), "XAUUSD", rules(0.1));
    expect([none.allowed, none.checks.at(-1)!.detail]).toEqual([false, "Needs a valid signal"]);
  });
  it("agrees with what the account then reserves", () => {
    const a = new PaperAccount(makePaperSettings({ feePct: 0, slippagePct: 0, leverage: 100 }));
    const signal = buy(4200, 4180, 4260);
    const view = accountViewOf(a, "XAUUSD", NOW);
    const d = withLots(evaluate(signal, view, risk, NOW), signal, view, "XAUUSD", rules(1)); // 100 oz: margin 4,200
    expect(d.allowed).toBe(true);
    expect(a.open("XAUUSD", true, d.quantity, 4200, 4180, 4260, NOW).ok).toBe(true);
    expect(a.available()).toBe(5800);
    // The next market: 2 lots of silver at 50 need 5,000; 3 lots need 7,500.
    const silver = buy(50, 49.5, 52);
    const v2 = accountViewOf(a, "XAGUSD", NOW);
    expect(withLots(evaluate(silver, v2, risk, NOW), silver, v2, "XAGUSD", rules(2)).allowed).toBe(true);
    const three = withLots(evaluate(silver, v2, risk, NOW), silver, v2, "XAGUSD", rules(3));
    expect(three.allowed).toBe(false);
    expect(a.open("XAGUSD", true, 15000, 50, 49.5, 52, NOW).error).toBe("The balance does not cover this order.");
  });
});

describe("the lot sizes in the settings", () => {
  it("are kept by market, rounded to 0.01, and 0 takes one away", async () => {
    const settings = await import("@/lib/settings");
    const s0 = await settings.loadSettings();
    expect(s0.lots).toEqual({});
    expect(s0.paper.leverage).toBe(100);
    expect(await settings.changeSetting("lots", "PAXGUSD", 0.1)).toBe("");
    expect(await settings.changeSetting("lots", "eur/usd", "0.257")).toBe(""); // as typed
    expect((await settings.loadSettings()).lots).toEqual({ PAXGUSD: 0.1, EURUSD: 0.26 });
    expect(await settings.changeSetting("lots", "PAXGUSD", 0)).toBe("");
    expect((await settings.loadSettings()).lots).toEqual({ EURUSD: 0.26 });
    expect(await settings.changeSetting("lots", "EURUSD", 100.5)).toBe("A lot size is between 0.01 and 100 (0: sized by the risk per trade).");
    expect(await settings.changeSetting("lots", "EURUSD", -1)).toMatch(/^A lot size is between/);
    expect(await settings.changeSetting("lots", "EURUSD", "many")).toMatch(/^A lot size is between/);
    expect(await settings.changeSetting("lots", "EURUSD", 0.004)).toBe("The smallest lot size is 0.01.");
    expect(await settings.changeSetting("lots", "DOGEUSD", 1)).toBe("DOGEUSD is not a market here.");
    expect((await settings.loadSettings()).lots).toEqual({ EURUSD: 0.26 });
    // A market keeps its lot size when it leaves the watchlist and comes back.
    expect(await settings.changeSetting("market", "remove", "EURUSD")).toBe("");
    expect(await settings.changeSetting("market", "add", "EURUSD")).toBe("");
    expect((await settings.loadSettings()).lots.EURUSD).toBe(0.26);
    // The leverage: a whole number from 1 to 500.
    expect(await settings.changeSetting("paper", "leverage", 30)).toBe("");
    expect(await settings.changeSetting("paper", "leverage", 0)).toBe("That value is outside the allowed range (1 to 500).");
    expect((await settings.loadSettings()).paper.leverage).toBe(30);
  });
  it("made valid when read: nothing but lot sizes of 0.01 to 100", async () => {
    const { normalize } = await import("@/lib/settings");
    const s = normalize({ lots: { XAUUSD: 0.1, EURUSD: -2, GBPUSD: 1e9, "bad key": 1, USDJPY: "0.5" as unknown as number, NAS100: 0 } });
    expect(s.lots).toEqual({ XAUUSD: 0.1, USDJPY: 0.5 });
    expect(normalize({ lots: "x" as unknown as Record<string, number> }).lots).toEqual({});
    expect(normalize({ paper: { starting_balance: 500, fee_pct: 0, slippage_pct: 0 } as never }).paper.leverage).toBe(100); // saved before there was one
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
