// SPDX-License-Identifier: GPL-3.0-or-later
// MetaTrader 5 on the Windows VPS (lib/mt5host.ts, /api/mt5host,
// /api/admin/mt5): the VPS's key, each account's MT5 login, the program made
// for it, what the VPS is told and what it reports. A fresh JSON database file.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BROKERS, brokerOfServer } from "@/lib/mt5brokers";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-mt5host-"));
const FILE = path.join(dir, "test.json");
process.env.DATABASE_FILE = FILE;
process.env.SESSION_SECRET = "a test secret that is long enough for sealing";
process.env.ADMIN_PASSWORD = "a test admin password";
process.env.MFA_REQUIRED = "0";
process.env.MARKET_SOURCE = "demo";
delete process.env.OANDA_TOKEN;
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

let mt5: typeof import("@/lib/mt5host");
let db: typeof import("@/lib/db");
let alerts: typeof import("@/lib/alerts");
let accounts: typeof import("@/lib/accounts");
let hostRoute: typeof import("@/app/api/mt5host/route");
let bridge: typeof import("@/app/api/mt5/route");
let adminRoute: typeof import("@/app/api/admin/mt5/route");
let cookie = "";

const NOW = Date.now();
const LOGIN = { login: "5012345", server: "Demo-Server", password: "pä;ss=1 #x" };
const OPEN = { time: NOW, type: "open" as const, ref: 7, symbol: "XAUUSD", side: "buy" as const, lots: 0.36, units: 36, entry: 2650.5, sl: 2645.25, tp: 2662, riskUsd: 189, riskPct: 1, trailR: 1, model: "SBT Model 7A", interval: "5m" };
const machine = { name: "VPS", os: "Windows Server 2022", cpus: 4, cpuPct: 5, ramMb: 8192, freeRamMb: 5000, freeDiskGb: 60 };
// What the EA writes (Report in the .mq5).
const report = (f: Partial<{ rev: string; login: string; stop: string; last: number; hedging: number; at: number; ccy: string }> = {}, more = "") =>
  `S|${f.rev ?? "r"}|1.04|${Math.round((f.at ?? NOW) / 1000)}|${f.login ?? LOGIN.login}|Demo-Server|A Broker|demo|${f.ccy ?? "USD"}|10000.00|10012.50|9000.00|${f.stop ?? ""}|1|${f.last ?? 3}|0|${f.hedging ?? 1}|GOLD\n${more}`;
const say = (user: string, status: string, state = "running", now = NOW) => mt5.hear({ now, version: "1.0", machine, accounts: { [user]: { state, status } } }, now);
const of = async (user: string, now = NOW) => (await mt5.mt5View(now)).accounts.find((a) => a.user === user)!;
const rev = async (user: string) => (await mt5.hear({ now: NOW }, NOW)).accounts.find((a) => a.id === user)!.rev;

beforeAll(async () => {
  mt5 = await import("@/lib/mt5host");
  db = await import("@/lib/db");
  alerts = await import("@/lib/alerts");
  accounts = await import("@/lib/accounts");
  hostRoute = await import("@/app/api/mt5host/route");
  bridge = await import("@/app/api/mt5/route");
  adminRoute = await import("@/app/api/admin/mt5/route");
  for (const name of ["ann", "bob", "cat"]) expect(await accounts.createAccount(name, "a long password 1")).toBe("");
  const signIn = await (await import("@/app/api/admin/login/route")).POST(new Request("http://localhost/trading/api/admin/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: process.env.ADMIN_PASSWORD }) }));
  cookie = (signIn.headers.get("set-cookie") ?? "").split(";")[0];
});

describe("the VPS's key", () => {
  it("is kept as its SHA-256 only; a new one replaces it, and none works after revoking", async () => {
    expect(await mt5.isHost("Bearer x")).toBe(false);
    const key = await mt5.newHostKey(NOW);
    await db.saveNow();
    expect(fs.readFileSync(FILE, "utf8")).not.toContain(key);
    expect(await mt5.isHost(`Bearer ${key}`)).toBe(true);
    expect(await mt5.isHost(key)).toBe(false);
    const next = await mt5.newHostKey(NOW);
    expect(await mt5.isHost(`Bearer ${key}`)).toBe(false);
    expect(await mt5.isHost(`Bearer ${next}`)).toBe(true);
    await mt5.revokeHostKey();
    expect(await mt5.isHost(`Bearer ${next}`)).toBe(false);
  });

  it("opens the VPS's address, and nothing does without it", async () => {
    const ask = (body: unknown, key?: string) => hostRoute.POST(new Request("http://localhost/trading/api/mt5host", { method: "POST", headers: key ? { authorization: `Bearer ${key}` } : {}, body: JSON.stringify(body) }));
    expect((await ask({ ask: "work" })).status).toBe(401);
    expect((await ask({ ask: "start", id: "ann" })).status).toBe(401);
    const key = await mt5.newHostKey(NOW);
    expect((await ask({ ask: "work", now: NOW }, key)).status).toBe(200);
    expect((await ask({ ask: "start", id: "ann" }, key)).status).toBe(404); // no login yet
    expect((await ask({ ask: "else" }, key)).status).toBe(400);
    expect((await adminRoute.GET(new Request("http://localhost/trading/api/admin/mt5"))).status).toBe(401);
  });

  it("the setup script says this site's own address, always https, and takes nothing else into the script", async () => {
    const get = (host: string, proto = "http") => hostRoute.GET(new Request("http://localhost:3000/trading/api/mt5host", { headers: { "x-forwarded-host": host, "x-forwarded-proto": proto } }));
    const text = await (await get("trade.example.org")).text();
    expect(text).toContain('$Site = "https://trade.example.org/trading"');
    expect(text).not.toContain("trading.apexacademypk.com");
    expect((await get('x"; bad')).status).toBe(400);
    expect(text).toContain(`$Version = "${mt5.VPS_VERSION}"`); // the two are changed together
    // MetaEditor and MetaTrader 5 do not know an option inside quotation marks: "/compile:..." is
    // passed over in silence, and nothing is made.
    expect(text).toContain('"/portable /compile:$mq5 /log:$log"');
    expect(text).toContain('"/portable /config:$ini"');
    expect(text).not.toMatch(/`"\/(portable|compile|log|config)/);
    expect(/^[\x00-\x7f]*$/.test(text)).toBe(true); // Windows PowerShell 5.1 reads a file without a mark as ANSI
  });
});

describe("an account's MT5 login", () => {
  it("is checked, sealed in the database, and never shown", async () => {
    expect(await mt5.setLogin("nobody", LOGIN)).toContain("no such account");
    expect(await mt5.setLogin("ann", { ...LOGIN, login: "12a" })).toContain("number");
    expect(await mt5.setLogin("ann", { ...LOGIN, server: "x\nLogin=1" })).toContain("server");
    expect(await mt5.setLogin("ann", { ...LOGIN, password: "a\nb" })).toContain("password");
    expect(await mt5.setLogin("ann", { ...LOGIN, password: "" })).toContain("password");
    expect(await mt5.setLogin("ann", { ...LOGIN, installer: "https://evil.example/mt5setup.exe" })).toContain("download.mql5.com");
    expect(await mt5.setLogin("ann", LOGIN)).toBe("");
    await db.saveNow();
    expect(fs.readFileSync(FILE, "utf8")).not.toContain("ss=1 #x");
    expect(JSON.stringify(await mt5.mt5View(NOW))).not.toContain("ss=1 #x");
    expect((await mt5.starting("ann"))?.password).toBe(LOGIN.password);
    expect((await of("ann")).login).toBe(LOGIN.login);
    expect((await of("bob")).health).toBe("none");
  });

  it("belongs to one account only", async () => {
    expect(await mt5.setLogin("bob", { ...LOGIN, server: "demo-server" })).toContain("already used by ann");
    expect(await mt5.setLogin("bob", { login: "5012345", server: "Other-Server", password: "x1" })).toBe("");
    await mt5.forgetMt5("bob");
  });

  it("keeps its password when only the link changes; another login starts with new trades off", async () => {
    expect(await mt5.changeMt5("ann", "trading", true)).toBe("");
    expect(await mt5.setLogin("ann", { ...LOGIN, password: "", installer: "https://download.mql5.com/cdn/web/a.broker.ltd/mt5/abroker5setup.exe" })).toBe("");
    expect((await mt5.starting("ann"))?.password).toBe(LOGIN.password);
    expect((await of("ann")).trading).toBe(true);
    expect(await mt5.setLogin("ann", { ...LOGIN, login: "5012346", password: "" })).toContain("own password");
    expect(await mt5.setLogin("ann", { ...LOGIN, login: "5012346" })).toBe("");
    expect((await of("ann")).trading).toBe(false);
    expect(await mt5.setLogin("ann", LOGIN)).toBe("");
  });
});

describe("the broker's own MT5", () => {
  it("is chosen by the server's name where it is known; a link that was given goes first", async () => {
    const link = "https://download.mql5.com/cdn/web/a.broker.ltd/mt5/abroker5setup.exe";
    expect(await mt5.setLogin("bob", { login: "7012345", server: "ICMarketsSC-Demo", password: "x1" })).toBe("");
    expect((await mt5.starting("bob"))!.installer).toBe("https://download.mql5.com/cdn/web/18040/mt5/icmarketssc5setup.exe");
    const before = await rev("bob");
    expect(await mt5.setLogin("bob", { login: "7012345", server: "ICMarketsSC-Demo", password: "", installer: link })).toBe("");
    expect((await mt5.starting("bob"))!.installer).toBe(link);
    expect(await rev("bob")).not.toBe(before);
    expect((await mt5.starting("ann"))!.installer).toBe("");
    await mt5.forgetMt5("bob");
  });

  it("goes with its own servers: BlackBull's name is not taken with IC Markets' MT5", async () => {
    const [ic, bull] = BROKERS;
    const at = (server: string, installer = "", password = "x1") => mt5.setLogin("bob", { login: "7012346", server, password, installer });
    expect(await at("BlackBullMarkets-Live", ic.link)).toBe("BlackBullMarkets-Live is a server of BlackBull Markets, not of IC Markets: choose BlackBull Markets.");
    expect(await at("BlackBullMarkets-Live", bull.link)).toBe("");
    expect((await mt5.starting("bob"))!.installer).toBe(bull.link);
    const before = await rev("bob"); // chosen from the list or found by the name: the same program
    expect(await at("BlackBullMarkets-Live", "", "")).toBe("");
    expect((await mt5.starting("bob"))!.installer).toBe(bull.link);
    expect(await rev("bob")).toBe(before);
    await mt5.forgetMt5("bob");
  });

  it("every broker in the list has a link that is accepted and servers of its own", async () => {
    for (const b of BROKERS) {
      expect(b.servers.length).toBeGreaterThan(0);
      for (const s of b.servers) {
        expect(brokerOfServer(s)).toBe(b);
        expect(await mt5.setLogin("bob", { login: "7012347", server: s, password: "x1", installer: b.link })).toBe("");
      }
    }
    await mt5.forgetMt5("bob");
  });
});

describe("the program made for an account", () => {
  it("is the bridge EA with the account's own values in it, and new code for every change", async () => {
    const first = (await mt5.starting("ann"))!;
    expect(first.source).toMatch(/^const double +RiskPercent += 1;/m);
    expect(first.source).toMatch(/^const ENUM_APX_LOTS +SizeBy += APX_LOTS_RISK;/m);
    expect(first.source).toContain("#define APX_LOGIN 5012345\n");
    expect(first.source).toContain(`#define APX_REV "${first.rev}"`);
    expect(first.source).not.toMatch(/^input /m);
    expect(first.source).not.toContain(LOGIN.password);
    expect(await mt5.changeMt5("ann", "riskPct", 0.5)).toBe("");
    const second = (await mt5.starting("ann"))!;
    expect(second.source).toMatch(/^const double +RiskPercent += 0.5;/m);
    expect(second.rev).not.toBe(first.rev);
    expect(await rev("ann")).toBe(second.rev);
    // Switching new trades on or off needs no new program: it goes with the alerts.
    expect(await mt5.changeMt5("ann", "trading", true)).toBe("");
    expect(await rev("ann")).toBe(second.rev);
    expect(await mt5.changeMt5("ann", "restart", true)).toBe("");
    expect(await rev("ann")).not.toBe(second.rev);
  });

  it("risks a fixed amount when that is chosen", async () => {
    expect(await mt5.changeMt5("ann", "sizeBy", "money")).toBe("");
    expect(await mt5.changeMt5("ann", "riskMoney", 25)).toBe("");
    const { source } = (await mt5.starting("ann"))!;
    expect(source).toMatch(/^const ENUM_APX_LOTS +SizeBy += APX_LOTS_MONEY;/m);
    expect(source).toMatch(/^const double +RiskMoney += 25;/m);
    expect(await mt5.changeMt5("ann", "sizeBy", "risk")).toBe("");
  });

  it("takes only values that mean something, and nothing that could become code", async () => {
    for (const [name, value] of [["riskPct", 0], ["riskPct", 200], ["riskPct", "x"], ["sizeBy", "all"], ["riskMoney", 0], ["riskMoney", 1e6], ["suffix", '";bad'], ["names", 'A="x"'], ["nothing", 1]] as const)
      expect(await mt5.changeMt5("ann", name, value), `${name}=${value}`).not.toBe("");
    expect(await mt5.changeMt5("ann", "suffix", ".r")).toBe("");
    expect(await mt5.changeMt5("ann", "names", "NAS100=USTEC,US30=DJ30")).toBe("");
    expect((await mt5.starting("ann"))!.source).toMatch(/^const string +SymbolMap += "NAS100=USTEC,US30=DJ30";/m);
    expect(await mt5.changeMt5("cat", "riskPct", 1)).toContain("login first");
  });
});

describe("what the VPS says and is told", () => {
  it("gets each account's alerts from the last one its MT5 handled, with the switch and the markets", async () => {
    await mt5.changeMt5("ann", "trading", false);
    for (let i = 1; i <= 5; i++) await db.asUser("ann", () => alerts.pushAlert({ ...OPEN, ref: i }));
    const first = (await mt5.hear({ now: NOW }, NOW)).accounts.find((a) => a.id === "ann")!;
    expect(first.head).toMatch(/^OK\|5\|\d+\|0\|[A-Z0-9,]+$/);
    expect(first.lines).toBe("M|3|0.00|0.00|0\nH|0|0\n"); // nothing known of it: it starts from the newest one
    const after = (await say("ann", report({ last: 3 }))).accounts.find((a) => a.id === "ann")!;
    expect(after.lines.trim().split("\n").map((l) => l.split("|").slice(0, 2).join(" "))).toEqual(["A 4", "A 5", "M 3", "H 0"]); // M: the account's limits; H: how far the site has its history
    await mt5.changeMt5("ann", "trading", true);
    expect((await say("ann", report({ last: 5 }))).accounts.find((a) => a.id === "ann")).toMatchObject({ lines: "M|3|0.00|0.00|0\nH|0|0\n", head: expect.stringMatching(/^OK\|5\|\d+\|1\|/) });
  });

  it("shows how it stands: figures, trades, messages, and what is wrong", async () => {
    const r = await rev("ann");
    await say("ann", report({ rev: r, last: 5 }, "P|900001|12|GOLD|buy|0.10|2000.20|1990.20|2030.20|2010.00|98.00\nL|1767000000|opened BUY 0.10 GOLD\n"));
    const a = await of("ann");
    expect(a).toMatchObject({ health: "running", text: "Connected, new trades on", status: { kind: "demo", balance: 10000, equity: 10012.5, hedging: true, positions: [{ ref: 12, symbol: "GOLD", side: "buy", lots: 0.1, sl: 1990.2, profit: 98 }] } });
    expect(a.status!.said.at(-1)!.text).toBe("opened BUY 0.10 GOLD");
    // The messages are sent again only when they change: without them the old ones stay.
    await say("ann", report({ rev: r, last: 5 }));
    expect((await of("ann")).status!.said.length).toBe(1);
    await say("ann", report({ rev: r, stop: "offline" }));
    expect((await of("ann")).health).toBe("problem");
    expect((await of("ann")).text).toContain("does not know the server Demo-Server"); // the terminal said nothing of a sign-in
    const words = async (note: string) => { await mt5.hear({ now: NOW, version: "1.1", machine, accounts: { ann: { state: "running", status: report({ rev: r, stop: "offline" }), note } } }, NOW); return (await of("ann")).text; };
    expect(await words("open chart 'EURUSDm' failed for 'Apex\\Bridge' / ''")).toContain("does not know the server"); // of a chart: not why
    expect(await words("'5012345': connection to Demo-Server lost")).toBe("Not connected to the broker: check the server name and the password ('5012345': connection to Demo-Server lost)");
    expect(await words("")).toContain("does not know the server");
    await say("ann", report({ rev: "old" }));
    expect((await of("ann")).text).toContain("new settings");
    await say("ann", report({ rev: r }));
    expect((await of("ann", NOW + 60_000)).health).toBe("waiting"); // the VPS is silent
    expect((await mt5.mt5View(NOW + 60_000)).host.online).toBe(false);
    await say("ann", report({ rev: r, login: "999" })); // another account's report is not this one's
    expect((await of("ann")).status!.login).toBe(LOGIN.login);
  });

  it("does not trade on a netting account", async () => {
    const r = await rev("ann");
    const told = (await say("ann", report({ rev: r, hedging: 0 }))).accounts.find((a) => a.id === "ann")!;
    expect(told.head.split("|")[3]).toBe("0");
    expect((await of("ann")).text).toContain("netting");
    expect(await mt5.changeMt5("ann", "trading", true)).toContain("hedging");
    await say("ann", report({ rev: r }));
  });
});

describe("one MT5 account is traded from one place", () => {
  it("the EA on another computer is refused while the VPS trades its account", async () => {
    const key = await db.asUser("ann", () => alerts.newBridgeKey("ann"));
    const ask = (acct: string) => bridge.GET(new Request(`http://localhost/trading/api/mt5?key=${key}&after=0&acct=${acct}&server=Demo-Server&ver=1.04`));
    expect(await mt5.tradedOnVps(LOGIN.login)).toBe(true);
    const no = await ask(LOGIN.login);
    expect([no.status, (await no.text()).startsWith("ERR|")]).toEqual([409, true]);
    expect((await ask("777")).status).toBe(200);
    await mt5.changeMt5("ann", "trading", false);
    expect((await ask(LOGIN.login)).status).toBe(200);
    // And the other way round: it was here a moment ago.
    expect(await mt5.changeMt5("ann", "trading", true)).toContain("another computer");
    expect((await of("ann")).trading).toBe(false);
  });
});

describe("the dashboard's calls and deleting an account", () => {
  const post = (body: unknown) => adminRoute.POST(new Request("http://localhost/trading/api/admin/mt5", { method: "POST", headers: { "Content-Type": "application/json", cookie }, body: JSON.stringify(body) }));
  it("change one account, and say what is wrong in words", async () => {
    expect((await post({ action: "login", user: "Bob", login: "600", server: "Demo-Server", password: "x1" })).status).toBe(200);
    const bad = await post({ action: "change", user: "bob", name: "riskPct", value: -1 });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).not.toBe("");
    const key = await (await post({ action: "key" })).json();
    expect(await mt5.isHost(`Bearer ${key.key}`)).toBe(true);
    expect((await (await post({ action: "remove", user: "bob" })).json()).mt5.accounts.find((a: { user: string }) => a.user === "bob").login).toBe("");
  });

  it("an account runs its own MT5 on the MT5 page, and reaches nobody else's", async () => {
    const own = await import("@/app/api/mt5account/route"), auth = await import("@/lib/auth"), store = await import("@/lib/authstore");
    (await import("@/lib/limits")).resetLimitsForTests();
    const cookieOf = async (user: string) => `${auth.SESSION_COOKIE}=${await auth.sessionCookieValue(user, await store.createSession(user, { ip: "1.1.1.1", country: "", agent: "" }, "ok"))}`;
    const [bob, cat] = [await cookieOf("bob"), await cookieOf("cat")];
    const url = "http://localhost/trading/api/mt5account";
    const get = (as = "") => own.GET(new Request(url, { headers: { cookie: as } }));
    const send = (as: string, body: unknown) => own.POST(new Request(url, { method: "POST", headers: { "Content-Type": "application/json", cookie: as }, body: JSON.stringify(body) }));
    const login = { action: "login", login: "810", server: "BlackBullMarkets-Demo", password: "se;cret=9" };
    expect([(await get()).status, (await send("", login)).status]).toEqual([401, 401]);
    expect((await get(`${auth.SESSION_COOKIE}=${await auth.sessionCookieValue("bob", store.newSessionId())}`)).status).toBe(401); // signed, but no live session

    // The session says whose MT5 it is, not the call.
    const untouched = await of("ann");
    const saved = await send(bob, { ...login, user: "ann" });
    const text = await saved.text();
    expect(saved.status).toBe(200);
    expect(JSON.parse(text).mt5.account).toMatchObject({ user: "bob", login: "810", trading: false });
    expect(await of("ann")).toEqual(untouched);
    for (const hidden of [login.password, "ann", "cat", machine.os, "hash", "hint"]) expect(text).not.toContain(hidden);
    expect((await mt5.starting("bob"))?.password).toBe(login.password); // only the VPS gets it

    // Another account's MT5 login is refused without saying whose it is.
    const twin = await send(cat, login), said = (await twin.json()).error;
    expect(twin.status).toBe(400);
    expect(said).toContain("already used");
    expect(said).not.toContain("bob");
    expect((await send(cat, { action: "change", name: "trading", value: true })).status).toBe(400); // it has none yet

    expect((await (await send(bob, { action: "change", name: "trading", value: true })).json()).mt5.account.trading).toBe(true);
    expect((await (await send(bob, { action: "change", name: "riskPct", value: 2.75, user: "ann" })).json()).mt5.account.settings.riskPct).toBe(2.75);
    expect((await send(bob, { action: "change", name: "riskPct", value: 50 })).status).toBe(400);
    for (const action of ["key", "revoke", "x", undefined]) expect((await send(bob, { action, user: "ann" })).status).toBe(400);
    expect((await db.asUser("bob", () => db.activity(5))).map((a) => a.text).join(" ")).toContain("new trades on account 810 switched on");

    // Guessing at logins is slowed down; switching off and removing never are.
    let last = 200;
    for (let i = 0; i < 10 && last !== 429; i++) last = (await send(bob, { ...login, password: `guess ${i}` })).status;
    expect(last).toBe(429);
    expect((await (await send(bob, { action: "change", name: "trading", value: false })).json()).mt5.account.trading).toBe(false);
    expect((await (await send(bob, { action: "remove" })).json()).mt5.account.login).toBe("");
    expect(await of("ann")).toEqual(untouched);
  });

  it("once it is connected, only the admin changes the login or takes it off", async () => {
    const own = { login: "901", server: "FxPro-MT5 Demo", password: "first1" };
    expect(await mt5.setLogin("bob", own, NOW, true)).toBe("");
    expect((await of("bob")).locked).toBe(false); // not signed in yet: a mistake can be corrected
    expect(await mt5.setLogin("bob", { ...own, login: "902" }, NOW, true)).toBe("");
    const line = `S|${await rev("bob")}|1.08|${NOW / 1000}|902|FxPro-MT5 Demo|FxPro Markets Ltd|demo|USD|1000.00|1000.00|1000.00||1|3|0|1|EURUSD\n`;
    await mt5.hear({ now: NOW, accounts: { bob: { state: "running", status: line } } } as never, NOW);
    expect((await of("bob")).locked).toBe(true);
    expect(await mt5.setLogin("bob", { ...own, login: "903" }, NOW, true)).toBe(mt5.LOCKED);
    expect(await mt5.setLogin("bob", { login: "902", server: own.server, password: "wrong" }, NOW, true)).toBe(mt5.LOCKED);
    expect(await mt5.forgetMt5("bob", true)).toBe(mt5.LOCKED);
    expect(await of("bob")).toMatchObject({ login: "902" });
    expect(await mt5.changeMt5("bob", "trading", false)).toBe(""); // stopping the trades is still its own to do
    // The admin changes it, and it stays the admin's before the new one has signed in.
    expect(await mt5.setLogin("bob", { ...own, login: "904" })).toBe("");
    expect(await mt5.forgetMt5("bob", true)).toBe(mt5.LOCKED);
    expect(await mt5.forgetMt5("bob")).toBe("");
    expect(await mt5.setLogin("bob", own, NOW, true)).toBe(""); // free again
    expect(await mt5.forgetMt5("bob", true)).toBe("");
  });

  it("a deleted account is no longer run on the VPS", async () => {
    expect(await mt5.setLogin("cat", { login: "700", server: "Demo-Server", password: "x1" })).toBe("");
    expect((await mt5.hear({ now: NOW }, NOW)).accounts.map((a) => a.id)).toContain("cat");
    await accounts.deleteAccount("cat");
    expect((await mt5.hear({ now: NOW }, NOW)).accounts.map((a) => a.id)).not.toContain("cat");
    expect(await mt5.starting("cat")).toBeNull();
  });
});
