// SPDX-License-Identifier: GPL-3.0-or-later
// The stop of an open trade set by hand on the admin dashboard (lib/bot.ts
// changeStop, app/api/admin/positions): back to the first stop, to the entry,
// to a trailing stop, and back to the account's own rules. It holds against
// those rules until it is changed. A close at break-even counts as won.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { Candle, MarketSource } from "@/lib/market/types";
import { handStop, startTrail, stepStop, stoppedAs } from "@/lib/trail";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-hand-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
process.env.ADMIN_PASSWORD = "a test admin password";
delete process.env.OANDA_TOKEN;
delete process.env.MARKET_SOURCE;

const MIN = 60_000;
const feeds: Record<string, Candle[]> = {};
let reads = 0;
const source: MarketSource = {
  name: "oanda",
  label: "Scripted",
  markets: () => ["XAUUSD", "XAGUSD", "EURUSD", "GBPUSD", "USOIL"],
  candles: async (symbol, interval, count, before) => {
    if (interval === "1m") reads++;
    return (feeds[`${symbol}@${interval}`] ?? []).filter((c) => !before || c.openTime < before).slice(-count);
  },
  ticker: async (symbol) => ({ symbol, price: feeds[`${symbol}@1m`]?.at(-1)?.close ?? 0, high: 0, low: 0, changePct: 0 }),
};

const RULES = { trailR: 1, bePct: 50 };

describe("where a stop set by hand goes", () => {
  const buy = { isLong: true, entry: 100, stop: 98, takeProfit: 106 };
  const sell = { isLong: false, entry: 100, stop: 103, takeProfit: 91 };

  it("break-even: at the entry, only in profit, and it stays there whatever the account's rules say", () => {
    const t = startTrail(buy)!;
    expect(handStop(buy, t, "be", 99.5).error).toContain("Not in profit yet");
    expect(handStop(buy, t, "be", 100).error).toContain("Not in profit yet"); // at the entry itself it would close at once
    const be = handStop(buy, t, "be", 101);
    expect(be).toMatchObject({ error: "", stop: 100, trail: { mode: "be", locked: 0, first: 98 } });
    expect(stepStop(buy, 100, be.trail, 105, 104, RULES, 0)).toEqual({ stop: 100, event: "" }); // 2.5R: no lock
    expect(be.trail.best).toBe(105);
    expect(stoppedAs(be.trail, 100)).toBe("break_even");
  });

  it("back to the first stop, also from +1R locked, and it stays there", () => {
    const t = { first: 98, risk: 2, best: 103, locked: 1 };
    const sl = handStop({ ...buy, stop: 102 }, t, "sl", 102.5);
    expect(sl).toMatchObject({ error: "", stop: 98, trail: { mode: "sl", locked: -1 } });
    expect(stepStop(buy, 98, sl.trail, 105.9, 102, RULES, 0)).toEqual({ stop: 98, event: "" });
    expect(stoppedAs(sl.trail, 98)).toBe("stop_loss");
    expect(handStop({ ...buy, stop: 97 }, t, "sl", 97.9).error).toContain("past the first stop");
  });

  it("trailing: follows the price from now on at the distance chosen, never back; mirrored for a sell", () => {
    const at1 = handStop(buy, startTrail(buy)!, "trail", 101, 1);
    expect(at1).toMatchObject({ error: "", stop: 99, trail: { mode: "trail", r: 1, peak: 101, locked: -1 } });
    expect(stepStop(buy, 99, at1.trail, 101.5, 100.5, RULES, 0)).toEqual({ stop: 99.5, event: "" });
    expect(stepStop(buy, 99.5, at1.trail, 101, 99.8, RULES, 0)).toEqual({ stop: 99.5, event: "" }); // a pullback
    expect(stoppedAs(at1.trail, 99.5)).toBe("trailing_stop");
    expect(stepStop(buy, 99.5, at1.trail, 104.2, 101, RULES, 0)).toEqual({ stop: 102.2, event: "locked" });
    expect(at1.trail.locked).toBe(1);
    // In loss, 1R behind the price is past the first stop: it does not move away.
    const losing = handStop(buy, startTrail(buy)!, "trail", 99, 1);
    expect(losing.stop).toBe(98);
    expect(stoppedAs(losing.trail, 98)).toBe("stop_loss"); // it never moved
    const short = handStop(sell, startTrail(sell)!, "trail", 97, 0.5);
    expect(short.stop).toBe(98.5);
    expect(stepStop(sell, 98.5, short.trail, 97.5, 95.5, RULES, 0).stop).toBe(97);
    expect(handStop(buy, startTrail(buy)!, "trail", 101, 0).error).toContain("between");
    expect(handStop(buy, startTrail(buy)!, "trail", 101, NaN).error).toContain("between");
  });

  it("the account's rules again: from the price now, not from what it did meanwhile", () => {
    // The price had been at 2R (104) and is at 100.4: 1R behind the best would be past the price.
    const t = { first: 98, risk: 2, best: 104, locked: -1, mode: "sl" as const };
    const auto = handStop(buy, t, "auto", 100.4);
    expect(auto).toMatchObject({ error: "", stop: 98 });
    expect(auto.trail).toEqual({ first: 98, risk: 2, best: 100.4, locked: -1 });
    expect(stepStop(buy, 98, auto.trail, 100.6, 100.2, RULES, 0)).toEqual({ stop: 98, event: "" });
    expect(stepStop(buy, 98, auto.trail, 102.1, 101, RULES, 0)).toEqual({ stop: 102, event: "locked" });
  });
});

describe("on the accounts", () => {
  let bot: typeof import("@/lib/bot");
  let settings: typeof import("@/lib/settings");
  let db: typeof import("@/lib/db");
  let alerts: typeof import("@/lib/alerts");
  let route: typeof import("@/app/api/admin/positions/route");
  let cookie = "";
  const base = Math.floor(Date.now() / MIN) * MIN - 30 * MIN;
  const USERS = ["ali-5m", "sara-5m"];

  beforeAll(async () => {
    (await import("@/lib/market")).setTestSource(source);
    bot = await import("@/lib/bot");
    settings = await import("@/lib/settings");
    db = await import("@/lib/db");
    alerts = await import("@/lib/alerts");
    route = await import("@/app/api/admin/positions/route");
    const accounts = await import("@/lib/accounts");
    for (const u of USERS) expect(await accounts.createAccount(u, "a long password")).toBe("");
    const login = await import("@/app/api/admin/login/route");
    const r = await login.POST(new Request("http://localhost/trading/api/admin/login", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: "a test admin password" }) }));
    cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
  });

  const as = <T>(user: string, work: () => Promise<T>) => db.asUser(user, work);
  const account = async () => (await bot.loadAccount(await settings.loadSettings())).account;
  const position = async (id: number) => (await account()).positions().find((p) => p.id === id);
  // A buy at 100, stop 98 (R = 2), target 106, opened at minute 2.
  async function buy(symbol: string) {
    const acc = await bot.loadAccount(await settings.loadSettings());
    const r = acc.account.open(symbol, true, 1, 100, 98, 106, base + 2 * MIN + 10_000);
    expect(r.error).toBe("");
    await bot.saveAccount(acc.account, false, 0);
    return r.position.id;
  }
  function minutes(n: number, at: Record<number, [number, number, number, number]>): Candle[] {
    return Array.from({ length: n }, (_, i) => {
      const [open, high, low, close] = at[i] ?? [100, 100.2, 99.8, 100];
      return { openTime: base + i * MIN, open, high, low, close, volume: 100, closed: i < n - 1 };
    });
  }
  const post = async (body: unknown, c = cookie) => {
    const r = await route.POST(new Request("http://localhost/trading/api/admin/positions", {
      method: "POST", headers: { "Content-Type": "application/json", cookie: c }, body: JSON.stringify(body) }));
    return { status: r.status, body: await r.json() };
  };

  it("break-even by hand holds past 1R, closes there as break-even, and counts as won", async () => {
    await as("ali-5m", async () => {
      const id = await buy("EURUSD");
      const up = { 4: [100, 101, 99.9, 100.9] } as Record<number, [number, number, number, number]>;
      feeds["EURUSD@1m"] = minutes(5, up);
      expect(await bot.changeStop(id, "be")).toBe("");
      expect((await position(id))!.stop).toBe(100);
      // 1.5R: the account's trailing rule (1R, on by default) would lock +1R here.
      const more = { ...up, 5: [100.9, 103, 100.8, 102.9], 6: [102.9, 103, 102, 102.1] } as typeof up;
      feeds["EURUSD@1m"] = minutes(7, more);
      await bot.tick(true);
      expect((await position(id))!.stop).toBe(100);
      feeds["EURUSD@1m"] = minutes(9, { ...more, 7: [102, 102.1, 99.5, 99.6], 8: [99.6, 99.7, 99.4, 99.5] });
      await bot.tick(true);
      const acc = await account();
      const t = acc.trades().find((x) => x.id === id)!;
      expect(t.reason).toBe("break_even");
      expect(t.pnl).toBeCloseTo(0, 9);
      expect(acc.stats()).toMatchObject({ trades: 1, wins: 1, losses: 0, winRatePct: 100 });
      const { storyOf } = await import("@/lib/report");
      expect(storyOf(t, "EUR/USD", false).status).toBe("target"); // counted with the targets
      const said = (await db.activity(30)).map((r) => r.text);
      expect(said.some((x) => x.startsWith("Stop moved by the admin: BUY on EUR/USD") && x.includes("from 98 to the entry (break-even), 100."))).toBe(true);
    });
  });

  it("refuses break-even before the trade is in profit, and leaves the stop", async () => {
    await as("ali-5m", async () => {
      const id = await buy("GBPUSD");
      feeds["GBPUSD@1m"] = minutes(5, { 4: [100, 100.1, 99.2, 99.4] });
      expect(await bot.changeStop(id, "be")).toContain("Not in profit yet");
      expect((await position(id))!.stop).toBe(98);
      expect(await bot.changeStop(999_999, "be")).toBe("This trade is no longer open.");
      // The stop was reached a moment ago, before the bot's look: the bot closes it as it stood.
      feeds["GBPUSD@1m"] = minutes(7, { 4: [100, 100.1, 99.2, 99.4], 5: [99.4, 99.5, 97.9, 99.8], 6: [99.8, 101.5, 99.8, 101.4] });
      expect(await bot.changeStop(id, "be")).toContain("just reached this trade's stop or target");
      await bot.tick(true);
      expect((await account()).trades().find((x) => x.id === id)!.reason).toBe("stop_loss");
    });
  });

  it("from +1R back to the first stop: the rules do not pull it up again; then the rules again", async () => {
    await as("ali-5m", async () => {
      const id = await buy("XAGUSD");
      const up = { 4: [100.5, 102.6, 100.4, 102.5], 5: [102.5, 102.8, 102.3, 102.7] } as Record<number, [number, number, number, number]>;
      feeds["XAGUSD@1m"] = minutes(6, up);
      await bot.tick(true);
      expect((await position(id))!.stop).toBe(102);
      expect(await bot.changeStop(id, "sl")).toBe("");
      expect((await position(id))!.stop).toBe(98);
      const more = { ...up, 6: [102.7, 103.5, 100.5, 100.8] } as typeof up;
      feeds["XAGUSD@1m"] = minutes(7, more);
      await bot.tick(true);
      expect((await position(id))!.stop).toBe(98); // neither closed at 102 nor moved
      expect(await bot.changeStop(id, "auto")).toBe("");
      feeds["XAGUSD@1m"] = minutes(8, { ...more, 7: [100.8, 101.5, 100.7, 101.4] });
      await bot.tick(true);
      expect((await position(id))!.stop).toBe(98); // under 1R since: the 103.5 of before does not count
      feeds["XAGUSD@1m"] = minutes(9, { ...more, 7: [100.8, 101.5, 100.7, 101.4], 8: [101.4, 102.2, 101.3, 102.1] });
      await bot.tick(true);
      expect((await position(id))!.stop).toBe(102);
    });
  });

  it("the dashboard changes the same trade on several accounts at one price, tells the MT5 bridge, and says what it could not do", async () => {
    const ids: Record<string, number> = {};
    for (const u of USERS) ids[u] = await as(u, () => buy("XAUUSD"));
    feeds["XAUUSD@1m"] = minutes(5, { 4: [100, 101.6, 99.9, 101.5] });
    const trades = USERS.map((user) => ({ user, id: ids[user] }));
    expect((await post({ mode: "trail", trades }, "st_admin=nobody")).status).toBe(401);
    expect((await post({ mode: "close", trades })).status).toBe(400);
    expect((await post({ mode: "be", trades: [] })).status).toBe(400);
    reads = 0;
    const r = await post({ mode: "trail", r: 0.5, trades: [...trades, { user: "nobody", id: 1 }] });
    expect(r.status).toBe(200);
    expect(reads).toBe(1); // one reading of the price for both accounts
    expect(r.body.error).toBe("");
    expect(r.body.results.map((x: { error: string }) => x.error)).toEqual(["", "", "There is no such account."]);
    for (const u of USERS) {
      const a = r.body.accounts.find((x: { username: string }) => x.username === u);
      expect(a.positions.find((p: { id: number }) => p.id === ids[u])).toMatchObject({ stop: 100.5, stopMode: "trail", firstStop: 98, trail: { at: 101.5, active: true, r: 0.5 }, breakEven: null });
      const last = await as(u, async () => (await alerts.alertBox()).list.at(-1)!);
      expect(last).toMatchObject({ type: "stop", ref: ids[u], reason: "trail", sl: 100.5, trailR: 0.5 });
      expect(alerts.mt5Text([last], last.id, 0).split("\n")[1].split("|").slice(3, 7)).toEqual(["stop", String(ids[u]), "XAUUSD", "buy"]);
    }
    // It follows the price from there.
    feeds["XAUUSD@1m"] = minutes(6, { 4: [100, 101.6, 99.9, 101.5], 5: [101.5, 104, 101.4, 103.9] });
    await as("sara-5m", async () => {
      await bot.tick(true);
      expect((await position(ids["sara-5m"]))!.stop).toBe(103);
    });
    const none = await post({ mode: "be", trades: [{ user: "ali-5m", id: 424_242 }] });
    expect(none.status).toBe(409);
    expect(none.body.error).toBe("This trade is no longer open.");
  });
});
