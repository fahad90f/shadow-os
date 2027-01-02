// SPDX-License-Identifier: GPL-3.0-or-later
// Managers of the admin dashboard (lib/managers.ts): a sign-in of their own
// that does only what the admin ticked, on every route; a tick taken away, a
// new password or a removed manager counts at once.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Candle, MarketSource } from "@/lib/market/types";
import type { Power } from "@/lib/powers";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-managers-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
process.env.ADMIN_PASSWORD = "a test admin password";
process.env.SESSION_SECRET = "a session secret for the tests, long enough";
delete process.env.OANDA_TOKEN;
delete process.env.MARKET_SOURCE;

const MIN = 60_000, DAY = 86_400_000, PASSWORD = "the manager's password";
const feeds: Record<string, Candle[]> = {};
const source: MarketSource = {
  name: "oanda", label: "Scripted", markets: () => ["XAUUSD", "XAGUSD", "EURUSD", "GBPUSD", "USOIL"],
  candles: async (symbol, interval, count, before) => (feeds[`${symbol}@${interval}`] ?? []).filter((c) => !before || c.openTime < before).slice(-count),
  ticker: async (symbol) => ({ symbol, price: 0, high: 0, low: 0, changePct: 0 }),
};

type Route = { GET?: (req: Request) => Promise<Response>; POST?: (req: Request) => Promise<Response>; DELETE?: (req: Request) => Promise<Response> };
const routes: Record<string, Route> = {};
let bot: typeof import("@/lib/bot"), db: typeof import("@/lib/db"), settings: typeof import("@/lib/settings"), managers: typeof import("@/lib/managers");
let totp: typeof import("@/lib/totp"), adminLib: typeof import("@/lib/admin"), accounts: typeof import("@/lib/accounts");
let admin = "";

const call = async (cookie: string, at: string, body?: unknown, ip = "198.51.100.7") => {
  const [name, query] = at.split("?");
  const req = new Request(`http://localhost/trading/api/admin/${name}${query ? `?${query}` : ""}`, {
    method: body === undefined ? "GET" : "POST", headers: { cookie, "Content-Type": "application/json", "cf-connecting-ip": ip }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const r = await (body === undefined ? routes[name].GET! : routes[name].POST!)(req);
  return { status: r.status, body: (await r.json()) as Record<string, any>, cookie: (r.headers.get("set-cookie") ?? "").split(";")[0] }; // eslint-disable-line @typescript-eslint/no-explicit-any
};
// A manager with these ticks, signed in.
let made = 0;
async function manager(...can: Power[]): Promise<{ name: string; cookie: string }> {
  const name = `m${++made}`;
  expect((await call(admin, "managers", { action: "create", username: name, password: PASSWORD, can })).status).toBe(200);
  return { name, cookie: `${adminLib.ADMIN_COOKIE}=${await managers.createManagerSession(name, { ip: "198.51.100.7", country: "PK", agent: "" })}` };
}
// An open buy on an account, opened then.
async function open(user: string, symbol: string, openedAt: number): Promise<number> {
  return db.asUser(user, async () => {
    const acc = await bot.loadAccount(await settings.loadSettings());
    const r = acc.account.open(symbol, true, 1000, 1.1, 1.09, 1.12, openedAt, 80, "x", "[SBT Model 2] x", false);
    expect(r.ok).toBe(true);
    await bot.saveAccount(acc.account, false, 0);
    return r.position!.id;
  });
}
const openOn = (user: string) => db.asUser(user, async () => (await bot.loadAccount(await settings.loadSettings())).account.positions().map((p) => p.id));
const settingsOf = (user: string) => db.asUser(user, () => settings.loadSettings());

beforeAll(async () => {
  (await import("@/lib/market")).setTestSource(source);
  bot = await import("@/lib/bot");
  db = await import("@/lib/db");
  settings = await import("@/lib/settings");
  managers = await import("@/lib/managers");
  totp = await import("@/lib/totp");
  adminLib = await import("@/lib/admin");
  accounts = await import("@/lib/accounts");
  routes.login = await import("@/app/api/admin/login/route");
  routes.managers = await import("@/app/api/admin/managers/route");
  routes.accounts = await import("@/app/api/admin/accounts/route");
  routes.settings = await import("@/app/api/admin/settings/route");
  routes.positions = await import("@/app/api/admin/positions/route");
  routes.trades = await import("@/app/api/admin/trades/route");
  routes.discord = await import("@/app/api/admin/discord/route");
  routes.prices = await import("@/app/api/admin/prices/route");
  routes.mt5 = await import("@/app/api/admin/mt5/route");
  routes["mt5/history"] = await import("@/app/api/admin/mt5/history/route");
  routes.vps = await import("@/app/api/admin/vps/route");
  routes["vps/commands"] = await import("@/app/api/admin/vps/commands/route");
  for (const u of ["fahad", "ali-5m"]) expect(await accounts.createAccount(u, "a long password")).toBe("");
  const store = await import("@/lib/authstore");
  admin = `${adminLib.ADMIN_COOKIE}=${await store.createAdminSession({ ip: "1.1.1.1", country: "", agent: "" }, process.env.ADMIN_PASSWORD!)}`;
  const now = Math.floor(Date.now() / MIN) * MIN;
  for (const s of ["EURUSD", "GBPUSD"])
    feeds[`${s}@1m`] = Array.from({ length: 30 }, (_, i) => ({ openTime: now - (29 - i) * MIN, open: 1.1, high: 1.1005, low: 1.0995, close: 1.1002, volume: 1, closed: true }) as Candle);
});

describe("a manager's sign-in", () => {
  it("has its own password and authenticator, and is never the admin's", async () => {
    expect((await call(admin, "managers", { action: "create", username: "sara", password: "short", can: ["risk"] })).body.error).toContain("at least 12");
    expect((await call(admin, "managers", { action: "create", username: "sara", password: PASSWORD, can: ["everything", "vps"] })).body.error).toContain("Tick at least one");
    expect((await call(admin, "managers", { action: "create", username: "Sara", password: PASSWORD, can: ["risk", "root"] })).status).toBe(200);
    expect((await call(admin, "managers", { action: "create", username: "sara", password: PASSWORD, can: ["risk"] })).body.error).toContain("already");
    expect((await call(admin, "managers")).body.managers).toMatchObject([{ username: "sara", can: ["risk"], lastLogin: 0, mfa: false }]);
    expect(JSON.stringify((await call(admin, "managers")).body)).not.toContain("scrypt");

    const wrong = await call("", "login", { username: "sara", password: "not her password" });
    const nobody = await call("", "login", { username: "nobody", password: PASSWORD });
    expect([wrong.status, wrong.body]).toEqual([401, { error: "Wrong username or password." }]);
    expect([nobody.status, nobody.body]).toEqual([wrong.status, wrong.body]);
    expect((await call("", "login", { username: "sara", password: process.env.ADMIN_PASSWORD })).status).toBe(401); // the admin's
    expect((await call("", "login", { username: "", password: process.env.ADMIN_PASSWORD })).status).toBe(401); // an empty name is not the admin
    expect((await call("", "login", { password: PASSWORD })).status).toBe(401); // nor hers the admin's

    const setup = await call("", "login", { username: "sara", password: PASSWORD });
    expect(setup.body.mfaSetup).toBe(true);
    expect(setup.cookie).toBe("");
    const step = totp.stepOf();
    const done = await call("", "login", { username: "sara", password: PASSWORD, setupCode: totp.codeAt(setup.body.secret, step) });
    expect(done.status).toBe(200);
    expect(done.body.recoveryCodes).toHaveLength(10);
    expect((await call("", "login", { username: "sara", password: PASSWORD })).body).toEqual({ mfa: "code" });
    expect((await call(done.cookie, "positions")).body.me).toEqual({ admin: false, name: "sara", can: ["risk"] });
    expect(await adminLib.isAdmin(done.cookie.split("=")[1])).toBe(false);
    // The admin's own second step is still to be set up: hers is another one.
    expect((await call("", "login", { password: process.env.ADMIN_PASSWORD })).body.mfaSetup).toBe(true);

    // Signed out: over.
    await routes.login.DELETE!(new Request("http://localhost/x", { method: "DELETE", headers: { cookie: done.cookie } }));
    expect((await call(done.cookie, "positions")).status).toBe(401);
  });

  it("is locked after wrong tries for that name alone", async () => {
    for (let i = 0; i < 5; i++) await call("", "login", { username: "locked", password: "wrong" }, `203.0.113.${i}`);
    expect((await call("", "login", { username: "locked", password: "wrong" }, "203.0.113.99")).status).toBe(429);
    expect((await call("", "login", { password: process.env.ADMIN_PASSWORD }, "203.0.113.1")).status).toBe(200);
    expect((await call("", "login", { username: "sara", password: PASSWORD }, "203.0.113.1")).status).toBe(200);
  }, 30_000);

  it("ends with a new password, a reset second step and a removal; a tick taken away counts at once", async () => {
    const m = await manager("risk", "pairs");
    expect((await call(m.cookie, "settings?user=ali-5m")).status).toBe(200);
    await call(admin, "managers", { action: "powers", username: m.name, can: ["accounts"] });
    expect((await call(m.cookie, "settings?user=ali-5m")).status).toBe(403);
    expect((await call(m.cookie, "positions")).body.me.can).toEqual(["accounts"]);
    expect((await call(admin, "managers", { action: "powers", username: m.name, can: [] })).body.error).toContain("Tick at least one");
    await call(admin, "managers", { action: "password", username: m.name, password: "another long password" });
    expect((await call(m.cookie, "positions")).status).toBe(401);
    expect((await call("", "login", { username: m.name, password: PASSWORD })).status).toBe(401);

    const other = await manager("risk");
    await call(admin, "managers", { action: "reset-mfa", username: other.name });
    expect((await call(other.cookie, "positions")).status).toBe(401);

    const gone = await manager("risk");
    await call(admin, "managers", { action: "remove", username: gone.name });
    expect((await call(gone.cookie, "positions")).status).toBe(401);
    // One made again with that name does not open the old session.
    await call(admin, "managers", { action: "create", username: gone.name, password: PASSWORD, can: ["risk"] });
    expect((await call(gone.cookie, "positions")).status).toBe(401);
  }, 30_000);
});

describe("what a manager may do", () => {
  it("with every tick, still none of the admin's own things", async () => {
    const m = await manager("accounts", "risk", "pairs", "trades", "switch", "mt5");
    const id = await open("ali-5m", "GBPUSD", Date.now());
    const before = JSON.stringify(await settingsOf("ali-5m"));
    const refused: [string, unknown?][] = [
      ["managers"], ["managers", { action: "powers", username: m.name, can: ["accounts"] }], ["managers", { action: "create", username: "mine", password: PASSWORD, can: ["risk"] }],
      ["accounts"], ["accounts", { action: "password", username: "ali-5m", password: "a stolen password" }], ["accounts", { action: "reset-mfa", username: "ali-5m" }],
      ["accounts", { action: "delete", username: "ali-5m", confirm: "ali-5m" }], ["accounts", {}],
      ["trades?user=ali-5m"], ["trades?user=ali-5m", { action: "remove", ids: [1] }], ["trades", { action: "edit", mode: "be", value: 50, trades: [{ user: "ali-5m", id }] }],
      ["discord"], ["discord", { action: "test" }], ["prices"], ["prices", { action: "switch", on: true }], ["prices", { action: "connect", login: "a", key: "b", password: "c" }], ["mt5", { action: "key" }], ["mt5", { action: "revoke" }], ["mt5", { action: "remove", user: "ali-5m" }], ["mt5", {}],
      ["vps"], ["vps/commands"], ["vps/commands", { action: "unlock", password: process.env.ADMIN_PASSWORD }], ["vps/commands", { action: "run", text: "whoami" }],
      ["positions", { mode: "be", trades: [{ user: "ali-5m", id }] }], ["positions", { mode: "sl", trades: [{ user: "ali-5m", id }] }], ["positions", {}],
      ["settings?user=ali-5m", { group: "sbt", name: "model1", value: false }], ["settings?user=ali-5m", { group: "paper", name: "leverage", value: 5 }],
      ["settings?user=ali-5m", { group: "market", name: "source", value: "demo" }], ["settings?user=ali-5m", { group: "market", name: "timeframes", value: ["1m"] }],
      ["settings?user=ali-5m", { group: "engine", name: "strategy", value: "qml" }], ["settings?user=ali-5m", { group: "hours", name: "enabled", value: false }],
      ["settings?user=ali-5m", { group: "news", name: "enabled", value: false }], ["settings?user=ali-5m", { group: "panel", name: "remove", value: "x" }], ["settings?user=ali-5m", {}],
    ];
    for (const [at, body] of refused) expect([at, JSON.stringify(body), (await call(m.cookie, at, body)).status]).toEqual([at, JSON.stringify(body), 403]);
    expect(JSON.stringify(await settingsOf("ali-5m"))).toBe(before);
    expect(await openOn("ali-5m")).toContain(id);
    // A stop hidden in a close: the trade is closed, the stop never looked at.
    const spy = vi.spyOn(bot, "changeStop");
    const both = await call(m.cookie, "positions", { action: "close", mode: "be", trades: [{ user: "ali-5m", id }] });
    expect(both.body.results).toEqual([{ user: "ali-5m", id, error: "" }]);
    expect(spy).not.toHaveBeenCalled();
    expect(await openOn("ali-5m")).not.toContain(id);
    // Every admin route there is was tried (the MT5 history has no more to it than looking: below).
    const all = fs.readdirSync("app/api/admin", { recursive: true }).map(String).filter((f) => f.endsWith("route.ts")).map((f) => path.dirname(f));
    expect(new Set([...refused.map(([at]) => at.split("?")[0]), "login", "mt5/history"])).toEqual(new Set(all));
  }, 60_000);

  it("each tick opens its own thing and no other", async () => {
    const risk = await manager("risk"), pairs = await manager("pairs"), make = await manager("accounts"), hand = await manager("trades"), flip = await manager("switch");
    const set = (m: { cookie: string }, group: string, name: string, value: unknown) => call(m.cookie, "settings?user=ali-5m", { group, name, value });

    const seen = await call(risk.cookie, "settings?user=ali-5m");
    expect(Object.keys(seen.body.settings)).toEqual(["risk"]);
    expect(seen.body.pairs).toEqual([]);
    expect((await set(risk, "risk", "risk_per_trade_pct", 0.5)).body.settings.risk.risk_per_trade_pct).toBe(0.5);
    expect((await settingsOf("ali-5m")).risk.risk_per_trade_pct).toBe(0.5);
    expect((await set(risk, "risk", "risk_per_trade_pct", 90)).status).toBe(400); // the limits hold
    expect((await set(risk, "market", "add", "USOIL")).status).toBe(403);
    expect((await set(risk, "engine", "autoTrade", true)).status).toBe(403);

    expect(Object.keys((await call(pairs.cookie, "settings?user=ali-5m")).body.settings)).toEqual(["source", "watchlist"]);
    const added = await set(pairs, "market", "add", "USOIL");
    expect(added.body.settings.watchlist[added.body.settings.source]).toContain("USOIL");
    expect((await set(pairs, "market", "add", "NOTAPAIR")).status).toBe(400);
    const taken = await set(pairs, "market", "remove", "USOIL");
    expect(taken.body.settings.watchlist[taken.body.settings.source]).not.toContain("USOIL");
    expect((await set(pairs, "risk", "risk_per_trade_pct", 1)).status).toBe(403);

    expect((await set(flip, "engine", "autoTrade", true)).body.settings).toEqual({ autoTrade: true });
    expect((await set(flip, "engine", "teamReview", true)).status).toBe(403);

    expect((await call(risk.cookie, "accounts", { action: "create", username: "new-one", password: "a long password" })).status).toBe(403);
    const created = await call(make.cookie, "accounts", { action: "create", username: "new-one", password: "a long password", risk: "0.7" });
    expect(created).toMatchObject({ status: 200, body: { error: "" } });
    expect((await settingsOf("new-one")).risk.risk_per_trade_pct).toBe(0.7);
    expect((await call(make.cookie, "settings?user=new-one")).status).toBe(403);
    expect((await call(make.cookie, "accounts", { action: "create", username: "new-one", password: "a long password" })).body.error).toContain("taken");

    expect((await call(risk.cookie, "positions?entries=1")).status).toBe(403);
    expect((await call(hand.cookie, "positions?entries=1")).body).toEqual({ entries: [] });
    expect((await call(risk.cookie, "positions", { action: "open", user: "ali-5m", symbol: "EURUSD", interval: "5m", setup: "x" })).status).toBe(403);
    // How much money there is, a manager is not told; what is open, yes.
    const id = await open("ali-5m", "EURUSD", Date.now());
    const list = (await call(hand.cookie, "positions")).body.accounts.find((a: { username: string }) => a.username === "ali-5m");
    expect(list).toMatchObject({ balance: 0, equity: 0, totalPnl: 0, positions: [{ id }] });
    expect((await call(admin, "positions")).body.accounts.find((a: { username: string }) => a.username === "ali-5m").balance).toBeGreaterThan(0);
    expect((await call(risk.cookie, "positions", { action: "close", trades: [{ user: "ali-5m", id }] })).status).toBe(403);
    expect((await call(hand.cookie, "positions", { action: "close", trades: [{ user: "ali-5m", id }] })).status).toBe(200);
  }, 60_000);

  it("the MT5 tick opens the accounts' MT5s, and neither the key nor taking one off", async () => {
    const m = await manager("mt5"), risk = await manager("risk");
    const login = { action: "login", user: "ali-5m", login: "50123456", server: "ICMarketsSC-Demo", password: "synthetic-Pw1" };
    for (const [at, body] of [["mt5"], ["mt5", login], ["mt5", { action: "change", user: "ali-5m", name: "riskPct", value: 1 }], ["mt5/history?user=ali-5m"]] as [string, unknown?][])
      expect((await call(risk.cookie, at, body)).status).toBe(403);
    const key = (await call(admin, "mt5", { action: "key" })).body;
    expect(key.mt5.host.hint).not.toBe("");

    const seen = await call(m.cookie, "mt5");
    expect(seen.status).toBe(200);
    expect(seen.body.mt5.host).toMatchObject({ set: true, hint: "", agent: null, usage: {} });
    expect(seen.body.mt5.accounts.map((a: { user: string }) => a.user)).toContain("ali-5m");
    const put = await call(m.cookie, "mt5", login);
    expect(put).toMatchObject({ status: 200, body: { error: "" } });
    expect(JSON.stringify(put.body)).not.toContain("synthetic-Pw1");
    const mine = async () => (await call(admin, "mt5")).body.mt5.accounts.find((a: { user: string }) => a.user === "ali-5m");
    expect(await mine()).toMatchObject({ login: "50123456", server: "ICMarketsSC-Demo", trading: false });
    expect((await call(m.cookie, "mt5", { action: "change", user: "ali-5m", name: "riskPct", value: 0.5 })).status).toBe(200);
    expect((await call(m.cookie, "mt5", { action: "change", user: "ali-5m", name: "riskPct", value: 900 })).status).toBe(400); // the limits hold
    expect((await call(m.cookie, "mt5", { action: "change", user: "ali-5m", name: "trading", value: true })).status).toBe(200);
    expect(await mine()).toMatchObject({ trading: true, settings: { riskPct: 0.5 } });
    expect((await call(m.cookie, "mt5/history?user=ali-5m")).status).toBe(200);

    for (const body of [{ action: "key" }, { action: "revoke" }, { action: "remove", user: "ali-5m" }]) expect((await call(m.cookie, "mt5", body)).status).toBe(403);
    expect(await mine()).toMatchObject({ login: "50123456" });
    expect((await call(admin, "mt5")).body.mt5.host).toMatchObject({ set: true, hint: key.mt5.host.hint }); // the same key
    expect((await call(m.cookie, "settings?user=ali-5m")).status).toBe(403);
    expect((await call(m.cookie, "vps")).status).toBe(403);
    const acts = (await call(admin, "managers")).body.acts.map((a: { text: string }) => a.text) as string[];
    expect(acts.slice(0, 3)).toEqual([`${m.name} switched new MT5 trades on for ali-5m`, `${m.name} set MT5 riskPct to 0.5 on ali-5m`, `${m.name} put MT5 account 50123456 at ICMarketsSC-Demo on ali-5m`]);
    expect((await call(admin, "mt5", { action: "remove", user: "ali-5m" })).status).toBe(200);
  }, 60_000);

  it("closes what was opened today, not what was opened before; the admin both; what they did is written down", async () => {
    const m = await manager("trades");
    const today = await open("ali-5m", "EURUSD", Math.max(Math.floor(Date.now() / DAY) * DAY, Date.now() - MIN));
    const old = await open("ali-5m", "GBPUSD", Math.floor(Date.now() / DAY) * DAY - 1);
    const r = await call(m.cookie, "positions", { action: "close", trades: [{ user: "ali-5m", id: today }, { user: "ali-5m", id: old }, { user: "no-such", id: 1 }] });
    expect(r.status).toBe(200);
    expect(r.body.results.map((x: { error: string }) => x.error)).toEqual(["", "This trade was not opened today: only the admin can close it.", "There is no such account."]);
    expect(await openOn("ali-5m")).toEqual([old]);
    const trade = await db.asUser("ali-5m", async () => (await bot.loadAccount(await settings.loadSettings())).account.trades().find((t) => t.id === today));
    expect(trade).toMatchObject({ reason: "manual", exit: expect.closeTo(1.1002, 3) });
    // Its copies are told to close.
    const box = await db.asUser("ali-5m", async () => (await import("@/lib/alerts")).alertBox());
    expect(box.list.at(-1)).toMatchObject({ type: "close", ref: today, symbol: "EURUSD", reason: "manual" });
    expect((await call(admin, "positions", { action: "close", trades: [{ user: "ali-5m", id: old }] })).status).toBe(200);
    expect(await openOn("ali-5m")).toEqual([]);
    const acts = (await call(admin, "managers")).body.acts.map((a: { text: string }) => a.text) as string[];
    expect(acts[0]).toBe(`${m.name} closed BUY EUR/USD on ali-5m (trade ${today})`);
    expect(acts.some((t) => /set risk_per_trade_pct to 0.5 on ali-5m$/.test(t))).toBe(true);
    expect(acts.some((t) => /made the account new-one$/.test(t))).toBe(true);
    expect(acts.some((t) => t.includes(`(trade ${old})`))).toBe(false); // the admin's own
    // The accounts' own logs do not name them.
    expect((await db.asUser("ali-5m", () => db.activity(500))).some((a) => a.kind === "manager")).toBe(false);
  }, 60_000);
});

describe("a co-admin", () => {
  it("may do everything, under its own name, at once and without signing in again", async () => {
    const m = await manager("risk"); // barely anything, to start
    expect((await call(m.cookie, "mt5", { action: "key" })).status).toBe(403);
    expect((await call(admin, "managers")).body.managers.find((x: { username: string }) => x.username === m.name)).toMatchObject({ isAdmin: false });

    expect((await call(admin, "managers", { action: "admin", username: m.name, admin: true })).body.error).toBe("");
    // The same session, no new sign-in: every admin-only thing opens at once.
    expect((await call(m.cookie, "positions")).body.me).toEqual({ admin: true, name: m.name, can: ["risk"] });
    const key = (await call(m.cookie, "mt5", { action: "key" })).body;
    expect(key.mt5.host.hint).not.toBe("");
    expect((await call(m.cookie, "managers", { action: "create", username: "co2", password: PASSWORD, can: ["risk"] })).status).toBe(200);
    expect((await call(m.cookie, "managers", { action: "admin", username: "co2", admin: true })).status).toBe(200);
    expect((await call(admin, "managers")).body.managers.find((x: { username: string }) => x.username === m.name)).toMatchObject({ isAdmin: true });
    expect((await call(m.cookie, "vps")).status).not.toBe(403);
    expect((await call(m.cookie, "accounts", { action: "delete", username: "new-one", confirm: "new-one" })).status).toBe(200);
    // What a ticked power already writes down, a co-admin's name is on too
    // (unlike the one true admin); managing managers and a VPS command are
    // not written down for anyone, the co-admin included.
    expect((await call(m.cookie, "mt5", { action: "revoke" })).status).toBe(200);
    const acts = (await call(admin, "managers")).body.acts.map((a: { text: string }) => a.text) as string[];
    expect(acts[0]).toBe(`${m.name} took the VPS key away`);

    // Taking it away narrows it back to the tick alone, again without a new sign-in.
    expect((await call(admin, "managers", { action: "admin", username: m.name, admin: false })).body.error).toBe("");
    expect((await call(m.cookie, "positions")).body.me).toEqual({ admin: false, name: m.name, can: ["risk"] });
    expect((await call(m.cookie, "mt5", { action: "key" })).status).toBe(403);
    expect((await call(m.cookie, "vps")).status).toBe(403);
  }, 60_000);

  it("does not reach from a manager without the power to grant co-admin, either", async () => {
    const m = await manager("accounts"); // every other power, never admin's own
    expect((await call(m.cookie, "managers", { action: "admin", username: m.name, admin: true })).status).toBe(403);
  });
});
