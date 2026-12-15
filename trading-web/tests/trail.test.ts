// SPDX-License-Identifier: GPL-3.0-or-later
// Break-even and the trailing stop (lib/trail.ts): at 1R the stop moves to
// the entry, then it follows the best price 1R behind and never back; the
// target stays. The bot checks each minute against the stop as it stood first.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { Candle, MarketSource } from "@/lib/market/types";
import { PaperAccount, makePaperSettings } from "@/lib/core";
import { lockedOf, moveStop, relabel, startTrail, trailStop, trailLine } from "@/lib/trail";
import { stopCheckPrice } from "@/lib/bot";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-trail-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
delete process.env.OANDA_TOKEN;
delete process.env.MARKET_SOURCE;

const MIN = 60_000;
const feeds: Record<string, Candle[]> = {};
const source: MarketSource = {
  name: "oanda",
  label: "Scripted",
  markets: () => ["XAUUSD", "XAGUSD", "EURUSD", "GBPUSD", "USOIL"],
  candles: async (symbol, interval, count, before) =>
    (feeds[`${symbol}@${interval}`] ?? []).filter((c) => !before || c.openTime < before).slice(-count),
  ticker: async (symbol) => ({ symbol, price: feeds[`${symbol}@1m`]?.at(-1)?.close ?? 0, high: 0, low: 0, changePct: 0 }),
};

describe("trailStop", () => {
  it("does nothing before 1R, then locks the full 1:1 (not the entry), then 1R behind the best price, never back", () => {
    const t = startTrail({ entry: 100, stop: 98 })!; // a buy, R = 2
    expect(trailStop(true, 100, 98, t, 101.9, 99.5, 1, 0)).toEqual({ stop: 98, event: "" });
    expect(trailStop(true, 100, 98, t, 102, 101, 1, 0)).toEqual({ stop: 102, event: "locked" }); // 1R: the stop to +1R
    expect(t.locked).toBe(1);
    expect(trailStop(true, 100, 102, t, 103, 102, 1, 0)).toEqual({ stop: 102, event: "" }); // 1.5R: still +1R
    expect(trailStop(true, 100, 102, t, 104, 103, 1, 0)).toEqual({ stop: 102, event: "" }); // 2R: 1R behind is +1R
    expect(trailStop(true, 100, 102, t, 103.5, 102.5, 1, 0)).toEqual({ stop: 102, event: "" }); // a pullback: it stays
    expect(trailStop(true, 100, 102, t, 106.2, 105, 1, 0)).toEqual({ stop: 104.2, event: "locked" }); // 3.1R: +2.1R
  });

  it("mirrors a sell: the full 1:1 at 1R", () => {
    const t = startTrail({ entry: 100, stop: 103 })!; // a sell, R = 3
    const first = trailStop(false, 100, 103, t, 99, 97, 1, 0.1); // 1R: 97
    expect(first).toEqual({ stop: 97, event: "locked" });
    expect(trailStop(false, 100, 97, t, 96, 95.5, 1, 0.1).stop).toBe(97); // 1.5R: 1R above the best is 98.5, never back
    expect(trailStop(false, 100, 97, t, 93, 92, 1, 0.1).stop).toBe(95); // 2.67R: 1R above the best, 92
    const off = startTrail({ entry: 100, stop: 103 })!;
    expect(trailStop(false, 100, 103, off, 99, 90, 0, 0)).toEqual({ stop: 103, event: "" }); // 0: off
  });

  it("a minute that reached the stop is checked at the stop, or at its open after a gap", () => {
    expect(stopCheckPrice(true, 98, { open: 100, last: 97, high: 100.5, low: 96 })).toBe(98);
    expect(stopCheckPrice(true, 98, { open: 97.5, last: 97, high: 97.8, low: 96 })).toBe(97.5); // opened past it
    expect(stopCheckPrice(true, 98, { open: 100, last: 99, high: 100.5, low: 98.5 })).toBe(99); // not reached: the close
    expect(stopCheckPrice(false, 103, { open: 101, last: 104, high: 104.5, low: 100.5 })).toBe(103);
  });
});

describe("moving the stop on the paper account", () => {
  it("keeps the first stop and each move with the trade, and the R of the result from the first stop", () => {
    const a = new PaperAccount(makePaperSettings({ feePct: 0, slippagePct: 0 }));
    const { position: p } = a.open("XAUUSD", true, 1, 100, 98, 106, 1_000);
    expect(lockedOf(a.positions()[0])).toBeNull();
    expect(moveStop(a, p.id, 100, 98, 2_000, "Break-even: 1R reached, the stop moved to the entry")).toBe(true);
    expect(lockedOf(a.positions()[0])).toBe(0);
    expect(moveStop(a, p.id, 102.5, 98, 3_000, "Trailing stop: +1R locked")).toBe(true);
    expect(lockedOf(a.positions()[0])).toBe(1.25);
    expect(moveStop(a, p.id, 106, 98, 4_000, "x")).toBe(false); // not past the target
    const [t] = a.onPrice("XAUUSD", 102, 103, 102, 5_000);
    expect(t.reason).toBe("stop_loss");
    expect(relabel(a, t.id, "trailing_stop")).toBe(true);
    const kept = a.trades()[0];
    expect(kept.reason).toBe("trailing_stop");
    expect(JSON.parse(kept.setup)).toMatchObject({ firstStop: 98, stopMoves: [{ time: 2_000, price: 100 }, { time: 3_000, price: 102.5 }] });
  });
});

describe("the bot", () => {
  let bot: typeof import("@/lib/bot");
  let settings: typeof import("@/lib/settings");
  let db: typeof import("@/lib/db");
  let report: typeof import("@/lib/report");
  const base = Math.floor(Date.now() / MIN) * MIN - 30 * MIN;

  beforeAll(async () => {
    const market = await import("@/lib/market");
    market.setTestSource(source);
    bot = await import("@/lib/bot");
    settings = await import("@/lib/settings");
    db = await import("@/lib/db");
    report = await import("@/lib/report");
    expect((await settings.loadSettings()).risk.trail_r).toBe(1); // on by default: the full 1:1 locked at 1R
  });

  const account = async () => bot.loadAccount(await settings.loadSettings());
  // A buy at 100, stop 98 (R = 2), target 106, opened at minute 2.
  async function buy(symbol: string) {
    const acc = await account();
    const r = acc.account.open(symbol, true, 1, 100, 98, 106, base + 2 * MIN + 10_000);
    expect(r.error).toBe("");
    await bot.saveAccount(acc.account, false, 0);
    return r.position;
  }
  // One-minute candles from 'base': [open, high, low, close] by minute, flat at 100 otherwise.
  function minutes(n: number, at: Record<number, [number, number, number, number]>): Candle[] {
    return Array.from({ length: n }, (_, i) => {
      const [open, high, low, close] = at[i] ?? [100, 100.2, 99.8, 100];
      return { openTime: base + i * MIN, open, high, low, close, volume: 100, closed: i < n - 1 };
    });
  }

  it("locks the full 1:1 at 1R, trails it 1R behind, and closes there as a trailing stop", async () => {
    const p = await buy("EURUSD");
    const up = { 4: [100.5, 102.1, 100.4, 102.05], 5: [102.05, 103.5, 102.02, 103.2], 6: [103.2, 104.1, 103, 104],
      7: [104, 104, 103.6, 103.8], 8: [103.8, 103.9, 103.5, 103.7], 9: [103.7, 103.9, 103.6, 103.8] } as Record<number, [number, number, number, number]>;
    feeds["EURUSD@1m"] = minutes(10, up);
    await bot.tick(true);
    let a = (await account()).account;
    expect(a.positions()[0].stop).toBeCloseTo(102.1, 9); // the best, 104.1, less 1R
    expect(lockedOf(a.positions()[0])).toBe(1.05);
    const said = (await db.activity(50)).map((r) => r.text);
    expect(said.some((t) => t.startsWith("Trailing stop: BUY on EUR/USD went 1.05R its way (best 102.1)") && t.includes("its stop moved from 98 to 102, +1R locked (the full 1:1; the entry was 100)"))).toBe(true);
    expect(said.some((t) => t.startsWith("Break-even"))).toBe(false); // no break-even step any more
    // The price comes back: the trailing stop closes it, in profit.
    feeds["EURUSD@1m"] = minutes(12, { ...up, 9: [103.7, 103.9, 103.6, 103.8], 10: [103.5, 103.6, 101.9, 102] });
    await bot.tick(true);
    a = (await account()).account;
    expect(a.positions()).toEqual([]);
    const t = a.trades().find((x) => x.id === p.id)!;
    expect(t.reason).toBe("trailing_stop");
    expect(t.exit).toBeCloseTo(102.1, 9); // at the stop: the minute opened above it
    expect(t.pnl).toBeCloseTo(2.1, 9);
    const story = report.storyOf(t, "EUR/USD", false);
    expect(story.r).toBeCloseTo(1.05, 9); // from the first stop, 98
    expect(story.reasonText).toBe("trailing stop reached");
    expect(story.events.filter((e) => e.kind === "stop").map((e) => e.price)).toEqual([102]); // at 1R: the stop to +1R, 102
    expect((await db.activity(5)).map((r) => r.text).some((x) => x.includes("(trailing stop reached): +2.10 USD"))).toBe(true);
  });

  it("closes at the full 1:1 (not at the entry) when the price comes back after 1R", async () => {
    const p = await buy("GBPUSD");
    feeds["GBPUSD@1m"] = minutes(8, { 4: [100.4, 102.2, 100.3, 102.1], 5: [102.1, 102.15, 101.5, 101.6], 6: [101.6, 101.7, 99.5, 99.8] });
    await bot.tick(true);
    const t = (await account()).account.trades().find((x) => x.id === p.id)!;
    expect(t.reason).toBe("trailing_stop");
    expect(t.exit).toBeCloseTo(102, 9); // +1R: the stop moved to 102 at 1R
    expect(t.pnl).toBeCloseTo(2, 9);
  });

  it("checks a minute against the stop as it stood: 1R and the old stop in one minute is a stop", async () => {
    const p = await buy("XAGUSD");
    feeds["XAGUSD@1m"] = minutes(6, { 4: [100, 102.5, 97.9, 99] });
    await bot.tick(true);
    const t = (await account()).account.trades().find((x) => x.id === p.id)!;
    expect(t.reason).toBe("stop_loss");
    expect(t.exit).toBe(98);
  });

  it("keeps the first stop when it is switched off", async () => {
    expect(await settings.changeSetting("risk", "trail_r", 0)).toBe("");
    const p = await buy("USOIL");
    feeds["USOIL@1m"] = minutes(8, { 4: [100.5, 104, 100.4, 103.8] });
    await bot.tick(true);
    const open = (await account()).account.positions().find((x) => x.id === p.id)!;
    expect(open.stop).toBe(98);
    expect(await settings.changeSetting("risk", "trail_r", 1)).toBe("");
  });
});

// The chart's trailing line of an open trade (lib/trail.ts trailLine).
describe("trailLine", () => {
  const buy = { isLong: true, entry: 100, stop: 90, takeProfit: 130, setup: "" };
  const sell = { isLong: false, entry: 100, stop: 110, takeProfit: 70, setup: "" };

  it("before it starts: at +rR, where the stop will jump", () => {
    expect(trailLine(buy, null, 1)).toEqual({ at: 110, active: false, r: 1, beyondTarget: false });
    expect(trailLine(sell, null, 1)).toEqual({ at: 90, active: false, r: 1, beyondTarget: false });
    expect(trailLine(buy, null, 1.5)).toEqual({ at: 115, active: false, r: 1.5, beyondTarget: false });
  });

  it("once started: at the best price so far", () => {
    expect(trailLine({ ...buy, stop: 115 }, { first: 90, risk: 10, best: 125, locked: 1 }, 1)).toEqual({ at: 125, active: true, r: 1, beyondTarget: false });
    expect(trailLine({ ...sell, stop: 88 }, { first: 110, risk: 10, best: 78, locked: 1 }, 1)).toEqual({ at: 78, active: true, r: 1, beyondTarget: false });
  });

  it("measures R from the first stop, also when the bot has no record yet", () => {
    const moved = { ...buy, stop: 110, setup: JSON.stringify({ firstStop: 90 }) };
    expect(trailLine(moved, null, 1)?.at).toBe(110);
  });

  it("is marked when the target comes first (it never applies to the trade)", () => {
    expect(trailLine({ ...buy, takeProfit: 105 }, null, 1)).toEqual({ at: 110, active: false, r: 1, beyondTarget: true });
    // the USD/JPY sell of 15 Dec: the target 0.975R away, before +1R
    expect(trailLine({ isLong: false, entry: 161.764, stop: 161.84399227279553, takeProfit: 161.686, setup: "" }, null, 1)?.beyondTarget).toBe(true);
    expect(trailLine({ ...buy, takeProfit: 110 }, null, 1)?.beyondTarget).toBe(true); // at the target itself
  });

  it("is not drawn when the trailing stop is off or there is no risk to measure R by", () => {
    expect(trailLine(buy, null, 0)).toBeNull();
    expect(trailLine({ ...buy, stop: 100 }, null, 1)).toBeNull();
  });
});
