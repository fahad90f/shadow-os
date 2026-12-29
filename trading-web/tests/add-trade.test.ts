// SPDX-License-Identifier: GPL-3.0-or-later
// A trade of one account added to another's history by hand (lib/addtrade.ts).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { MarketSource } from "@/lib/market/types";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-add-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
delete process.env.OANDA_TOKEN;
delete process.env.MARKET_SOURCE;
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const source: MarketSource = {
  name: "oanda", label: "Scripted", markets: () => ["XAUUSD", "EURUSD"], candles: async () => [],
  ticker: async (symbol) => ({ symbol, price: 0, high: 0, low: 0, changePct: 0 }),
};
let bot: typeof import("@/lib/bot");
let db: typeof import("@/lib/db");
let settings: typeof import("@/lib/settings");
let add: typeof import("@/lib/addtrade");
let alerts: typeof import("@/lib/alerts");
// Two times of one UTC day, before now.
const day = Math.floor(Date.now() / 86_400_000) * 86_400_000;
const OUT = Math.max(day + 120, Date.now() - 60_000), IN = Math.max(day + 60, OUT - 20 * 60_000);
const account = async () => (await bot.loadAccount(await settings.loadSettings())).account;

beforeAll(async () => {
  (await import("@/lib/market")).setTestSource(source);
  [bot, db, settings, add, alerts] = await Promise.all([import("@/lib/bot"), import("@/lib/db"), import("@/lib/settings"), import("@/lib/addtrade"), import("@/lib/alerts")]);
  for (const [user, balance, risk] of [["one", 10000, 1], ["two", 200, 5]] as const) {
    await db.accountCreate({ username: user, passwordHash: "x", createdAt: 1, lastLogin: 0 });
    await db.asUser(user, async () => {
      expect(await settings.changeSetting("paper", "starting_balance", balance)).toBe("");
      expect(await settings.changeSetting("risk", "risk_per_trade_pct", risk)).toBe("");
      expect(await bot.resetAccount()).toBe("");
    });
  }
});

it("is the same trade at this account's own size, marked as added, and only once", async () => {
  const t = await db.asUser("one", async () => {
    const s = await settings.loadSettings();
    const acc = await bot.loadAccount(s);
    const p = acc.account.open("EURUSD", true, 10, 3650, 3640, 3660, IN, 100, "sbt", "[SBT Model 2] test").position;
    acc.account.describe(p.id, s.interval, JSON.stringify({ setupId: "S", firstStop: 3640 }));
    acc.account.close(p.id, 3660, OUT, "take_profit");
    await bot.saveAccount(acc.account, false, 0);
    return acc.account.trades()[0];
  });
  await db.asUser("two", async () => {
    const before = JSON.stringify([(await account()).toJSON(), await db.activity(50)]);
    const dry = await add.addTrade(t, "one");
    expect(dry.error).toBe("");
    expect(dry.added).toMatchObject({ committed: false, model: "SBT Model 2", side: "BUY", entry: 3650, exit: 3660, reason: "take_profit", balanceBefore: 200 });
    expect(dry.added!.riskAmount).toBeCloseTo(10, 6); // 5 % of 200
    expect(dry.added!.pnl).toBeCloseTo(10, 6); // a target as far as the stop
    expect(JSON.stringify([(await account()).toJSON(), await db.activity(50)])).toBe(before);

    expect((await add.addTrade(t, "one", true)).error).toBe("");
    const a = await account();
    expect(a.positions()).toEqual([]);
    expect(a.trades()).toMatchObject([{ symbol: "EURUSD", entry: 3650, exit: 3660, openedAt: IN, closedAt: OUT, reason: "take_profit", interval: t.interval }]);
    expect(a.balance()).toBeCloseTo(210, 6);
    expect(JSON.parse(a.trades()[0].setup).addedAfterwards).toMatch(/^Added by hand .* the account "one" made/);
    expect((await db.activity(5)).some((x) => /^Added by hand: SBT Model 2 BUY on EUR\/USD/.test(x.text))).toBe(true);
    expect((await alerts.alertBox()).list).toEqual([]); // nothing for a broker
    expect((await add.addTrade(t, "one", true)).error).toMatch(/was in a trade on EUR\/USD/);
  });
  expect((await db.asUser("one", account)).trades()).toHaveLength(1);
});

it("passes over the daily loss limit only when told to, and says so", async () => {
  const t = (await db.asUser("one", account)).trades()[0];
  await db.accountCreate({ username: "three", passwordHash: "x", createdAt: 1, lastLogin: 0 });
  await db.asUser("three", async () => {
    expect(await settings.changeSetting("paper", "starting_balance", 200)).toBe("");
    expect(await settings.changeSetting("risk", "risk_per_trade_pct", 5)).toBe("");
    expect(await settings.changeSetting("risk", "max_daily_loss_pct", 3)).toBe("");
    expect(await bot.resetAccount()).toBe("");
    const s = await settings.loadSettings();
    const acc = await bot.loadAccount(s);
    const p = acc.account.open("GBPUSD", true, 100, 1.3, 1.2, 1.5, IN - 40, 100, "sbt", "[SBT Model 1] a loss").position;
    acc.account.describe(p.id, s.interval, "{}");
    acc.account.close(p.id, 1.2, IN - 20, "stop_loss"); // -10 of 200: 5 %
    await bot.saveAccount(acc.account, false, 0);
    expect((await add.addTrade(t, "one", true)).error).toMatch(/Daily loss limit: 5\.00 % lost today, limit 3\.0 %/);
    expect((await account()).trades()).toHaveLength(1);
    const done = await add.addTrade(t, "one", true, true);
    expect(done.error).toBe("");
    expect(done.added!.overLimit).toMatch(/^Daily loss limit: /);
    expect(done.added!.riskAmount).toBeCloseTo(9.5, 6); // 5 % of what is left
    expect(JSON.parse((await account()).trades().at(-1)!.setup).addedAfterwards).toMatch(/over its daily loss limit \(Daily loss limit: 5\.00 %/);
    expect((await settings.loadSettings()).risk.max_daily_loss_pct).toBe(3); // the rule stays as it was
  });
});

it("knows the trades opened today, and one that closed past its stop", async () => {
  const { PaperAccount, makePaperSettings } = await import("@/lib/core");
  const a = new PaperAccount(makePaperSettings({ startingBalance: 10_000, feePct: 0, slippagePct: 0, leverage: 100 }));
  const open = (symbol: string, buy: boolean, at: number) => a.open(symbol, buy, 10, 100, buy ? 98 : 102, buy ? 106 : 94, at).position.id;
  const yesterday = open("XAUUSD", true, day - 3_600_000);
  a.close(yesterday, 98, IN, "stop_loss");
  const late = open("EURUSD", true, IN), early = open("GBPUSD", false, IN);
  a.close(early, 102, IN + 1_000, "stop_loss");
  a.close(late, 97, IN + 2_000, "stop_loss");
  const still = open("USOIL", true, IN + 3_000);
  const { closed, open: now } = add.openedToday(a, Date.now());
  expect(closed.map((t) => t.id)).toEqual([early, late]);
  expect(now.map((p) => p.id)).toEqual([still]);
  expect(closed.map(add.pastStop)).toEqual([0, 1.5]); // 3 lost on a risk of 2
  expect(add.pastStop({ ...closed[1], reason: "take_profit" })).toBe(0);
});

it("keeps to one trade per chart: none beside another timeframe's of the same time, but one opened since is no hindrance", async () => {
  const t = (await db.asUser("one", account)).trades()[0];
  for (const [user, from, to] of [["beside", IN + 1, 0], ["since", OUT + 1, 0], ["before", IN - 30, IN - 10]] as const) {
    await db.accountCreate({ username: user, passwordHash: "x", createdAt: 1, lastLogin: 0 });
    await db.asUser(user, async () => {
      expect(await bot.resetAccount()).toBe("");
      const acc = await bot.loadAccount(await settings.loadSettings());
      const p = acc.account.open("EURUSD", false, 0.1, 3650, 3700, 3500, from, 100, "sbt", "[SBT Model 1] on 15m").position;
      acc.account.describe(p.id, "15m", "{}");
      if (to) acc.account.close(p.id, 3649, to, "manual");
      await bot.saveAccount(acc.account, false, 0);
      const done = await add.addTrade(t, "one", true);
      if (user === "beside") expect(done.error).toMatch(/^The account was in a trade on EUR\/USD 15m then \(position .*One trade per chart\.$/);
      else expect([user, done.error]).toEqual([user, ""]);
      expect((await account()).positions()).toHaveLength(to ? 0 : 1);
    });
  }
});
