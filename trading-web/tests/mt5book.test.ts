// SPDX-License-Identifier: GPL-3.0-or-later
// The connected MT5 account as the pages show it (lib/mt5book.ts, state.mt5):
// its balance, open trades, history and risk; when it is shown and when not; and
// that the website's own account, on which the bot decides, stays as it is.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-mt5book-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
process.env.SESSION_SECRET = "a test secret that is long enough for sealing";
process.env.ADMIN_PASSWORD = "a test admin password";
process.env.MFA_REQUIRED = "0";
process.env.MARKET_SOURCE = "demo";
delete process.env.OANDA_TOKEN;
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

let mt5: typeof import("@/lib/mt5host");
let hist: typeof import("@/lib/mt5history");
let book: typeof import("@/lib/mt5book");
let db: typeof import("@/lib/db");
let state: typeof import("@/lib/state");

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, AHEAD = 2 * HOUR; // the broker's clock, in December
const NOW = Date.UTC(2026, 11, 29, 14);
let ticket = 100;
type Row = (string | number)[];
const money = (at: number, amount: number, type = 2): Row => [++ticket, at + AHEAD, type, 0, 0, "", 0, 0, amount, 0, 0, 0, 0, 0, 0, 0, amount > 0 ? "Deposit" : "Withdrawal"];
const closed = (pos: number, at: number, profit: number, bot = 1): Row[] => [
  [++ticket, at - 30 * MIN + AHEAD, 0, 0, pos, "XAUUSD", 0.1, 4300, 0, -1, 0, 0, 4290, 4320, bot ? 3 : 0, bot, bot ? `Apex #${pos} M7A` : ""],
  [++ticket, at + AHEAD, 1, 1, pos, "XAUUSD", 0.1, 4300 + profit / 10, profit, -1, 0, 0, 4290, 4320, profit > 0 ? 5 : 4, bot, ""],
];
const DEALS: Row[] = [money(NOW - 9 * DAY, 1000), ...closed(1, NOW - 3 * DAY, 102), ...closed(2, NOW - 2 * DAY, -98), ...closed(3, NOW - 15 * HOUR, 52), ...closed(4, NOW - 3 * HOUR, -48, 0), ...closed(5, NOW - HOUR, 12)];
const BALANCE = 1000 + 100 - 100 + 50 - 50 + 10;
const MY_GOLD = "P|900001|6|XAUUSD|sell|0.12|4368.10|4375.80|4345.00|4364.56|42.50|1|-92.40\n";
const HAND = "P|900002|0|EURUSD|buy|0.50|1.17000|0.00000|0.00000|1.16990|-5.00|0|\n";
const SAFE = "P|900003|7|GBPUSD|buy|0.50|1.34000|1.34100|1.35000|1.34200|100.00|1|50.00\n";

const machine = { name: "VPS", os: "Windows Server 2025", cpus: 4, cpuPct: 5, ramMb: 8192, freeRamMb: 5000, freeDiskGb: 60 };
let asked: Record<string, string> = {};
async function told(user: string, f: { login: string; stop?: string; balance?: number; equity?: number; ccy?: string; open?: string; deals?: Row[]; now?: number }) {
  const now = f.now ?? NOW, deals = f.deals ?? [], from = asked[user] ?? "0|0", at = deals.findIndex((d) => String(d[0]) === from.split("|")[1]);
  const history = f.deals ? `T|${deals.length}|0|7200|0|${from}\n${deals.slice(at + 1).map((d) => `D|${d.join("|")}`).join("\n")}\n` : "";
  const status = `S|r|1.04|${Math.round(now / 1000)}|${f.login}|Demo-Server|A Broker|demo|${f.ccy ?? "EUR"}|${(f.balance ?? BALANCE).toFixed(2)}|${(f.equity ?? f.balance ?? BALANCE).toFixed(2)}|900.00|${f.stop ?? ""}|1|3|0|1|XAUUSD\n${f.open ?? ""}${history}`;
  const out = await mt5.hear({ now, version: "1.2", machine, accounts: { [user]: { state: "running", status } } }, now);
  asked[user] = /^H\|(.+)$/m.exec(out.accounts.find((a) => a.id === user)!.lines)![1];
}
const seen = (user: string, now = NOW) => book.mt5Book(user, now);

beforeAll(async () => {
  mt5 = await import("@/lib/mt5host");
  hist = await import("@/lib/mt5history");
  book = await import("@/lib/mt5book");
  db = await import("@/lib/db");
  state = await import("@/lib/state");
  const accounts = await import("@/lib/accounts");
  for (const name of ["ann", "bob"]) expect(await accounts.createAccount(name, "a long password 1")).toBe("");
  await mt5.newHostKey(NOW);
});

describe("the MT5 account the pages show", () => {
  it("is none without a login, and none before it has signed in at its broker", async () => {
    expect(await seen("ann")).toBeNull();
    expect(await mt5.setLogin("ann", { login: "5012345", server: "Demo-Server", password: "x1" }, NOW)).toBe("");
    expect(await seen("ann")).toBeNull();
    await mt5.hear({ now: NOW, version: "1.2", machine, accounts: { ann: { state: "starting" } } }, NOW);
    expect(await seen("ann")).toBeNull();
  });

  it("has its figures at once, and says while its history is still coming", async () => {
    await told("ann", { login: "5012345", equity: BALANCE });
    expect(await seen("ann")).toMatchObject({ login: "5012345", live: true, currency: "EUR", kind: "demo", balance: BALANCE, reading: true, trades: 0, winRate: null, net: 0, atRisk: 0, today: { net: 0, trades: 0 } });
    await told("ann", { login: "5012345", deals: DEALS });
    expect(await seen("ann")).toMatchObject({ reading: false, trades: 5 });
  });

  it("counts every trade of it, by hand too; a deposit is no profit", async () => {
    await told("ann", { login: "5012345", equity: BALANCE + 137.5, open: MY_GOLD + HAND + SAFE, deals: DEALS });
    const m = (await seen("ann"))!;
    expect(m).toMatchObject({ balance: 1010, equity: 1147.5, floating: 137.5, free: 900, trades: 5, wins: 3, losses: 2, winRate: 60, net: 10 });
    expect(m.growthPct).toBeCloseTo((1.1 * (1000 / 1100) * 1.05 * (1000 / 1050) * 1.01 - 1) * 100, 1);
    // Since 00:00 UTC: the one of 11:00 and the one of 13:00, not the one of 23:00 the day before.
    expect(m.today).toMatchObject({ net: -40, trades: 2, wins: 1 });
    expect(m.today.pct).toBeCloseTo((-40 / 1050) * 100, 6);
    expect(m.recent.map((t) => t.id)).toEqual(["5", "4", "3", "2", "1"]);
    expect(m.recent[1]).toMatchObject({ bot: false, net: -50 });
    expect(m.curve.at(-1)!.v).toBe(1010);
    // At its stop the gold loses 92.40; the pound's stop is already in profit; the euro has none.
    expect(m).toMatchObject({ atRisk: 92.4, noStop: 1, positions: [{ bot: true, atStop: -92.4 }, { bot: false, atStop: null, sl: 0 }, { atStop: 50 }] });
  });

  it("tells the drawdown with the open trades in it", async () => {
    const flat = async (equity: number) => { await told("ann", { login: "5012345", equity, deals: DEALS }); return (await seen("ann"))!; };
    const now = (await flat(1010)).belowPct;
    expect(now).toBeGreaterThan(0);
    const low = await flat(505); // half of it is lost in open trades
    expect(low.belowPct).toBeCloseTo(100 - (100 - now) / 2, 6);
    expect(low.drawdownPct).toBeCloseTo(low.belowPct, 9);
    expect((await flat(5000)).belowPct).toBe(0);
  });

  it("money the broker lends is neither balance nor open profit", async () => {
    const lent = [...DEALS, money(NOW - 30 * MIN, 200, 3)];
    await told("ann", { login: "5012345", equity: 1215, deals: lent });
    expect(await seen("ann")).toMatchObject({ balance: 1010, equity: 1215, floating: 5, net: 10 });
  });

  it("keeps its last figures while MT5 is away, and says so", async () => {
    await told("ann", { login: "5012345", stop: "offline", balance: 0, equity: 0, ccy: "", now: NOW + MIN }); // a terminal that has only just started
    expect(await seen("ann", NOW + MIN)).toMatchObject({ live: false, balance: 1010, equity: 1215, currency: "EUR", trades: 5 });
    await told("ann", { login: "5012345", equity: 1215, now: NOW + 2 * MIN });
    expect(await seen("ann", NOW + 2 * MIN)).toMatchObject({ live: true });
    expect(await seen("ann", NOW + 10 * MIN)).toMatchObject({ live: false, at: NOW + 2 * MIN, balance: 1010 }); // the VPS is silent
    // An account that has really been emptied is shown empty.
    await told("ann", { login: "5012345", balance: 0, equity: 0, now: NOW + 3 * MIN });
    expect(await seen("ann", NOW + 3 * MIN)).toMatchObject({ live: true, balance: 0, equity: 0, belowPct: 0 });
    await db.saveNow();
    mt5.forgetMemory(); hist.forgetHistoryMemory();
    expect(await seen("ann", NOW + 4 * MIN)).toMatchObject({ trades: 5, currency: "EUR" }); // after a restart of the site
  });

  it("an MT5 program of before says less, and nothing is made up", async () => {
    await told("ann", { login: "5012345", open: "P|900001|6|XAUUSD|sell|0.12|4368.10|4375.80|4345.00|4364.56|42.50\n" });
    expect(await seen("ann")).toMatchObject({ positions: [{ bot: true, atStop: null }], noStop: 0 });
  });

  it("reaches only its own account's pages, beside the website's own account", async () => {
    const pages = (user: string) => db.asUser(user, () => state.buildState());
    const ann = await pages("ann"), bob = await pages("bob");
    expect(ann.mt5).toMatchObject({ login: "5012345", trades: 5 });
    expect(bob.mt5).toBeNull();
    expect(ann.account).toEqual(bob.account); // the paper account, on which the bot decides, is not touched
    expect(ann.positions).toEqual([]);
    expect(JSON.stringify(ann)).not.toMatch(/password|installer/i);
    await mt5.forgetMt5("ann");
    expect((await pages("ann")).mt5).toBeNull();
  });

  it("is gone when the VPS is taken off the site", async () => {
    expect(await mt5.setLogin("bob", { login: "5099999", server: "Demo-Server", password: "x1" }, NOW)).toBe("");
    await told("bob", { login: "5099999" });
    expect(await seen("bob")).toMatchObject({ login: "5099999" });
    await mt5.revokeHostKey();
    expect(await seen("bob")).toBeNull();
  });
});
