// SPDX-License-Identifier: GPL-3.0-or-later
// The account's limits on its MT5 (lib/mt5limits.ts): the daily loss limit, the
// drawdown halt and the open positions, counted on the MT5's own money.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Deal } from "@/lib/mt5trades";
import type { Watch } from "@/lib/mt5limits";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-mt5limits-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
process.env.SESSION_SECRET = "a test secret that is long enough for sealing";
process.env.ADMIN_PASSWORD = "a test admin password";
process.env.MFA_REQUIRED = "0";
process.env.MARKET_SOURCE = "demo";
delete process.env.OANDA_TOKEN;
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

let lim: typeof import("@/lib/mt5limits");
let mt5: typeof import("@/lib/mt5host");
let hist: typeof import("@/lib/mt5history");
let db: typeof import("@/lib/db");
let settings: typeof import("@/lib/settings");
beforeAll(async () => {
  lim = await import("@/lib/mt5limits");
  mt5 = await import("@/lib/mt5host");
  hist = await import("@/lib/mt5history");
  db = await import("@/lib/db");
  settings = await import("@/lib/settings");
});

const S = 1000, MIN = 60 * S, HOUR = 60 * MIN, DAY = 24 * HOUR;
const NOON = Date.UTC(2026, 11, 29, 12);
const LIMITS = { dayPct: 3, belowPct: 10, open: 3 };

// An account that is looked at after everything that happens to it.
function account(limits = LIMITS) {
  let ticket = 100, now = NOON, floating = 0, credit = 0, w: Watch | null = null;
  const deals: Deal[] = [];
  const deal = (type: number, amount: number, at = now): void => { deals.push([String(++ticket), at, type, type < 2 ? 1 : 0, type < 2 ? String(ticket) : "", "", 0.1, 1, amount, 0, 0, 0, 0, 0, 0, 0, ""]); deals.sort((a, b) => a[1] - b[1] || Number(a[0]) - Number(b[0])); };
  const balance = () => deals.reduce((n, d) => n + (d[2] === 3 ? 0 : d[8]), 0);
  const a = {
    look(after = 2 * S, told: { balance?: number; deals?: Deal[] } = {}) {
      now += after;
      const b = told.balance ?? balance(), equity = b + floating + credit;
      w = lim.look(w, "1", "s", { now, balance: b, equity, deals: told.deals ?? [...deals], left: 0, utc: (ms) => ms }, limits);
      return { ...lim.verdict(w, equity, 0, limits, now), floors: lim.floors(w, limits), equity };
    },
    trade(amount: number, at?: number) { deal(1, amount, at); return a; },
    paid(amount: number, at?: number) { deal(2, amount, at); return a; },
    credit(amount: number) { credit += amount; deal(3, amount); return a; },
    open(profit: number) { floating = profit; return a; },
    at(ms: number) { now = ms; return a; },
    resume() { w = { ...w!, halted: 0, peak: balance() + floating + credit, since: now }; return a; },
    deals, balance, watch: () => w,
  };
  return a;
}

describe("the daily loss limit", () => {
  it("is reached at 3 % of the day's start, open trades included, and not a cent before", () => {
    const a = account().paid(1000, NOON - DAY);
    expect(a.look()).toMatchObject({ why: "", dayPct: 0, floors: { day: 970, below: 900 } });
    expect(a.trade(-20).look()).toMatchObject({ why: "", dayPct: 2 });
    expect(a.open(-9.99).look().why).toBe("");
    expect(a.open(-10).look()).toMatchObject({ why: "day", dayPct: 3, floors: { day: 970 } });
    expect(a.open(-5).look().why).toBe(""); // the open trade recovers: as on the website's account
  });

  it("starts anew at 00:00 UTC, from the equity of then", () => {
    const a = account().paid(1000, NOON - DAY);
    a.look();
    expect(a.trade(-40).look().why).toBe("day");
    expect(a.at(NOON + 12 * HOUR - 4 * S).look().why).toBe("day");
    expect(a.look(4 * S)).toMatchObject({ why: "", dayPct: 0, floors: { day: 931.2 } });
  });

  it("knows what was lost today before it first looked", () => {
    const a = account().paid(1000, NOON - DAY).trade(50, NOON - 13 * HOUR).trade(-25, NOON - 3 * HOUR);
    expect(a.look()).toMatchObject({ why: "" });
    expect(a.watch()!.start).toBe(1050);
    expect(a.trade(-6.5).look()).toMatchObject({ why: "day", dayPct: 3 });
  });

  it("money paid in or taken out is neither a gain nor a loss", () => {
    const a = account().paid(1000, NOON - DAY);
    a.look();
    a.trade(-20).look();
    expect(a.paid(-500).look()).toMatchObject({ why: "", dayPct: 2, equity: 480 }); // a withdrawal
    expect(a.look().why).toBe("");
    expect(a.trade(-10).look()).toMatchObject({ why: "day", dayPct: 3 });
    const b = account().paid(1000, NOON - DAY);
    b.look();
    b.trade(-29).look();
    expect(b.paid(1000).look().dayPct).toBeCloseTo(1.45, 9); // of 2,000 now
    expect(b.credit(500).look()).toMatchObject({ why: "" });
  });
});

describe("the drawdown halt", () => {
  it("halts at 10 % below the highest equity, and stays until it is resumed", () => {
    const a = account({ ...LIMITS, dayPct: 20 }).paid(1000, NOON - DAY);
    a.look();
    a.open(200).look();
    expect(a.open(0).trade(81).look()).toMatchObject({ why: "" });
    expect(a.trade(-1).look()).toMatchObject({ why: "halt", belowPct: expect.closeTo(10, 9), floors: { below: 1080 } });
    expect(a.trade(150).look().why).toBe("halt"); // it does not go on by itself
    expect(a.look(3 * DAY).why).toBe("halt");
    expect(a.resume().look()).toMatchObject({ why: "", belowPct: 0 });
    expect(a.trade(-124).look()).toMatchObject({ why: "halt" });
  });

  it("does not count what was lost before the MT5 was connected here", () => {
    const a = account().paid(10_000, NOON - 90 * DAY).trade(-6000, NOON - 60 * DAY);
    expect(a.look()).toMatchObject({ why: "", belowPct: 0, floors: { below: 3600 } });
  });

  it("a deposit does not hide it, and a withdrawal does not make one", () => {
    const a = account({ ...LIMITS, dayPct: 20 }).paid(1000, NOON - DAY);
    a.look();
    expect(a.trade(-50).look().belowPct).toBeCloseTo(5, 9);
    expect(a.paid(1000).look().belowPct).toBeCloseTo(5, 9);
    expect(a.paid(-1500).look()).toMatchObject({ why: "", belowPct: expect.closeTo(5, 9) });
    expect(a.credit(300).look().belowPct).toBeCloseTo(5, 9);
    expect(a.trade(-40).look()).toMatchObject({ why: "halt" });
  });

  it("an account that is emptied and filled again starts anew", () => {
    const a = account().paid(1000, NOON - DAY);
    a.look();
    expect(a.paid(-1000).look()).toMatchObject({ why: "", belowPct: 0 });
    expect(a.look(MIN)).toMatchObject({ why: "" });
    expect(a.paid(500).look(DAY)).toMatchObject({ why: "", belowPct: 0, floors: { day: 485, below: 450 } });
    expect(account().look().since).toBe(0); // never any money: nothing to count from
  });
});

describe("a balance and its deals that are not of the same moment", () => {
  it("a deposit whose deal comes a moment later is not taken for a gain", () => {
    const a = account().paid(1000, NOON - DAY);
    a.look();
    const before = [...a.deals];
    a.paid(1000);
    expect(a.look(2 * S, { deals: before })).toMatchObject({ belowPct: 0 });
    expect(a.watch()!.peak).toBe(1000);
    expect(a.look()).toMatchObject({ why: "", belowPct: 0, floors: { day: 1940, below: 1800 } });
    // And the other way round: the deal first.
    a.paid(-1000);
    expect(a.look(2 * S, { balance: 2000 }).why).toBe("");
    expect(a.look()).toMatchObject({ why: "", belowPct: 0, dayPct: 0 });
  });

  it("goes on after a minute when they never agree again", () => {
    const a = account().paid(1000, NOON - DAY);
    a.look();
    const less = { balance: 960 }; // 40 are gone at the broker, without a deal
    expect(a.look(2 * S, less).why).toBe("day"); // what is seen of the equity counts at once
    a.look(61 * S, less);
    expect(a.watch()).toMatchObject({ odd: 0, opening: -40 });
    expect(a.look(2 * S, { balance: 890 }).why).toBe("day");
  });
});

describe("on the site", () => {
  const machine = { name: "VPS", os: "Windows Server 2025", cpus: 4, cpuPct: 5, ramMb: 8192, freeRamMb: 5000, freeDiskGb: 60 };
  let now = NOON, ticket = 500, asked = "0|0";
  const deals: (string | number)[][] = [];
  const add = (type: number, amount: number, at = now) => deals.push([++ticket, at, type, type < 2 ? 1 : 0, type < 2 ? ticket : 0, type < 2 ? "XAUUSD" : "", 0.1, 1, amount, 0, 0, 0, 0, 0, 3, 1, ""]);
  const balance = () => deals.reduce((n, d) => n + Number(d[8]), 0);
  // One round of the VPS; returns the line M|... it is given for the EA.
  async function round(f: { open?: number; offline?: boolean; history?: boolean } = {}) {
    now += 2000;
    const at = deals.findIndex((d) => String(d[0]) === asked.split("|")[1]);
    const open = Array.from({ length: f.open ?? 0 }, (_, i) => `P|${900 + i}|0|EURUSD|buy|0.10|1.17000|1.16000|1.19000|1.17000|0.00|0|-100.00\n`).join("");
    const status = `S|r|1.04|${Math.round(now / 1000)}|5012345|Demo-Server|A Broker|demo|USD|${f.offline ? "0.00|0.00|0.00|offline" : `${balance().toFixed(2)}|${balance().toFixed(2)}|900.00|`}|1|3|0|1|XAUUSD\n${open}`
      + (f.history === false ? "" : `T|${deals.length}|0|0|0|${asked}\n${deals.slice(at + 1).map((d) => `D|${d.join("|")}`).join("\n")}\n`);
    const out = await mt5.hear({ now, version: "1.2", machine, accounts: { ann: { state: "running", status } } }, now);
    const lines = out.accounts[0].lines.split("\n");
    asked = lines.find((l) => l.startsWith("H|"))!.slice(2);
    return lines.find((l) => l.startsWith("M|"));
  }
  const own = async () => (await mt5.ownMt5("ann", now)).account;
  const said = async () => (await db.asUser("ann", () => db.activity(20))).filter((x) => x.kind === "risk").map((x) => x.text);

  it("tells the EA the limits of its own account's Risk page", async () => {
    const accounts = await import("@/lib/accounts");
    for (const name of ["ann", "bob"]) expect(await accounts.createAccount(name, "a long password 1")).toBe("");
    await mt5.newHostKey(now);
    expect(await mt5.setLogin("ann", { login: "5012345", server: "Demo-Server", password: "x1" }, now)).toBe("");
    expect(await mt5.changeMt5("ann", "trading", true, now)).toBe("");
    add(2, 1000, now - DAY);
    expect(await round({ history: false })).toBe("M|3|0.00|0.00|0"); // nothing is known of its day yet; the number of trades is
    expect(await round()).toBe("M|3|970.00|900.00|0");
    await db.asUser("ann", async () => { expect(await settings.changeSetting("risk", "max_daily_loss_pct", 5)).toBe(""); expect(await settings.changeSetting("risk", "max_open_positions", 2)).toBe(""); });
    await db.asUser("bob", () => settings.changeSetting("risk", "max_drawdown_pct", 50));
    expect(await round()).toBe("M|2|950.00|900.00|0"); // at once, without another program
    expect((await own()).limits).toMatchObject({ why: "", dayLimit: 5, belowLimit: 10, open: 0, most: 2, since: expect.any(Number) });
    expect((await own()).text).toBe("Taking its new settings"); // (the test's EA names no program)
  });

  it("the number of open trades counts the ones placed by hand", async () => {
    await round({ open: 2 });
    expect((await own()).limits).toMatchObject({ why: "open", open: 2 });
    await round();
    expect((await own()).limits).toMatchObject({ why: "" });
  });

  it("says once that the day's loss limit is reached", async () => {
    add(1, -51);
    for (let i = 0; i < 3; i++) await round();
    expect((await own()).limits).toMatchObject({ why: "day", dayPct: expect.closeTo(5.1, 9) });
    expect(await said()).toEqual(["MT5 account 5012345: no more new trades today. 5.1 % is lost (limit 5 %). Open trades keep their stops."]);
  });

  it("halts at the drawdown limit, over a restart of the site, until it is resumed", async () => {
    add(1, -55);
    expect(await round()).toBe("M|2|950.00|900.00|1");
    expect((await own()).limits).toMatchObject({ why: "halt" });
    expect((await said())[0]).toMatch(/^MT5 account 5012345: no new trades\. It is 10\.6 % below its highest value \(limit 10 %\)/);
    await db.saveNow();
    mt5.forgetMemory(); hist.forgetHistoryMemory(); lim.forgetLimitsMemory();
    now += DAY;
    expect((await round())!.endsWith("|1")).toBe(true);
    expect(await mt5.changeMt5("ann", "resume", true, now)).toBe("");
    expect(await round()).toBe("M|2|849.30|804.60|0");
    expect((await own()).limits).toMatchObject({ why: "", belowPct: 0 });
    expect(await mt5.changeMt5("ann", "resume", true, now)).toBe(""); // nothing to resume
    expect((await said()).filter((t) => /resumed/.test(t))).toHaveLength(1);
  });

  it("a terminal without its broker changes nothing", async () => {
    const before = await round();
    expect(await round({ offline: true, history: false })).toBe(before); // it tells zeros
    expect((await own()).limits).toMatchObject({ why: "" });
  });

  it("another MT5 account starts anew", async () => {
    expect(await mt5.setLogin("ann", { login: "5012346", server: "Demo-Server", password: "x2" }, now)).toBe("");
    expect((await own()).limits).toBeNull();
    const out = await mt5.hear({ now, version: "1.2", machine, accounts: {} }, now);
    expect(out.accounts[0].lines).toContain("M|2|0.00|0.00|0\n");
    expect(await mt5.changeMt5("ann", "resume", true, now)).toMatch(/not told its figures/);
    expect(await mt5.changeMt5("bob", "resume", true, now)).toMatch(/Enter this account's MT5 login first/);
  });
});
