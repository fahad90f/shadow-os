// SPDX-License-Identifier: GPL-3.0-or-later
// A closed trade changed on the admin dashboard (lib/edittrade.ts): followed
// again from its entry on the one-minute prices, with its first stop, with
// break-even, or with a trailing stop. The balance is corrected by the
// difference, the trade says everywhere that it was changed, and what it had
// really made can be put back to the last digit.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Trade } from "@/lib/core";
import type { Candle, MarketSource } from "@/lib/market/types";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-edit-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
process.env.ADMIN_PASSWORD = "a test admin password";
delete process.env.OANDA_TOKEN;
delete process.env.MARKET_SOURCE;

const MIN = 60_000, DAY = 86_400_000;
type Bar = [open: number, high: number, low: number, close: number];
// Five days ago at 23:50 UTC: the trades go over midnight.
const base = (Math.floor(Date.now() / DAY) - 5) * DAY - 10 * MIN;
let bars: Record<number, Bar> = {}; // by minute after 'base'; each other minute stays at the last close
let from = base - 60 * MIN; // the first minute there is
let reads = 0;
function feed(): Candle[] {
  const out: Candle[] = [];
  let last = 100;
  for (let at = from; at <= Date.now(); at += MIN) {
    const b = bars[(at - base) / MIN];
    const [open, high, low, close] = b ?? [last, last, last, last];
    out.push({ openTime: at, open, high, low, close, volume: 1, closed: at + MIN <= Date.now() });
    last = close;
  }
  return out;
}
const source: MarketSource = {
  name: "oanda", label: "Scripted", page: 5000, older: true,
  markets: () => ["XAUUSD", "EURUSD"],
  candles: async (_symbol, _interval, count, before) => {
    reads++;
    return feed().filter((c) => !before || c.openTime < before).slice(-count);
  },
  ticker: async (symbol) => ({ symbol, price: 100, high: 0, low: 0, changePct: 0 }),
};

let bot: typeof import("@/lib/bot");
let settings: typeof import("@/lib/settings");
let db: typeof import("@/lib/db");
let edit: typeof import("@/lib/edittrade");
let trail: typeof import("@/lib/trail");
let route: typeof import("@/app/api/admin/trades/route");
let state: typeof import("@/lib/state");
let report: typeof import("@/lib/report");
let cookie = "";
const USERS = ["ali-5m", "sara-5m", "omar-5m"];

beforeAll(async () => {
  (await import("@/lib/market")).setTestSource(source);
  bot = await import("@/lib/bot");
  settings = await import("@/lib/settings");
  db = await import("@/lib/db");
  edit = await import("@/lib/edittrade");
  trail = await import("@/lib/trail");
  route = await import("@/app/api/admin/trades/route");
  state = await import("@/lib/state");
  report = await import("@/lib/report");
  const accounts = await import("@/lib/accounts");
  for (const u of USERS) expect(await accounts.createAccount(u, "a long password")).toBe("");
  const login = await import("@/app/api/admin/login/route");
  const r = await login.POST(new Request("http://localhost/trading/api/admin/login", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: "a test admin password" }) }));
  cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
});
beforeEach(async () => {
  edit.forgetDays();
  from = base - 60 * MIN;
  for (const u of USERS) await db.asUser(u, async () => { await bot.resetAccount(); });
});

const load = async () => (await bot.loadAccount(await settings.loadSettings())).account;
const trade = async (id: number) => (await load()).trades().find((t) => t.id === id)!;
const post = async (body: unknown, c = cookie, user = "ali-5m") => {
  const r = await route.POST(new Request(`http://localhost/trading/api/admin/trades?user=${user}`, {
    method: "POST", headers: { "Content-Type": "application/json", cookie: c }, body: JSON.stringify(body) }));
  return { status: r.status, body: await r.json() };
};
const ENTRY_AT = base + 2 * MIN + 10_000;

// A trade at 100, stop 98 (R = 2), target 106 (a sell: mirrored), closed as the bot had it.
async function closed(exit: number, reason: string, afterMinutes: number, opts: { quantity?: number; long?: boolean; lag?: number; stop?: number } = {}): Promise<number> {
  const s = await settings.loadSettings();
  const acc = await bot.loadAccount(s);
  const long = opts.long ?? true, m = (x: number) => (long ? x : 200 - x);
  const o = acc.account.open("XAUUSD", long, opts.quantity ?? 10, 100, m(98), m(106), ENTRY_AT + (opts.lag ?? 0), 80, "", "[SBT Model 2] x");
  expect(o.error).toBe("");
  expect(acc.account.describe(o.position.id, "5m", JSON.stringify({ setupId: "s1", level1: { price: 101, time: base } }))).toBe(true);
  if (opts.stop) expect(trail.moveStop(acc.account, o.position.id, m(opts.stop), m(98), base + 5 * MIN, "Trailing stop: moved")).toBe(true);
  const t = acc.account.close(o.position.id, m(exit), base + afterMinutes * MIN, "manual")!;
  expect(trail.relabel(acc.account, t.id, reason)).toBe(true);
  await bot.saveAccount(acc.account, false, 0);
  return t.id;
}
// To 103.2 (53% of the way, 1.6R), down to 97, then up to the target the next day.
const TURN: Record<number, Bar> = {
  5: [100, 103.2, 100, 103], 6: [103, 103.1, 101.5, 101.6], 7: [101.6, 101.7, 99.4, 99.5], 20: [99.5, 99.6, 97, 97.2], 1500: [97.2, 106.5, 97.2, 106.4],
};

describe("what a closed trade would have made", () => {
  it("first stop, break-even and trailing stop, each by the real minutes", async () => {
    bars = TURN;
    await db.asUser("ali-5m", async () => {
      const id = await closed(104, "take_profit", 30);
      const sl = await edit.previewEdit("ali-5m", id, "sl", 0);
      expect(sl).toMatchObject({ error: "", now: { exit: 104, reason: "take_profit" }, then: { exit: 98, reason: "stop_loss", closedAt: base + 21 * MIN } });
      expect(sl!.then!.pnl).toBeCloseTo(-20, 6);
      const be = await edit.previewEdit("ali-5m", id, "be", 50);
      expect(be).toMatchObject({ error: "", then: { exit: 100, reason: "break_even", closedAt: base + 8 * MIN } });
      // 1R (102) was reached in the 5th minute: the stop goes there, and the next minute is through it.
      const ts = await edit.previewEdit("ali-5m", id, "trail", 1);
      expect(ts).toMatchObject({ error: "", then: { exit: 102, reason: "trailing_stop", closedAt: base + 7 * MIN } });
      // Closer behind: more is kept. Less than a whole R locked is still a trailing stop, not break-even.
      expect((await edit.previewEdit("ali-5m", id, "trail", 0.5))!.then).toMatchObject({ exit: 102.2, reason: "trailing_stop" });
      bars = { 5: [100, 101.2, 100, 101], 6: [101, 101, 98.9, 99] };
      edit.forgetDays();
      expect((await edit.previewEdit("ali-5m", id, "trail", 0.5))!.then).toMatchObject({ exit: 101, reason: "trailing_stop" });
      bars = TURN;
      edit.forgetDays();
      // Break-even only further on than the price went: the first stop.
      expect((await edit.previewEdit("ali-5m", id, "be", 75))!.then!.reason).toBe("stop_loss");
      // Nothing was written.
      expect((await trade(id)).exit).toBe(104);
      expect((await load()).balance()).toBeCloseTo(10_040, 6);
    });
  });

  it("goes on past the real close, over days, to the target; the same for a sell", async () => {
    bars = { 5: [100, 103.2, 100, 103], 7: [103, 103, 99.9, 100.5], 4000: [100.5, 106.1, 100.4, 106] };
    await db.asUser("ali-5m", async () => {
      const id = await closed(100, "break_even", 8, { stop: 100 });
      const sl = await edit.previewEdit("ali-5m", id, "sl", 0);
      expect(sl!.then).toMatchObject({ exit: 106, reason: "take_profit", closedAt: base + 4001 * MIN });
      expect(sl!.then!.pnl).toBeCloseTo(60, 6);
      // The days read are kept for the next look (all but today's).
      reads = 0;
      await edit.previewEdit("ali-5m", id, "sl", 0);
      expect(reads).toBe(0);
    });
    edit.forgetDays();
    bars = Object.fromEntries(Object.entries(bars).map(([k, [o, h, l, c]]) => [k, [200 - o, 200 - l, 200 - h, 200 - c]])) as Record<number, Bar>;
    await db.asUser("sara-5m", async () => {
      const id = await closed(100, "break_even", 8, { stop: 100, long: false });
      expect((await edit.previewEdit("sara-5m", id, "sl", 0))!.then).toMatchObject({ exit: 94, reason: "take_profit" });
    });
  });

  it("says why not: still open, the same result, no prices so far back, no stop on record, out of range", async () => {
    await db.asUser("ali-5m", async () => {
      bars = { 5: [100, 103.2, 100, 103], 7: [103, 103, 99.9, 100.5] };
      const id = await closed(100, "break_even", 8, { stop: 100 });
      expect(await edit.editTrade(id, "sl", 0)).toContain("would still be open now");
      expect(await edit.editTrade(id, "be", 50)).toBe("The result would be the same as now.");
      expect(await edit.editTrade(id, "original", 0)).toBe("This trade has its original result.");
      expect(await edit.editTrade(id, "be", 0)).toContain("between 5 and 95");
      expect(await edit.editTrade(id, "trail", 50)).toContain("between 0.1 and 10");
      expect(await edit.editTrade(9999, "sl", 0)).toBe("This trade is no longer in the history.");
      from = base + 4 * MIN;
      edit.forgetDays();
      expect(await edit.editTrade(id, "sl", 0)).toContain("do not reach back");
      const acc = await bot.loadAccount(await settings.loadSettings());
      const s = acc.account.state();
      s.trades.push({ ...s.trades[0], id: 500, stop: 0, takeProfit: 0, setup: "" });
      expect(acc.account.restore(s)).toBe(true);
      await bot.saveAccount(acc.account, false, 0);
      expect(await edit.editTrade(500, "sl", 0)).toContain("not on record");
      expect((await trade(id)).reason).toBe("break_even");
    });
  });
});

describe("the change", () => {
  it("corrects the balance, marks the trade everywhere, and puts the original back to the last digit", async () => {
    bars = TURN;
    await db.asUser("ali-5m", async () => {
      const s = await settings.loadSettings();
      const id = await closed(98, "stop_loss", 21);
      const before: Trade = await trade(id);
      const start = (await load()).state();
      expect(start.balance).toBeCloseTo(9_980, 6);
      const engineSaw = bot.closedTrades(await load(), { ...s, symbol: "XAUUSD", interval: "5m" }, 0);
      expect(engineSaw).toHaveLength(1);

      expect(await edit.editTrade(id, "be", 50)).toBe("");
      const t = await trade(id);
      expect(t).toMatchObject({ id, entry: 100, exit: 100, reason: "break_even", stop: 100, openedAt: before.openedAt, quantity: before.quantity, interval: "5m" });
      const acc = await load();
      expect(acc.balance()).toBeCloseTo(10_000, 6);
      expect(acc.stats()).toMatchObject({ trades: 1, wins: 1, losses: 0 });
      expect(acc.state().dayStartEquity).toBeCloseTo(10_000, 6); // not a profit of today
      // The strategy still goes by what really happened.
      expect(bot.closedTrades(acc, { ...s, symbol: "XAUUSD", interval: "5m" }, 0)).toEqual(engineSaw);
      // Said in the list, the story and the CSV.
      expect(state.tradeViewOf(t)).toMatchObject({ firstStop: 98, edited: { mode: "be", value: 50, exit: 98, reason: "stop_loss", pnl: before.pnl, closedAt: before.closedAt } });
      const story = report.storyOf(t, "XAU/USD", false);
      expect(story.events.at(-1)).toMatchObject({ kind: "edited", title: "Result changed by the admin" });
      expect(story.events.at(-1)!.detail).toContain("It had really closed at 98 (stop reached): -20.00 USD");
      expect(story.events.find((e) => e.kind === "stop")).toMatchObject({ price: 100, time: base + 6 * MIN });
      const [head, row] = report.reportCsv([story]).trim().split("\r\n").map((l) => l.split(","));
      expect(row[head.indexOf("original_pnl")]).toBe("-20.00");
      expect(row.length).toBeGreaterThanOrEqual(head.length);
      expect((await db.activity(5)).some((r) => r.text.startsWith("Changed in the history by the admin: XAU/USD 5m BUY 2 from 100, as with break-even at 50%") && r.text.includes("+20.00 USD"))).toBe(true);

      // Changed again: the original stays the first one.
      expect(await edit.editTrade(id, "trail", 1)).toBe("");
      expect((await trade(id)).exit).toBe(102);
      expect(state.tradeViewOf(await trade(id)).edited).toMatchObject({ mode: "trail", value: 1, exit: 98 });
      expect((await load()).balance()).toBeCloseTo(10_020, 6);

      expect(await edit.editTrade(id, "original", 0)).toBe("");
      const again = await trade(id);
      expect({ ...again, setup: JSON.parse(again.setup) }).toEqual({ ...before, setup: JSON.parse(before.setup) });
      expect(state.tradeViewOf(again).edited).toBeNull();
      const end = (await load()).state();
      expect(end.balance).toBeCloseTo(start.balance, 9);
      expect(end.peakEquity).toBeCloseTo(start.peakEquity, 6);
    });
  });

  it("an old profit turned into a loss is neither a loss of today nor a drawdown that halts trading", async () => {
    bars = TURN;
    await db.asUser("ali-5m", async () => {
      const limit = (await settings.loadSettings()).risk.max_drawdown_pct;
      const q = limit * 40; // the loss, 2 a unit, is 0.8 of the limit; counted from the old profit's peak it would be past it
      const id = await closed(104, "take_profit", 30, { quantity: q });
      const peak = 10_000 + 4 * q;
      expect((await load()).state().peakEquity).toBeCloseTo(peak, 6);
      expect((6 * q) / peak * 100).toBeGreaterThan(limit);
      expect(await edit.editTrade(id, "sl", 0)).toBe("");
      const { account, halted } = await bot.loadAccount(await settings.loadSettings());
      expect(account.balance()).toBeCloseTo(10_000 - 2 * q, 6);
      expect(halted).toBe(false);
      expect(account.state().peakEquity).toBeCloseTo(10_000, 6);
      expect(account.state().dayStartEquity).toBeCloseTo(10_000 - 2 * q, 6);
    });
  });
});

describe("on the dashboard", () => {
  it("shows one trade on every account that has it, changes those chosen, and only for the admin", async () => {
    bars = TURN;
    const ids: Record<string, number> = {};
    for (const [i, u] of ["ali-5m", "sara-5m"].entries())
      ids[u] = await db.asUser(u, () => closed(98, "stop_loss", 21, { lag: i * 4_000, quantity: 10 * (i + 1) }));
    const ask = { mode: "trail", value: 1, trades: [{ user: "ali-5m", id: ids["ali-5m"] }] };
    expect((await post({ action: "preview", ...ask }, "")).status).toBe(401);
    expect((await post({ action: "edit", ...ask }, "")).status).toBe(401);

    const seen = await post({ action: "preview", ...ask });
    expect(seen.status).toBe(200);
    expect(seen.body.rows).toHaveLength(1);
    expect(seen.body.rows[0]).toMatchObject({ user: "ali-5m", then: { exit: 102, reason: "trailing_stop" }, overlaps: 0 });
    expect(seen.body.others).toHaveLength(1); // omar has no such trade
    expect(seen.body.others[0]).toMatchObject({ user: "sara-5m", id: ids["sara-5m"], then: { exit: 102 } });

    const done = await post({ action: "edit", mode: "trail", value: 1, trades: USERS.slice(0, 2).map((user) => ({ user, id: ids[user] })) });
    expect(done.status).toBe(200);
    expect(done.body.results.map((r: { error: string }) => r.error)).toEqual(["", ""]);
    expect(done.body).toMatchObject({ user: "ali-5m", wins: 1, losses: 0 });
    expect(done.body.trades[0].edited).toMatchObject({ mode: "trail", reason: "stop_loss" });
    expect(done.body.balance).toBeCloseTo(10_020, 6);
    expect(await db.asUser("sara-5m", async () => (await load()).balance())).toBeCloseTo(10_040, 6);
  });

  it("refuses what it cannot do", async () => {
    const id = await db.asUser("ali-5m", () => closed(98, "stop_loss", 21));
    const trades = [{ user: "ali-5m", id }];
    expect((await post({ action: "edit", mode: "free", trades })).status).toBe(400);
    expect((await post({ action: "edit", mode: "trail", value: 99, trades })).status).toBe(400);
    expect((await post({ action: "edit", mode: "be", trades })).status).toBe(400);
    expect((await post({ action: "edit", mode: "sl", trades: [] })).status).toBe(400);
    expect((await post({ action: "edit", mode: "sl", trades: [{ user: "nobody", id }] })).status).toBe(404);
    expect((await post({ action: "edit", mode: "sl", trades: Array(51).fill(trades[0]) })).status).toBe(400);
    const same = await post({ action: "edit", mode: "sl", trades });
    expect(same.status).toBe(409);
    expect(same.body.error).toBe("The result would be the same as now.");
  });
});
