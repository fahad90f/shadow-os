// SPDX-License-Identifier: GPL-3.0-or-later
// Capital.com's prices (lib/market/capital.ts) against a stand-in that answers
// as its API was measured to (tests/fixtures/capital-server.ts), and the
// admin's switch for them (lib/capital.ts). The clock is the test's own.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { capitalClient, capitalOn, capitalSource, CAPITAL_EPICS, forgetCapital, settleMs, useCapital, type CapitalLogin } from "@/lib/market/capital";
import { intervalMs, type Candle } from "@/lib/market/types";
import { capitalServer } from "./fixtures/capital-server";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-capital-"));
const FILE = path.join(dir, "test.json");
process.env.DATABASE_FILE = FILE;
process.env.SESSION_SECRET = "a test secret that is long enough for sealing";
delete process.env.OANDA_TOKEN;
delete process.env.MARKET_SOURCE;

const SEC = 1000, MIN = 60_000, HOUR = 60 * MIN;
const T = Date.UTC(2026, 11, 30, 12, 0); // a Wednesday
vi.useFakeTimers({ toFake: ["Date"], now: T });
const at = (t: number) => vi.setSystemTime(t);

let api = capitalServer(() => Date.now());
vi.stubGlobal("fetch", (url: string, init?: RequestInit) => api.fetch(url, init));
afterAll(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  fs.rmSync(dir, { recursive: true, force: true });
});

const LOGIN: CapitalLogin = { login: api.login, key: api.key, password: api.password, account: "demo" };
const on = (login = LOGIN) => useCapital({ on: true, login, epics: { ...CAPITAL_EPICS } });
beforeEach(() => {
  at(T);
  api = capitalServer(() => Date.now());
  forgetCapital(0); // (no waiting between requests)
  on();
});
// The candle as it is in the end.
const truth = (epic: string, interval: string, openTime: number) => api.bar(epic, intervalMs(interval), openTime)!;
function expectTrue(rows: Candle[], epic: string, interval: string): void {
  for (const c of rows) if (c.closed) expect({ t: c.openTime, open: c.open, high: c.high, low: c.low, close: c.close }).toEqual(((b) => ({ t: b.openTime, open: b.open, high: b.high, low: b.low, close: b.close }))(truth(epic, interval, c.openTime)));
}

describe("Capital.com's candles", () => {
  it("are read in pages of 1,000, by Bid, and then only the newest of them", async () => {
    at(T + 20 * SEC);
    const rows = await capitalSource().candles("XAUUSD", "1m", 5000);
    expect(rows).toHaveLength(5000);
    expect(api.count("/session")).toBe(1);
    expect(api.count("/prices/GOLD")).toBe(5);
    expect(api.calls.every((c) => c.host === "demo-api-capital.backend-capital.com")).toBe(true);
    for (const c of api.calls.filter((c) => c.path === "/prices/GOLD")) expect([c.query.from, Number(c.query.max) <= 1000]).toEqual([undefined, true]);
    expect(new Set(rows.map((c) => c.openTime)).size).toBe(5000);
    expect(rows[4999]).toMatchObject({ openTime: T, closed: false });
    expect(rows.slice(0, 4999).every((c) => c.closed)).toBe(true);
    expectTrue(rows, "GOLD", "1m");

    await capitalSource().candles("XAUUSD", "1m", 5000);
    expect(api.count("/prices/GOLD")).toBe(5); // a moment later: nothing asked
    at(T + 80 * SEC);
    const later = await capitalSource().candles("XAUUSD", "1m", 5000);
    expect(api.count("/prices/GOLD")).toBe(6);
    expect(Number(api.calls.filter((c) => c.path === "/prices/GOLD").at(-1)!.query.max)).toBeLessThan(6);
    expect(later.at(-2)).toMatchObject({ openTime: T, closed: true });
    expectTrue(later, "GOLD", "1m");
  });

  it("are closed only when their prices are final, whatever second they are read in", async () => {
    for (const [interval, seconds] of [["1m", 200], ["5m", 700], ["1h", 200], ["3m", 400]] as const) {
      forgetCapital(0);
      on();
      const step = intervalMs(interval), settle = settleMs(interval);
      let last = 0;
      for (let s = -30; s <= seconds; s += 7) {
        const now = T + s * SEC;
        at(now);
        const rows = await capitalSource().candles("EURUSD", interval, 300);
        expect(rows.length).toBe(300);
        expectTrue(rows, "EURUSD", interval);
        const open = rows.filter((c) => !c.closed);
        expect(open.length).toBeLessThanOrEqual(1); // never two the strategy would have to tell apart
        if (open.length) expect(open[0]).toBe(rows.at(-1));
        // Closed as soon as it is final, and every one of them there.
        const newest = rows.filter((c) => c.closed).at(-1)!.openTime;
        expect(newest).toBe(Math.floor((now - settle) / step) * step - step);
        expect(newest).toBeGreaterThanOrEqual(last);
        last = newest;
        for (let i = 1; i < rows.length; i++) expect(rows[i].openTime - rows[i - 1].openTime).toBeGreaterThanOrEqual(step);
      }
    }
  });

  it("show a chart the candle that has begun as well, also before it is listed", async () => {
    at(T + 3 * SEC);
    const rows = await capitalSource().chart!("EURUSD", "5m", 100);
    expect(rows.slice(-2).map((c) => [c.openTime, c.closed])).toEqual([[T - 5 * MIN, false], [T, false]]);
    expect(rows.at(-1)!.close).toBe(api.price("EURUSD"));
    expect(rows.at(-1)!.open).toBe(rows.at(-2)!.close);
    expect((await capitalSource().candles("EURUSD", "5m", 100)).at(-1)).toMatchObject({ openTime: T - 5 * MIN, closed: false });
  });

  it("are built of one-minute and one-hour candles where it has none", async () => {
    at(T + 30 * SEC);
    const three = await capitalSource().candles("XAUUSD", "3m", 500), two = await capitalSource().candles("XAUUSD", "2h", 200);
    expect([three.length, two.length]).toEqual([500, 200]);
    expectTrue(three, "GOLD", "3m");
    expectTrue(two, "GOLD", "2h");
    expect([...new Set(api.calls.map((c) => c.query.resolution).filter(Boolean))].sort()).toEqual(["HOUR", "MINUTE"]);
  });

  it("go on over a day without any, and end where its history does", async () => {
    at(Date.UTC(2026, 11, 28, 9, 0, 30)); // a Monday: the Saturday before has none
    api = capitalServer(() => Date.now(), 12);
    const rows = await capitalSource().candles("GBPUSD", "15m", 5000);
    expect(rows.length).toBeLessThan(1200);
    expect(rows.length).toBeGreaterThan(900);
    expectTrue(rows, "GBPUSD", "15m");
    const asked = api.count("/prices/");
    await capitalSource().candles("GBPUSD", "15m", 5000);
    expect(api.count("/prices/")).toBe(asked); // it is known that there are no more
  });

  it("are given from before a time", async () => {
    at(T + 30 * SEC);
    const before = T - 3000 * MIN;
    const rows = await capitalSource().candles("EURUSD", "1m", 700, before);
    expect(rows).toHaveLength(700);
    expect(rows.at(-1)!.openTime).toBe(before - MIN);
    expect(rows.every((c) => c.closed)).toBe(true);
    expectTrue(rows, "EURUSD", "1m");
  });

  it("are asked for once, however many ask at the same time", async () => {
    at(T + 30 * SEC);
    const all = await Promise.all(Array.from({ length: 12 }, () => capitalSource().candles("EURUSD", "5m", 900)));
    expect(new Set(all.map((r) => JSON.stringify(r))).size).toBe(1);
    expect([api.count("/session"), api.count("/prices/"), api.count("/markets")]).toEqual([1, 1, 1]);
  });
});

describe("Capital.com's price now", () => {
  it("is one request for every market", async () => {
    const all = await Promise.all(["XAUUSD", "EURUSD", "NAS100"].map((s) => capitalSource().ticker(s)));
    expect(all[1]).toEqual({ symbol: "EURUSD", price: api.price("EURUSD"), high: api.price("EURUSD") * 1.01, low: api.price("EURUSD") * 0.99, changePct: 0.42 });
    expect(api.count("/markets")).toBe(1);
    await expect(capitalSource().ticker("XAUGBP")).rejects.toMatchObject({ code: "unlisted" });
  });
});

describe("signing in to Capital.com", () => {
  it("is done again when the session has ended", async () => {
    await capitalSource().ticker("EURUSD");
    at(T + 11 * MIN);
    await capitalSource().candles("EURUSD", "5m", 10);
    expect(api.count("/session")).toBe(2);
  });

  it("is not tried again and again with a wrong key or password", async () => {
    for (const [change, words] of [[{ key: "ANOTHER-KEY" }, /does not know this API key/], [{ password: "wrong" }, /custom password/], [{ account: "live" as const }, /does not know this API key/]] as const) {
      api.calls.length = 0;
      on({ ...LOGIN, ...change });
      for (let i = 0; i < 3; i++) await expect(capitalSource().candles("EURUSD", "5m", 10)).rejects.toMatchObject({ code: "token", message: expect.stringMatching(words) });
      expect(api.calls.length).toBe(1);
      at(Date.now() + 11 * MIN);
      await expect(capitalSource().candles("EURUSD", "5m", 10)).rejects.toThrow();
      expect(api.calls.length).toBe(2);
    }
  });

  it("waits a little when it is told to, and says so when it cannot be reached", async () => {
    await capitalSource().ticker("EURUSD");
    api.busy = 2;
    expect(await capitalSource().candles("EURUSD", "5m", 10)).toHaveLength(10);
    at(T + 20 * SEC);
    api.down = true;
    await expect(capitalSource().candles("EURUSD", "5m", 10)).rejects.toMatchObject({ code: "network" });
    api.down = false;
    expect(await capitalSource().candles("EURUSD", "5m", 10)).toHaveLength(10);
  });

  it("stays under the requests allowed", async () => {
    vi.useRealTimers();
    try {
      const real = capitalServer(() => Date.now(), 3);
      api = real;
      forgetCapital(0.2); // a fifth of the time
      const client = capitalClient(LOGIN), began: number[] = [];
      await client.signIn();
      await Promise.all(Array.from({ length: 30 }, async () => began.push((await client.get("prices", "/prices/EURUSD", { resolution: "MINUTE", max: "1" })).began)));
      began.sort((a, b) => a - b);
      for (let i = 9; i < began.length; i++) expect(began[i] - began[i - 9]).toBeGreaterThanOrEqual(200); // 10 in 1,000 ms at most: 10 in 200
    } finally {
      vi.useFakeTimers({ toFake: ["Date"], now: T });
    }
  });
});

// ---- the admin's switch -------------------------------------------------------------

let db: typeof import("@/lib/db"), settings: typeof import("@/lib/settings"), bot: typeof import("@/lib/bot"), capital: typeof import("@/lib/capital"), row: typeof import("@/lib/capitalrow"), market: typeof import("@/lib/market");
const GIVEN = { login: api.login, key: api.key, password: api.password };
const settingsOf = (user: string) => db.asUser(user, () => settings.loadSettings());

describe("the admin's switch", () => {
  beforeAll(async () => {
    db = await import("@/lib/db");
    settings = await import("@/lib/settings");
    bot = await import("@/lib/bot");
    capital = await import("@/lib/capital");
    row = await import("@/lib/capitalrow");
    market = await import("@/lib/market");
    const accounts = await import("@/lib/accounts");
    for (const name of ["ann", "bob"]) expect(await accounts.createAccount(name, "a long password 1")).toBe("");
  });
  beforeEach(async () => {
    forgetCapital(0);
    row.forgetCapitalRow();
    process.env.OANDA_TOKEN = "a made-up token"; // the site reads OANDA until the switch
    const theirs = api.fetch;
    // OANDA's price of a market, asked to compare: the same but for a hair.
    api.fetch = async (url, init) => {
      const u = new URL(String(url));
      if (!u.host.endsWith("oanda.com")) return theirs(url, init);
      const name = decodeURIComponent(u.pathname).match(/instruments\/([A-Z0-9]+_[A-Z]+)\//)?.[1].replace("_", "") ?? "";
      const symbol = ({ NAS100USD: "NAS100", US30USD: "US30", WTICOUSD: "USOIL" } as Record<string, string>)[name] ?? name;
      const epic = CAPITAL_EPICS[symbol];
      if (!epic) return new Response("{}", { status: 404 });
      const p = String(api.price(epic) * 1.0002);
      return new Response(JSON.stringify({ candles: [0, 1].map((i) => ({ complete: i === 0, volume: 1, time: String((Date.now() - (1 - i) * 86_400_000) / 1000), mid: { o: p, h: p, l: p, c: p } })) }), { status: 200 });
    };
  });

  it("changes nothing by connecting; the login is kept sealed and never shown", async () => {
    expect((await settingsOf("ann")).source).toBe("oanda");
    expect(await capital.connectCapital({ ...GIVEN, key: "WRONG" })).toMatch(/does not know this API key/);
    expect(await capital.connectCapital({ ...GIVEN, password: "wrong" })).toMatch(/custom password/);
    expect(await capital.connectCapital({ login: "a" })).toMatch(/all three/);
    expect((await capital.capitalView()).connected).toBe(false);
    expect(await capital.connectCapital(GIVEN)).toBe("");
    await db.saveNow();
    const view = await capital.capitalView();
    expect(view).toMatchObject({ connected: true, on: false, account: "demo", error: "", other: "OANDA" });
    expect(view.markets.map((m) => m.epic)).toEqual(expect.arrayContaining(["GOLD", "US100", "OIL_CRUDE"]));
    expect(view.missing.map((m) => m.symbol)).toEqual(["XAUGBP"]);
    for (const text of [JSON.stringify(view), fs.readFileSync(FILE, "utf8")]) for (const secret of [GIVEN.key, GIVEN.password, GIVEN.login]) expect(text).not.toContain(secret);
    expect((await settingsOf("ann")).source).toBe("oanda");
    expect(market.availableSources()).toEqual(["oanda", "demo"]);
  });

  it("finds a key made for the live server too", async () => {
    api.account = "live";
    expect(await capital.connectCapital(GIVEN)).toBe("");
    expect((await capital.capitalView()).account).toBe("live");
    api.account = "demo";
    expect(await capital.connectCapital(GIVEN)).toBe("");
  });

  it("leaves out a market whose price is another one", async () => {
    api.offer = 1.2;
    expect(await capital.connectCapital(GIVEN)).toBe("");
    const view = await capital.capitalView();
    expect(view.markets).toEqual([]);
    expect(view.missing[0].why).toMatch(/another one/);
    api.offer = 1;
    expect(await capital.connectCapital(GIVEN)).toBe("");
  });

  it("moves every account with its markets, and back; a trade on a market it has not keeps the site where it is", async () => {
    const lists = { ann: ["EURUSD", "NAS100", "XAUGBP"], bob: ["XAUUSD", "GBPUSD"] };
    for (const [user, list] of Object.entries(lists)) await db.asUser(user, async () => {
      const s = await settings.loadSettings();
      await settings.saveSettings({ ...s, symbol: list[0], watchlist: { ...s.watchlist, oanda: list } });
    });
    const id = await db.asUser("ann", async () => {
      const acc = await bot.loadAccount(await settings.loadSettings());
      const r = acc.account.open("XAUGBP", true, 1, 3200, 3190, 3220, T, 80, "x", "[SBT Model 2] x", false);
      expect(r.ok).toBe(true);
      await bot.saveAccount(acc.account, false, 0);
      return r.position!.id;
    });
    expect(await capital.switchCapital(true)).toMatch(/ann has an open trade on XAU\/GBP/);
    expect((await settingsOf("ann")).source).toBe("oanda");
    expect((await capital.capitalView()).missing).toMatchObject([{ symbol: "XAUGBP", watched: ["ann"] }]);
    await db.asUser("ann", async () => {
      const acc = await bot.loadAccount(await settings.loadSettings());
      acc.account.close(id, 3200, T + 1, "by hand");
      await bot.saveAccount(acc.account, false, 0);
    });
    expect(await capital.switchCapital(true)).toBe("");
    const ann = await settingsOf("ann"), bob = await settingsOf("bob");
    expect([ann.source, ann.symbol, ann.watchlist.capital]).toEqual(["capital", "EURUSD", ["EURUSD", "NAS100"]]);
    expect([bob.source, bob.symbol, bob.watchlist.capital]).toEqual(["capital", "XAUUSD", ["XAUUSD", "GBPUSD"]]);
    expect(market.sourceFor("oanda").name).toBe("capital"); // nothing reads OANDA any more
    expect(await db.asUser("bob", async () => JSON.stringify(await db.activity(5)))).toContain("Capital.com");
    expect(await capital.disconnectCapital()).toMatch(/switch it off first/);
    // Another server instance (or this one after a restart) reads the same.
    forgetCapital(0);
    row.forgetCapitalRow();
    expect((await settingsOf("bob")).source).toBe("capital");
    expect(await market.sourceFor("capital").candles("XAUUSD", "5m", 10)).toHaveLength(10);

    expect(await capital.switchCapital(false)).toBe("");
    expect([(await settingsOf("bob")).source, (await settingsOf("bob")).watchlist.oanda]).toEqual(["oanda", ["XAUUSD", "GBPUSD"]]);
    expect(await capital.disconnectCapital()).toBe("");
    expect((await capital.capitalView()).connected).toBe(false);
  });

  it("does not go on when Capital.com does not answer, and says so when its login cannot be read", async () => {
    expect(await capital.connectCapital(GIVEN)).toBe("");
    api.down = true;
    expect(await capital.switchCapital(true)).toMatch(/could not be reached/);
    api.down = false;
    expect((await settingsOf("ann")).source).toBe("oanda");
    expect((await capital.capitalView()).error).toMatch(/could not be reached/);
    expect(await capital.switchCapital(true)).toBe("");
    expect((await capital.capitalView()).error).toBe("");
    const secret = process.env.SESSION_SECRET;
    process.env.SESSION_SECRET = "another secret that is long enough for sealing";
    forgetCapital(0);
    row.forgetCapitalRow();
    expect((await settingsOf("ann")).source).toBe("capital"); // never quietly OANDA's prices again
    await expect(market.sourceFor("capital").candles("EURUSD", "5m", 10)).rejects.toMatchObject({ code: "token", message: expect.stringMatching(/connect it again/) });
    process.env.SESSION_SECRET = secret;
    row.forgetCapitalRow();
  });

  it("has the scheduler wait until a candle that has just ended is final", async () => {
    row.forgetCapitalRow();
    await settingsOf("ann");
    expect(capitalOn()).toBe(true);
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: T + 2 * SEC });
    const run = bot.tickScheduled();
    await vi.advanceTimersByTimeAsync(10 * SEC);
    expect(api.count("/prices/")).toBe(0);
    let done = false;
    void run.finally(() => { done = true; });
    for (let i = 0; i < 400 && !done; i++) await vi.advanceTimersByTimeAsync(250);
    const r = await run;
    expect(r).toMatchObject({ ran: true, error: "" });
    // What the accounts were run on: every candle that had ended is a final one.
    const rows = await market.sourceFor("capital").candles("EURUSD", "5m", 50);
    expect(rows.filter((c) => c.closed).at(-1)!.openTime).toBe(T - 5 * MIN);
    expectTrue(rows, "EURUSD", "5m");
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date"], now: T });
  });
});
