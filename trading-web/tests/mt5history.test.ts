// SPDX-License-Identifier: GPL-3.0-or-later
// The history of an account's MT5 (lib/mt5trades.ts, lib/mt5history.ts and the
// two /history addresses): deals made into closed trades and figures, how they
// come in part by part, and who may read them. A fresh JSON database file.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { figures, inOrder, readDeal, toUtc, tradesCsv, tradesOf, type Deal } from "@/lib/mt5trades";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-mt5history-"));
const FILE = path.join(dir, "test.json");
process.env.DATABASE_FILE = FILE;
process.env.SESSION_SECRET = "a test secret that is long enough for sealing";
process.env.ADMIN_PASSWORD = "a test admin password";
process.env.MFA_REQUIRED = "0";
process.env.MARKET_SOURCE = "demo";
delete process.env.OANDA_TOKEN;
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const T0 = Date.UTC(2026, 11, 1, 10), MIN = 60_000, DAY = 86_400_000;
const all = { since: 0, market: "", by: "" as const, tz: 0 };
const same = (ms: number) => ms;
let ticket = 1000;
type Part = Partial<{ at: number; type: number; entry: number; pos: string; sym: string; lots: number; price: number; profit: number; com: number; swap: number; fee: number; sl: number; tp: number; reason: number; bot: number; text: string }>;
const deal = (p: Part): Deal => [String(++ticket), p.at ?? T0, p.type ?? 0, p.entry ?? 0, p.pos ?? "1", p.sym ?? "XAUUSD", p.lots ?? 1, p.price ?? 100, p.profit ?? 0, p.com ?? 0, p.swap ?? 0, p.fee ?? 0, p.sl ?? 0, p.tp ?? 0, p.reason ?? 3, p.bot ?? 1, p.text ?? ""];
const paid = (amount: number, at = T0 - DAY) => deal({ type: 2, pos: "0", sym: "", lots: 0, price: 0, profit: amount, at, reason: 0, bot: 0, text: "Deposit" });
// A buy at 100 with its stop at 90 and target at 120, closed at 'price'.
const trade = (pos: string, at: number, price: number, profit: number, close: Part = {}, open: Part = {}) => [
  deal({ pos, at, sl: 90, tp: 120, com: -1, text: `Apex #${pos} M7A`, ...open }),
  deal({ pos, at: at + 30 * MIN, type: 1, entry: 1, price, profit, com: -1, sl: 90, tp: 120, reason: profit > 0 ? 5 : 4, ...close }),
];
const line = (d: Deal) => `D|${d.join("|")}`;

describe("closed trades from deals", () => {
  it("joins what belongs to one position, with all its costs", () => {
    const [t] = tradesOf([
      deal({ pos: "7", lots: 0.4, price: 100, com: -2, sl: 90, text: "Apex #12 M8B" }), deal({ pos: "7", at: T0 + MIN, lots: 0.6, price: 101, com: -3 }),
      deal({ pos: "7", at: T0 + 60 * MIN, type: 1, entry: 1, lots: 1, price: 105, profit: 44, com: -5, swap: -1.5, fee: -0.5, reason: 0 }),
    ]);
    expect(t).toMatchObject({ id: "7", ref: 12, model: "8B", bot: true, side: "buy", lots: 1, close: 105, profit: 44, costs: -12, net: 32, reason: "manual", win: true, part: false, openedAt: T0, closedAt: T0 + 60 * MIN });
    expect(t.open).toBeCloseTo(100.6, 9);
  });

  it("leaves open trades out, and shows the closed part of one that is half closed", () => {
    expect(tradesOf([deal({ pos: "1" })])).toEqual([]);
    const [t] = tradesOf([deal({ pos: "2", type: 1, lots: 1 }), deal({ pos: "2", at: T0 + MIN, type: 0, entry: 1, lots: 0.3, price: 98, profit: 60 })]);
    expect(t).toMatchObject({ side: "sell", lots: 0.3, part: true, net: 60 });
  });

  it("tells why each closed; a stop at the entry is a break-even, which counts as won", () => {
    const why = (close: Part, open: Part = {}) => { const t = tradesOf(trade("1", T0, close.price ?? 100, close.profit ?? 0, close, open))[0]; return [t.reason, t.win]; };
    expect(why({ price: 120, profit: 20, reason: 5 })).toEqual(["take_profit", true]);
    expect(why({ price: 90, profit: -10, reason: 4, sl: 90 })).toEqual(["stop_loss", false]);
    expect(why({ price: 99.9, profit: -0.1, reason: 4, sl: 100 })).toEqual(["break_even", true]);
    expect(why({ price: 110, profit: 10, reason: 4, sl: 110 })).toEqual(["trailing_stop", true]);
    expect(why({ price: 100.5, profit: 0.5, reason: 4, sl: 100.5 })).toEqual(["break_even", true]); // nothing left after costs
    expect(why({ type: 0, price: 101, profit: -1, reason: 4, sl: 100 }, { type: 1, sl: 110 })).toEqual(["break_even", true]);
    expect(why({ type: 0, price: 105, profit: -5, reason: 4, sl: 105 }, { type: 1, sl: 110 })).toEqual(["stop_loss", false]);
    expect(why({ price: 80, profit: -20, reason: 6 })).toEqual(["stop_out", false]);
    expect(why({ price: 101, profit: 5, reason: 1 })).toEqual(["manual", true]);
  });

  it("knows a trade whose opening is older than what is kept", () => {
    expect(tradesOf([deal({ pos: "3", type: 1, entry: 1, price: 105, profit: 5, reason: 4, sl: 105, bot: 0 })])[0]).toMatchObject({ side: "buy", open: 0, openedAt: 0, bot: false, reason: "stop_loss", part: false });
  });

  it("reads the EA's lines, and nothing that is not one", () => {
    const d = trade("5", T0, 120, 20)[0];
    expect(readDeal(line(d))).toEqual(d);
    for (const bad of ["", "D|1|2", line(d).replace(/^D\|\d+/, "D|x"), line(d).replace(String(T0), "0"), `P${line(d).slice(1)}`]) expect(readDeal(bad)).toBeNull();
    expect([deal({ at: 5 }), deal({ at: 3 }), ["99", ...deal({ at: 3 }).slice(1)] as unknown as Deal].sort(inOrder).map((x) => [x[1], x[0].length])).toEqual([[3, 2], [3, 4], [5, 4]]);
  });
});

describe("the broker's clock", () => {
  const winter = Date.UTC(2026, 11, 29), summer = Date.UTC(2026, 6, 15);
  it("two hours ahead in winter means three in summer", () => {
    for (const [ahead, now] of [[7200, winter], [10_800, summer]] as const) {
      expect(toUtc(ahead, now)(Date.UTC(2026, 6, 1, 13))).toBe(Date.UTC(2026, 6, 1, 10));
      expect(toUtc(ahead, now)(Date.UTC(2026, 11, 1, 12))).toBe(Date.UTC(2026, 11, 1, 10));
      // The days around the change (8 March and 1 November 2026).
      expect(toUtc(ahead, now)(Date.UTC(2026, 2, 6, 12))).toBe(Date.UTC(2026, 2, 6, 10));
      expect(toUtc(ahead, now)(Date.UTC(2026, 2, 9, 12))).toBe(Date.UTC(2026, 2, 9, 9));
      expect(toUtc(ahead, now)(Date.UTC(2026, 9, 30, 12))).toBe(Date.UTC(2026, 9, 30, 9));
      expect(toUtc(ahead, now)(Date.UTC(2026, 10, 2, 12))).toBe(Date.UTC(2026, 10, 2, 10));
    }
  });
  it("any other clock stays as it is", () => {
    expect(toUtc(0, winter)(summer)).toBe(summer);
    expect(toUtc(10_800, winter)(summer)).toBe(summer - 10_800_000);
  });
});

describe("the figures", () => {
  // 1000 paid in; +100, −50, −50, +30 (net, on two markets), 500 paid in between, 200 taken out at the end.
  const deals = [
    paid(1000), ...trade("1", T0, 120, 102), ...trade("2", T0 + DAY, 90, -48), paid(500, T0 + DAY + 60 * MIN), ...trade("3", T0 + 2 * DAY, 110, -48, { type: 0, sl: 110, sym: "EURUSD" }, { type: 1, sl: 110, sym: "EURUSD" }),
    ...trade("4", T0 + 3 * DAY, 103, 32, { reason: 0, bot: 0 }, { bot: 0, text: "" }), deal({ type: 2, pos: "0", sym: "", lots: 0, price: 0, profit: -200, at: T0 + 4 * DAY, text: "Withdrawal" }), deal({ type: 3, pos: "0", sym: "", lots: 0, profit: 50, at: T0 + 5 * DAY }),
  ];
  it("count what the trades made; money paid in or out is told apart", () => {
    const f = figures(deals, same, all), s = f.stats;
    expect(s).toMatchObject({ trades: 4, wins: 2, losses: 2, winRate: 50, net: 30, grossProfit: 130, grossLoss: 100, profitFactor: 1.3, expectancy: 7.5, avgWin: 65, avgLoss: -50, best: 100, worst: -50, drawdown: 101, winStreak: 1, lossStreak: 2, holdMinutes: 30, lots: 4, commission: -8, swap: 0, deposits: 1500, withdrawals: 200, other: 0 });
    // 1000 → 1100 → 1050, then with the 500 paid in 1550 → 1500 → 1499 (a commission) → 1530.
    expect(s.growthPct).toBeCloseTo(((1050 / 1000) * (1530 / 1550) - 1) * 100, 6);
    expect(s.drawdownPct).toBeCloseTo((1 - (1050 / 1100) * (1499 / 1550)) * 100, 6);
    expect(f.curve[0].v).toBe(0);
    expect(f.curve[f.curve.length - 1]).toEqual({ t: T0 + 4 * DAY, v: 1330 });
    expect(f.markets).toEqual([{ name: "XAUUSD", trades: 3, wins: 2, net: 80 }, { name: "EURUSD", trades: 1, wins: 0, net: -50 }]);
    expect(f.models).toEqual([{ name: "7A", trades: 3, wins: 1, net: 0 }]);
    expect(s.buys).toEqual({ name: "buy", trades: 3, wins: 2, net: 80 });
    expect(s.sells).toEqual({ name: "sell", trades: 1, wins: 0, net: -50 });
    expect(f.steps).toEqual({ by: "day", list: [["2026-12-01", 100, 1], ["2026-12-02", -50, 0], ["2026-12-03", -50, 0], ["2026-12-04", 30, 1]].map(([name, net, wins]) => ({ name, net, wins, trades: 1 })) });
    expect(f.money.map((m) => [m.kind, m.amount])).toEqual([["credit", 50], ["withdrawal", -200], ["deposit", 500], ["deposit", 1000]]);
  });

  it("follow the period, the market and who placed the trades", () => {
    const late = figures(deals, same, { ...all, since: T0 + 2 * DAY });
    expect(late.stats).toMatchObject({ trades: 2, net: -20, deposits: 0, withdrawals: 200 });
    expect(late.curve[0].v).toBe(1550);
    const gold = figures(deals, same, { ...all, market: "XAUUSD" });
    expect(gold).toMatchObject({ isBalance: false, stats: { trades: 3, net: 80, growthPct: null, drawdownPct: null, drawdown: 50, commission: -6 } });
    expect(gold.curve.map((p) => p.v)).toEqual([0, 100, 50, 80]);
    expect(figures(deals, same, { ...all, by: "hand" }).trades.map((t) => t.id)).toEqual(["4"]);
    expect(figures(deals, same, { ...all, by: "bot" }).stats.trades).toBe(3);
    // The day is the reader's own: 23:30 in London is the next day in Karachi.
    const night = [paid(100), ...trade("9", Date.UTC(2026, 11, 5, 23), 120, 10)];
    expect(figures(night, same, { ...all, tz: 300 }).steps.list[0].name).toBe("2026-12-06");
  });

  it("stand with nothing, with only wins, and with a long history", () => {
    expect(figures([], same, all)).toMatchObject({ curve: [], trades: [], stats: { trades: 0, winRate: null, profitFactor: null, best: null, net: 0, drawdown: 0, growthPct: null } });
    expect(figures(trade("1", T0, 120, 20), same, all).stats).toMatchObject({ profitFactor: null, lossStreak: 0, winStreak: 1 });
    const long = [paid(100_000, T0 - 900 * DAY), ...Array.from({ length: 4900 }, (_, i) => trade(String(i + 1), T0 - 800 * DAY + i * 200 * MIN, i % 3 ? 120 : 90, i % 3 ? 12 : -18)).flat()];
    const f = figures(long, same, all), net = 4900 / 3 | 0;
    expect(f.curve.length).toBeLessThanOrEqual(1500);
    expect(f.curve[f.curve.length - 1].v).toBeCloseTo(100_000 + f.stats.net, 2);
    expect(f.stats.losses).toBe(net + 1);
    expect(f.steps.by).toBe("month");
    expect(f.steps.list.reduce((n, g) => n + g.trades, 0)).toBe(4900);
  });

  it("make a file that no name can turn into a formula", () => {
    const csv = tradesCsv(tradesOf([deal({ pos: "1", sym: "=1+1" }), deal({ pos: "1", type: 1, entry: 1, sym: '=cmd|"x",1', price: 101, profit: 1, at: T0 + MIN })]), 300);
    expect(csv.split("\r\n")).toHaveLength(3);
    expect(csv).toContain(`"'=cmd|""x"",1"`);
    expect(csv).toContain("2026-12-01 15:01:00");
  });
});

describe("how it comes in, and who reads it", () => {
  let mt5: typeof import("@/lib/mt5host"), hist: typeof import("@/lib/mt5history"), db: typeof import("@/lib/db"), own: typeof import("@/app/api/mt5account/history/route"), admin: typeof import("@/app/api/admin/mt5/history/route");
  const cookies: Record<string, string> = {};
  let adminCookie = "", now = Date.now();
  const machine = { name: "VPS", os: "Windows", cpus: 4, cpuPct: 5, ramMb: 8192, freeRamMb: 5000, freeDiskGb: 60 };
  let broker: Deal[] = []; // what the account's MT5 has
  let asked = "0|0";
  // The EA: what comes after the deal it was told, a hundred at a time.
  const status = (login: string) => {
    const [ms, id] = asked.split("|"), at = broker.findIndex((d) => d[0] === id), from = at >= 0 ? at + 1 : broker.findIndex((d) => d[1] >= Number(ms));
    const rest = from < 0 ? [] : broker.slice(from), part = rest.slice(0, 100);
    return [`S|r|1.04|${Math.round(now / 1000)}|${login}|Demo-Server|A Broker|demo|USD|1234.00|1234.00|1234.00||1|3|0|1|GOLD`, `L|${Math.round(now / 1000)}|started`, `T|${broker.length}|${rest.length - part.length}|7200|0|${asked}`, ...part.map(line)].join("\n");
  };
  const round = async (user: string, login = "5012345") => {
    now += 4000;
    const said = status(login), out = (await mt5.hear({ now, version: "1.2", machine, accounts: { [user]: { state: "running", status: said } } }, now)).accounts.find((a) => a.id === user)!;
    asked = /^H\|(.+)$/m.exec(out.lines)![1];
    return out;
  };
  const get = async (route: { GET: (r: Request) => Promise<Response> }, query: string, cookie: string) => route.GET(new Request(`http://localhost/trading/api/x?${query}`, { headers: { cookie } }));
  const seen = async (user: string, query = "") => ((await (await get(own, query, cookies[user])).json()) as { history: import("@/lib/mt5history").Mt5HistoryView | null }).history;

  beforeAll(async () => {
    [mt5, hist, db, own, admin] = await Promise.all([import("@/lib/mt5host"), import("@/lib/mt5history"), import("@/lib/db"), import("@/app/api/mt5account/history/route"), import("@/app/api/admin/mt5/history/route")]);
    const accounts = await import("@/lib/accounts"), login = await import("@/app/api/login/route");
    const post = (body: unknown) => new Request("http://localhost/trading/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    for (const name of ["ann", "bob"]) {
      expect(await accounts.createAccount(name, "a long password 1")).toBe("");
      cookies[name] = ((await login.POST(post({ username: name, password: "a long password 1" }))).headers.get("set-cookie") ?? "").split(";")[0];
      expect(await mt5.setLogin(name, { login: name === "ann" ? "5012345" : "5099999", server: "Demo-Server", password: "x1" })).toBe("");
    }
    adminCookie = ((await (await import("@/app/api/admin/login/route")).POST(post({ password: process.env.ADMIN_PASSWORD }))).headers.get("set-cookie") ?? "").split(";")[0];
  });

  it("part by part, each asked for at once, and then only what is new", async () => {
    expect(await seen("ann")).toMatchObject({ at: 0, have: 0, count: 0 });
    broker = [paid(1000, now - 50 * DAY), ...Array.from({ length: 125 }, (_, i) => trade(String(i + 1), now - 20 * DAY + i * 60 * MIN, 120, 12)).flat()];
    expect((await round("ann")).full).toBe(true);
    expect(await seen("ann")).toMatchObject({ have: 100, total: 251 });
    expect((await round("ann")).full).toBe(true);
    expect((await round("ann")).full).toBe(false);
    expect(await seen("ann")).toMatchObject({ have: 251, total: 251, count: 125, login: "5012345", all: ["XAUUSD"], stats: { net: 1250, deposits: 1000 } });
    broker.push(...trade("200", now - 60 * MIN, 90, -8));
    await round("ann");
    const h = (await seen("ann", "days=7&limit=10"))!;
    expect(h).toMatchObject({ have: 253, count: 1, trades: [{ id: "200", net: -10 }] });
    expect(h.trades[0].closedAt).toBe(broker.at(-1)![1] - 7_200_000); // the broker's clock is two hours ahead (in December)
  });

  it("an old answer is not taken for a new one, and a restart of the site loses nothing", async () => {
    const before = await seen("ann");
    const old = asked;
    asked = "0|0"; // the EA has not read the newest question yet
    await round("ann");
    expect(asked).toBe(old);
    expect(await seen("ann")).toMatchObject({ have: before!.have, count: before!.count });
    await db.saveNow();
    mt5.forgetMemory(); hist.forgetHistoryMemory();
    expect(await seen("ann")).toMatchObject({ have: before!.have, count: before!.count, stats: before!.stats });
    await round("ann");
    expect(await seen("ann")).toMatchObject({ have: before!.have });
  });

  it("reads all of it again when the broker has another number of deals, but only once", async () => {
    broker.splice(3, 0, ...trade("300", broker[2][1] + 1, 120, 7)); // came late, older than what was told
    now += 2 * 3_600_000;
    for (let i = 0; i < 6; i++) await round("ann");
    expect(await seen("ann")).toMatchObject({ have: broker.length, total: broker.length, count: 127 });
    broker.splice(1, 2); // two are gone at the broker
    now += 2 * 3_600_000;
    for (let i = 0; i < 6; i++) await round("ann");
    expect(await seen("ann")).toMatchObject({ have: broker.length, count: 126 });
  });

  it("only its own account reads it, and the admin", async () => {
    expect(await seen("bob")).toMatchObject({ login: "5099999", have: 0, count: 0 });
    expect(await seen("bob", "user=ann")).toMatchObject({ login: "5099999", count: 0 });
    expect((await get(own, "", "")).status).toBe(401);
    for (const cookie of ["", cookies.ann, cookies.bob]) expect((await get(admin, "user=ann", cookie)).status).toBe(401);
    expect((await (await get(admin, "user=ann", adminCookie)).json()).history).toMatchObject({ login: "5012345", count: 126 });
    const file = await get(own, "csv=1&tz=300", cookies.ann);
    expect(file.headers.get("content-disposition")).toMatch(/^attachment; filename="mt5-5012345-\d{4}-\d\d-\d\d\.csv"$/);
    expect((await file.text()).trim().split("\r\n")).toHaveLength(127);
  });

  it("another MT5 login starts anew, and disconnecting forgets it", async () => {
    expect(await mt5.setLogin("ann", { login: "5012346", server: "Demo-Server", password: "x2" })).toBe("");
    expect(await seen("ann")).toMatchObject({ login: "5012346", at: 0, have: 0 });
    await round("ann", "5012345"); // the old one still says something
    expect(await seen("ann")).toMatchObject({ have: 0 });
    asked = "0|0"; broker = [paid(50, now - DAY)];
    await round("ann", "5012346");
    expect(await seen("ann")).toMatchObject({ have: 1, stats: { deposits: 50 } });
    await mt5.forgetMt5("ann");
    expect(await seen("ann")).toBeNull();
    expect((await get(own, "csv=1", cookies.ann)).status).toBe(404);
    await db.saveNow();
    expect(JSON.parse(fs.readFileSync(FILE, "utf8")).users.ann.kv["mt5:history"]?.value ?? null).toBeNull();
  });
});
