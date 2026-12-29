// SPDX-License-Identifier: GPL-3.0-or-later
// The risk per trade is what a trade loses at its stop: 1 % of the account on
// every market, however near or far the stop and the target are, and however
// far the price ran on past the stop before the bot looked.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { Candle, MarketSource } from "@/lib/market/types";
import { Action, makePaperSettings, makeSignal, PaperAccount } from "@/lib/core";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-one-percent-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
delete process.env.OANDA_TOKEN;
delete process.env.MARKET_SOURCE;

const MIN = 60_000;
const feeds: Record<string, Candle[]> = {};
const source: MarketSource = {
  name: "oanda",
  label: "Scripted",
  markets: () => ["XAUUSD", "EURUSD", "GBPUSD"],
  candles: async (symbol, interval, count, before) =>
    (feeds[`${symbol}@${interval}`] ?? []).filter((c) => !before || c.openTime < before).slice(-count),
  ticker: async (symbol) => ({ symbol, price: feeds[`${symbol}@1m`]?.at(-1)?.close ?? 0, high: 0, low: 0, changePct: 0 }),
};

let bot: typeof import("@/lib/bot");
let settings: typeof import("@/lib/settings");
let market: typeof import("@/lib/market");
beforeAll(async () => {
  market = await import("@/lib/market");
  market.setTestSource(source);
  bot = await import("@/lib/bot");
  settings = await import("@/lib/settings");
});

describe("a trade's size", () => {
  // The price of each market, about, and stops from very near to very far.
  const prices: Record<string, number> = { EURUSD: 1.17, GBPUSD: 1.34, USDJPY: 156.2, USDCHF: 0.79, USDCAD: 1.37, AUDUSD: 0.67, XAUUSD: 4480, XAGUSD: 71, NAS100: 25600, US30: 48700, USOIL: 57 };
  const stops = [0.02, 0.05, 0.1, 0.3, 1, 5]; // percent of the price
  const targets = [0.5, 1, 3, 20]; // times the stop's distance

  it("loses 1 % of the account at the stop: every market, stop, target and side", async () => {
    const s = settings.normalize({});
    for (const [symbol, entry] of Object.entries(prices)) for (const pct of stops) for (const r of targets) for (const buy of [true, false]) {
      const d = (entry * pct) / 100;
      const stop = buy ? entry - d : entry + d, takeProfit = buy ? entry + d * r : entry - d * r;
      if (takeProfit <= 0) continue;
      const account = new PaperAccount(makePaperSettings({ startingBalance: 10_000, feePct: 0, slippagePct: 0, leverage: s.paper.leverage }));
      const m = bot.onMarket(s, symbol);
      const signal = makeSignal({ action: buy ? Action.Buy : Action.Sell, leaning: buy ? Action.Buy : Action.Sell });
      Object.assign(signal, { entry, stop, takeProfit, confidence: 100, voters: 1, agreeing: 1, rewardRisk: r });
      const decision = bot.weigh(signal, bot.accountView(account, m, Date.now(), false), m, Date.now());
      const what = `${symbol} ${buy ? "buy" : "sell"} stop ${pct} % target ${r}R`;
      expect(decision.allowed, `${what}: ${decision.reason}`).toBe(true);
      expect(decision.riskAmount, what).toBeCloseTo(100, 6);
      const placed = account.open(symbol, buy, decision.quantity, entry, stop, takeProfit, 1_000, 0, "", "", market.inverseOf(symbol));
      expect(placed.error, what).toBe("");
      // A minute that ran far past the stop: it opened on the right side of it, so it fills at the stop.
      const far = buy ? stop - 3 * d : stop + 3 * d;
      if (far <= 0) continue;
      const minute = { open: entry, last: far, high: buy ? entry : far, low: buy ? far : entry };
      const [t] = account.onPriceFor(placed.position.id, bot.stopCheckPrice(buy, stop, minute), minute.high, minute.low, 2_000);
      expect(t.pnl, what).toBeCloseTo(-100, 6);
    }
  });
});

describe("the bot, a look every minute", () => {
  const base = Math.floor(Date.now() / MIN) * MIN - 30 * MIN;
  const minutes = (n: number, at: Record<number, [number, number, number, number]>): Candle[] =>
    Array.from({ length: n }, (_, i) => {
      const [open, high, low, close] = at[i] ?? [4480, 4480.4, 4479.6, 4480];
      return { openTime: base + i * MIN, open, high, low, close, volume: 100, closed: i < n - 1 };
    });
  // 1 % of 10,000 on gold with a 3 dollar stop: 33.33 oz.
  async function trade(buy: boolean, at: number) {
    const s = await settings.loadSettings();
    const acc = await bot.loadAccount(s);
    const equity = acc.account.equity();
    const r = acc.account.open("XAUUSD", buy, equity / 100 / 3, 4480, buy ? 4477 : 4483, buy ? 4495 : 4465, base + at * MIN + 10_000);
    expect(r.error).toBe("");
    await bot.saveAccount(acc.account, false, 0);
    return { id: r.position.id, equity };
  }
  const closed = async (id: number) => (await bot.loadAccount(await settings.loadSettings())).account.trades().find((t) => t.id === id);

  for (const buy of [true, false]) {
    const side = (x: number) => (buy ? x : 2 * 4480 - x); // the sell mirrors the buy
    const bar = (o: number, h: number, l: number, c: number): [number, number, number, number] => [side(o), Math.max(side(h), side(l)), Math.min(side(h), side(l)), side(c)];

    it(`${buy ? "a buy" : "a sell"}: the minute it had seen in part goes through the stop: the loss is 1 %, not the minute's close`, async () => {
      const { id, equity } = await trade(buy, 2);
      feeds["XAUUSD@1m"] = minutes(6, { 5: bar(4480, 4480.2, 4478.5, 4478.6) }); // the minute as it stood: above the stop
      await bot.tick(true);
      expect(await closed(id)).toBeUndefined();
      feeds["XAUUSD@1m"] = minutes(7, { 5: bar(4480, 4480.2, 4474.2, 4474.8), 6: bar(4474.8, 4475, 4474.5, 4474.6) }); // it ended 2.2 past it
      await bot.tick(true);
      const t = (await closed(id))!;
      expect(t.reason).toBe("stop_loss");
      expect(t.exit).toBeCloseTo(side(4477), 9);
      expect(t.pnl).toBeCloseTo(-equity / 100, 6);
    });

    it(`${buy ? "a buy" : "a sell"}: stopped in the minute it was opened in: 1 % too`, async () => {
      const { id, equity } = await trade(buy, 8);
      feeds["XAUUSD@1m"] = minutes(9, { 8: bar(4480, 4481, 4475, 4475.4) });
      await bot.tick(true);
      const t = (await closed(id))!;
      expect(t.exit).toBeCloseTo(side(4477), 9);
      expect(t.pnl).toBeCloseTo(-equity / 100, 6);
    });

    it(`${buy ? "a buy" : "a sell"}: a minute that opened past the stop (a gap) still fills at its open`, async () => {
      const { id } = await trade(buy, 10);
      feeds["XAUUSD@1m"] = minutes(12, {});
      await bot.tick(true);
      feeds["XAUUSD@1m"] = minutes(13, { 12: bar(4476, 4476.2, 4475, 4475.5) });
      await bot.tick(true);
      expect((await closed(id))!.exit).toBeCloseTo(side(4476), 9);
    });
  }
});
