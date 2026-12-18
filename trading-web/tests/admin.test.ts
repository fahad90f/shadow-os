// SPDX-License-Identifier: GPL-3.0-or-later
// The admin dashboard (/admin/dashboard) edits the trade history, behind its
// own password (ADMIN_PASSWORD in the server's environment) and a session kept
// in the database (a random id in the cookie). Without it the dashboard is
// shut; the public actions no longer take trades off the history.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { makeTrade } from "@/lib/core";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-admin-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
delete process.env.OANDA_TOKEN;
delete process.env.ADMIN_PASSWORD;
process.env.MARKET_SOURCE = "demo";

const PASSWORD = "a test admin password";
const URL_ = "http://localhost/trading/api/admin";

let bot: typeof import("@/lib/bot");
let settings: typeof import("@/lib/settings");
let db: typeof import("@/lib/db");
let admin: typeof import("@/lib/admin");
let login: typeof import("@/app/api/admin/login/route");
let trades: typeof import("@/app/api/admin/trades/route");
let action: typeof import("@/app/api/action/route");

beforeAll(async () => {
  bot = await import("@/lib/bot");
  settings = await import("@/lib/settings");
  db = await import("@/lib/db");
  admin = await import("@/lib/admin");
  login = await import("@/app/api/admin/login/route");
  trades = await import("@/app/api/admin/trades/route");
  action = await import("@/app/api/action/route");
  // Three closed trades: +12.5, −4.25, −7.
  const acc = await bot.loadAccount(await settings.loadSettings());
  const s = acc.account.state();
  const day = Date.UTC(2026, 11, 3, 8);
  const made = [
    { symbol: "EURUSD", isLong: true, entry: 1.08, exit: 1.0825, pnl: 12.5, reason: "take_profit" },
    { symbol: "XAUUSD", isLong: false, entry: 2400, exit: 2404.25, pnl: -4.25, reason: "stop_loss" },
    { symbol: "USDCHF", isLong: true, entry: 0.85, exit: 0.849, pnl: -7, reason: "stop_loss" },
  ];
  for (const [i, m] of made.entries())
    s.trades.push(makeTrade({ ...m, id: 700 + i, quantity: 1000, stop: 0, takeProfit: 0, interval: "15m", reasoning: "[SBT Model 2] x",
      openedAt: day + i * 3_600_000, closedAt: day + i * 3_600_000 + 600_000 }));
  s.balance += made.reduce((a, m) => a + m.pnl, 0);
  expect(acc.account.restore(s)).toBe(true);
  await bot.saveAccount(acc.account, false, 0);
});

const get = (cookie?: string) => trades.GET(new Request(`${URL_}/trades`, { headers: cookie ? { cookie } : {} }));
const post = (body: unknown, cookie?: string) => trades.POST(new Request(`${URL_}/trades`, {
  method: "POST", headers: { "Content-Type": "application/json", ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body),
}));
const signIn = (password: string) => login.POST(new Request(`${URL_}/login`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password }),
}));
let adminCookie = "";
const balance = async () => (await bot.loadAccount(await settings.loadSettings())).account.balance();

describe("admin dashboard", () => {
  it("is shut while ADMIN_PASSWORD is not set", async () => {
    delete process.env.ADMIN_PASSWORD;
    expect((await get()).status).toBe(503);
    const r = await signIn("anything");
    expect(r.status).toBe(503);
    expect((await r.json()).error).toContain("ADMIN_PASSWORD");
    // Not even some cookie gets in.
    expect((await get("st_admin=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")).status).toBe(503);
    void admin;
  });

  it("asks for the admin password, and gives a random session id in an httpOnly cookie", async () => {
    process.env.ADMIN_PASSWORD = PASSWORD;
    expect((await get()).status).toBe(401);
    expect((await get("st_admin=not-the-hash")).status).toBe(401);
    expect((await post({ action: "remove", ids: [700] })).status).toBe(401);
    const wrong = await signIn("not it");
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get("set-cookie")).toBeNull();
    const ok = await signIn(PASSWORD);
    expect(ok.status).toBe(200);
    const cookie = ok.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/^st_admin=[A-Za-z0-9_-]{43};/);
    expect(cookie).not.toContain(encodeURIComponent(PASSWORD));
    adminCookie = cookie.split(";")[0];
    // Each sign-in is a session of its own.
    const again = (await signIn(PASSWORD)).headers.get("set-cookie") ?? "";
    expect(again.split(";")[0]).not.toBe(adminCookie);
    expect(cookie.toLowerCase()).toContain("httponly");
    expect(cookie.toLowerCase()).toContain("samesite=strict");
  });

  it("lists every closed trade, newest first", async () => {
    process.env.ADMIN_PASSWORD = PASSWORD;
    const r = await get(`other=1; ${adminCookie}`);
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.trades.map((t: { id: number }) => t.id)).toEqual([702, 701, 700]);
    expect(body.trades[0]).toMatchObject({ symbol: "USDCHF", side: "buy", pnl: -7, model: "2", interval: "15m" });
    expect(body.balance).toBeCloseTo(await balance(), 6);
  });

  it("takes trades off the history, one or several, and gives the balance back", async () => {
    process.env.ADMIN_PASSWORD = PASSWORD;
    const cookie = adminCookie;
    const start = await balance();
    let r = await post({ action: "remove", ids: [702] }, cookie);
    expect(r.status).toBe(200);
    let body = await r.json();
    expect(body.error).toBe("");
    expect(body.trades.map((t: { id: number }) => t.id)).toEqual([701, 700]);
    expect(await balance()).toBeCloseTo(start + 7, 6);
    // A list with one trade that is gone removes nothing.
    r = await post({ action: "remove", ids: [701, 702] }, cookie);
    expect(r.status).toBe(409);
    expect((await r.json()).trades.length).toBe(2);
    r = await post({ action: "remove", ids: [701, 700] }, cookie);
    body = await r.json();
    expect(r.status).toBe(200);
    expect(body.trades).toEqual([]);
    expect(await balance()).toBeCloseTo(start + 7 + 4.25 - 12.5, 6);
    expect((await post({ action: "remove", ids: [700] }, cookie)).status).toBe(409);
    expect((await post({ action: "remove", ids: [] }, cookie)).status).toBe(409);
    expect((await post({ action: "wipe", ids: [700] }, cookie)).status).toBe(400);
    const said = (await db.activity()).map((x) => x.text).filter((x) => x.startsWith("Removed from the history by you: "));
    expect(said.length).toBe(3);
    expect(said.some((x) => x.includes("USD/CHF 15m BUY 2"))).toBe(true);
  });

  it("does not let an old cookie in once the password changes, and signs out for good", async () => {
    process.env.ADMIN_PASSWORD = PASSWORD;
    const old = adminCookie;
    expect((await get(old)).status).toBe(200);
    process.env.ADMIN_PASSWORD = "a new admin password";
    expect((await get(old)).status).toBe(401);
    process.env.ADMIN_PASSWORD = PASSWORD;
    expect((await get(old)).status).toBe(401); // ended, not only refused
    const fresh = ((await signIn(PASSWORD)).headers.get("set-cookie") ?? "").split(";")[0];
    expect((await get(fresh)).status).toBe(200);
    const out = await login.DELETE(new Request(`${URL_}/login`, { method: "DELETE", headers: { cookie: fresh } }));
    expect(out.headers.get("set-cookie")?.toLowerCase()).toContain("max-age=0");
    expect((await get(fresh)).status).toBe(401); // the session itself is gone
  });

  it("is no longer a public action", async () => {
    const body = JSON.stringify({ action: "remove", id: 700 });
    // Not signed in to an account (the site has a password): refused.
    const anonymous = await action.POST(new Request("http://localhost/trading/api/action", { method: "POST", headers: { "Content-Type": "application/json" }, body }));
    expect(anonymous.status).toBe(401);
    // Signed in: an account has no such action either.
    const { createAccount } = await import("@/lib/accounts");
    const { SESSION_COOKIE, sessionCookieValue } = await import("@/lib/auth");
    const { createSession } = await import("@/lib/authstore");
    expect(await createAccount("fahad", "a long password")).toBe("");
    const sid = await createSession("fahad", { ip: "1.2.3.4", country: "", agent: "" }, "ok");
    const cookie = `${SESSION_COOKIE}=${await sessionCookieValue("fahad", sid)}`;
    const r = await action.POST(new Request("http://localhost/trading/api/action", {
      method: "POST", headers: { "Content-Type": "application/json", cookie }, body,
    }));
    expect(r.status).toBe(400);
  });
});
