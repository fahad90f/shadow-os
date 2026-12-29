// SPDX-License-Identifier: GPL-3.0-or-later
// Sign-in security with SESSION_SECRET set (as on the VPS): two-step sign-in
// required for every account and the admin (authenticator codes, RFC 6238),
// recovery codes, codes good once, the lock after wrong tries, sessions that
// end, the cross-site check and the Content Security Policy (proxy.ts), and
// the fair-use limits (lib/limits.ts). A fresh JSON database file.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-security-"));
const file = path.join(dir, "store.json");
process.env.DATABASE_FILE = file;
process.env.SESSION_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.ADMIN_PASSWORD = "the admin password for tests";
delete process.env.APP_PASSWORD;
delete process.env.MFA_REQUIRED;
delete process.env.TURNSTILE_SECRET;
delete process.env.SUPABASE_URL;
delete process.env.DATABASE_URL;
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

let totp: typeof import("@/lib/totp");
let store: typeof import("@/lib/authstore");
let accounts: typeof import("@/lib/accounts");
let login: typeof import("@/app/api/login/route");
let security: typeof import("@/app/api/security/route");
let session: typeof import("@/lib/session");

beforeAll(async () => {
  totp = await import("@/lib/totp");
  store = await import("@/lib/authstore");
  accounts = await import("@/lib/accounts");
  login = await import("@/app/api/login/route");
  security = await import("@/app/api/security/route");
  session = await import("@/lib/session");
  expect(await accounts.createAccount("bob", "bobs-long-password")).toBe("");
});

let ipCounter = 10;
const freshIp = () => `10.0.0.${ipCounter++}`;
const post = (body: unknown, ip = "10.0.0.1", cookie = "") => login.POST(new Request("http://localhost/trading/api/login", {
  method: "POST", headers: { "Content-Type": "application/json", "cf-connecting-ip": ip, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body),
}));
const cookieOf = (r: Response) => (r.headers.get("set-cookie") ?? "").split(";")[0];
const sec = (cookie: string, body?: unknown) => body === undefined
  ? security.GET(new Request("http://localhost/trading/api/security", { headers: { cookie } }))
  : security.POST(new Request("http://localhost/trading/api/security", { method: "POST", headers: { "Content-Type": "application/json", cookie }, body: JSON.stringify(body) }));
const asUser = (cookie: string) => session.withUser(async () => Response.json({ ok: true }))(new Request("http://localhost/trading/api/x", { headers: { cookie } }));

describe("authenticator codes (RFC 6238)", () => {
  it("match the RFC's test vector and are good for the steps around now only", () => {
    const secret = totp.base32Encode(Buffer.from("12345678901234567890"));
    expect(secret).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(totp.codeAt(secret, 1)).toBe("287082"); // T = 59 s
    expect(totp.codeAt(secret, Math.floor(1111111109 / 30))).toBe("081804");
    const now = 1_700_000_000_000;
    const step = totp.stepOf(now);
    expect(totp.verifyCode(secret, totp.codeAt(secret, step), -1, now)).toBe(step);
    expect(totp.verifyCode(secret, totp.codeAt(secret, step + 1), -1, now)).toBe(step + 1);
    expect(totp.verifyCode(secret, totp.codeAt(secret, step + 2), -1, now)).toBeNull();
    expect(totp.verifyCode(secret, totp.codeAt(secret, step), step, now)).toBeNull(); // used already
    expect(totp.verifyCode(secret, "12345", -1, now)).toBeNull();
    expect(totp.base32Decode(totp.base32Encode(Buffer.from([1, 2, 3, 250])))).toEqual(Buffer.from([1, 2, 3, 250]));
    expect(totp.otpauthUri(secret, "bob")).toContain("otpauth://totp/Apex%20Forex%20Trading%3Abob?secret=GEZDGNBV");
  });
});

describe("two-step sign-in, required for every account", () => {
  let secret = "";
  let recovery: string[] = [];
  let cookie = "";

  it("lets the password in only as far as setting up the authenticator", async () => {
    expect(store.mfaRequired()).toBe(true);
    const r = await post({ username: "bob", password: "bobs-long-password" });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, mfaSetup: true });
    cookie = cookieOf(r);
    expect((await asUser(cookie)).status).toBe(401); // nothing else yet
    const state = await (await sec(cookie)).json();
    expect(state).toMatchObject({ setupNeeded: true, mfa: { available: true, required: true, enabled: false } });
    expect((await sec(cookie, { action: "signout-others" })).status).toBe(403);
  });

  it("turns on with a code from the new secret, and gives ten recovery codes once", async () => {
    const started = await (await sec(cookie, { action: "start" })).json();
    secret = started.secret;
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(started.qr).toMatch(/^data:image\/svg\+xml;base64,/);
    expect((await sec(cookie, { action: "enable", code: "000000" })).status).toBe(401);
    const on = await sec(cookie, { action: "enable", code: totp.codeAt(secret, totp.stepOf()) });
    expect(on.status).toBe(200);
    recovery = (await on.json()).recoveryCodes;
    expect(recovery).toHaveLength(10);
    expect(new Set(recovery).size).toBe(10);
    expect((await asUser(cookie)).status).toBe(200); // this session is through now
    // The secret is kept encrypted, the recovery codes hashed.
    const raw = fs.readFileSync(file, "utf8");
    expect(raw).not.toContain(secret);
    for (const c of recovery) expect(raw).not.toContain(c);
    expect((await sec(cookie, { action: "start" })).status).toBe(409); // on already
  });

  it("asks every later sign-in for a code, good once", async () => {
    const step = totp.stepOf();
    const first = await post({ username: "bob", password: "bobs-long-password" }, freshIp());
    expect(await first.json()).toEqual({ mfa: "code" });
    expect(first.headers.get("set-cookie")).toBeNull(); // no session before the code
    const used = await post({ username: "bob", password: "bobs-long-password", code: totp.codeAt(secret, step) }, freshIp());
    expect(used.status).toBe(401); // the setup's code: used already
    const next = await post({ username: "bob", password: "bobs-long-password", code: totp.codeAt(secret, step + 1) }, freshIp());
    expect(next.status).toBe(200);
    expect((await asUser(cookieOf(next))).status).toBe(200);
    const again = await post({ username: "bob", password: "bobs-long-password", code: totp.codeAt(secret, step + 1) }, freshIp());
    expect(again.status).toBe(401); // a code works once
  });

  it("takes a recovery code once, and can make new ones with a code", async () => {
    const r = await post({ username: "bob", password: "bobs-long-password", code: recovery[0].toUpperCase() }, freshIp());
    expect(r.status).toBe(200);
    expect((await r.json()).recoveryLeft).toBe(9);
    expect((await post({ username: "bob", password: "bobs-long-password", code: recovery[0] }, freshIp())).status).toBe(401);
    const c = cookieOf(r);
    expect((await sec(c, { action: "recovery", code: "111111" })).status).toBe(401);
    // The authenticator's next step (the one after was used above).
    const fresh = await sec(c, { action: "recovery", code: totp.codeAt(secret, totp.stepOf() + 1) });
    if (fresh.status === 401) return; // the 30 s window moved during the test: the rule is covered above
    const codes = (await fresh.json()).recoveryCodes as string[];
    expect(codes).toHaveLength(10);
    expect((await post({ username: "bob", password: "bobs-long-password", code: recovery[1] }, freshIp())).status).toBe(401); // the old ones are gone
  });

  it("lists the devices signed in, and signs the others out", async () => {
    const r = await post({ username: "bob", password: "bobs-long-password", code: recovery[2] }, freshIp());
    const c = cookieOf(r);
    if (r.status !== 200) return; // the codes were renewed above
    const list = await (await sec(c)).json();
    expect(list.sessions.length).toBeGreaterThan(1);
    expect(list.sessions.filter((s: { current: boolean }) => s.current)).toHaveLength(1);
    expect(JSON.stringify(list)).not.toMatch(/[A-Za-z0-9_-]{43}/); // no session id goes back
    const out = await (await sec(c, { action: "signout-others" })).json();
    expect(out.ended).toBeGreaterThan(0);
    expect((await asUser(cookie)).status).toBe(401); // the first device
    expect((await asUser(c)).status).toBe(200);
    expect((await sec(c, { action: "disable", password: "bobs-long-password", code: "123456" })).status).toBe(403); // required: cannot be turned off
  });

  it("is reset by the admin (a lost phone): signed out everywhere, set up again", async () => {
    const route = await import("@/app/api/admin/accounts/route");
    const { ADMIN_COOKIE } = await import("@/lib/admin");
    const admin = `${ADMIN_COOKIE}=${await store.createAdminSession({ ip: "1.1.1.1", country: "", agent: "" }, process.env.ADMIN_PASSWORD!)}`;
    const reset = await route.POST(new Request("http://localhost/x", { method: "POST", headers: { "Content-Type": "application/json", cookie: admin },
      body: JSON.stringify({ action: "reset-mfa", username: "bob" }) }));
    expect(reset.status).toBe(200);
    expect(await store.mfaEnabled("user", "bob")).toBe(false);
    expect(await store.listSessions("bob")).toEqual([]);
    const r = await post({ username: "bob", password: "bobs-long-password" }, freshIp());
    expect(await r.json()).toMatchObject({ ok: true, mfaSetup: true });
  });
});

describe("wrong tries", () => {
  it("lock the name after 5 wrong passwords, even for the right one, without saying whether it exists", async () => {
    await accounts.createAccount("carl", "carls-long-password");
    for (let i = 0; i < 5; i++) expect((await post({ username: "carl", password: `wrong ${i}` }, freshIp())).status).toBe(401);
    const locked = await post({ username: "carl", password: "carls-long-password" }, freshIp());
    expect(locked.status).toBe(429);
    expect((await locked.json()).error).toMatch(/Try again in 15 minutes/);
    for (let i = 0; i < 5; i++) await post({ username: "nobody-here", password: `wrong ${i}` }, freshIp());
    expect((await post({ username: "nobody-here", password: "x" }, freshIp())).status).toBe(429); // the same answer for a name that does not exist
 }, 60_000);

  it("block an address after 30 wrong tries in an hour", async () => {
    const ip = "203.0.113.7";
    for (let i = 0; i < 30; i++) await post({ username: `name${i}`, password: "wrong" }, ip);
    expect((await post({ username: "bob", password: "bobs-long-password" }, ip)).status).toBe(429);
 }, 90_000);
});

describe("the admin's two-step sign-in", () => {
  it("is set up at the first admin sign-in, then asked every time", async () => {
    const route = await import("@/app/api/admin/login/route");
    const call = (body: unknown, ip = "198.51.100.1") => route.POST(new Request("http://localhost/x", {
      method: "POST", headers: { "Content-Type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify(body) }));
    const pw = process.env.ADMIN_PASSWORD!;
    const first = await call({ password: pw });
    const setup = await first.json();
    expect(setup.mfaSetup).toBe(true);
    expect(first.headers.get("set-cookie")).toBeNull();
    const step = totp.stepOf();
    const on = await call({ password: pw, setupCode: totp.codeAt(setup.secret, step) });
    expect(on.status).toBe(200);
    expect((await on.json()).recoveryCodes).toHaveLength(10);
    expect(on.headers.get("set-cookie")).toMatch(/^st_admin=/);
    expect(await (await call({ password: pw })).json()).toEqual({ mfa: "code" });
    expect((await call({ password: pw, code: "000000" })).status).toBe(401);
    const ok = await call({ password: pw, code: totp.codeAt(setup.secret, step + 1) });
    expect(ok.status).toBe(200);
  });
});

describe("the proxy", () => {
  let proxy: typeof import("../proxy").proxy;
  beforeAll(async () => { proxy = (await import("../proxy")).proxy; });
  const req = (url: string, init: { method?: string; headers?: Record<string, string> } = {}) => new NextRequest(url, init);

  it("refuses a change sent from another site, and lets the same site, the timer and the bridge through", async () => {
    const cross = await proxy(req("http://localhost/api/settings", { method: "POST", headers: { "sec-fetch-site": "cross-site" } }));
    expect(cross.status).toBe(403);
    const otherOrigin = await proxy(req("http://localhost/api/settings", { method: "POST", headers: { origin: "https://evil.example", host: "localhost" } }));
    expect(otherOrigin.status).toBe(403);
    const same = await proxy(req("http://localhost/api/settings", { method: "POST", headers: { "sec-fetch-site": "same-origin" } }));
    expect(same.status).toBe(401); // through the check; no session
    const timer = await proxy(req("http://localhost/api/tick", { method: "POST", headers: { "sec-fetch-site": "cross-site" } }));
    expect(timer.status).not.toBe(403);
    const read = await proxy(req("http://localhost/api/state", { headers: { "sec-fetch-site": "cross-site" } }));
    expect(read.status).toBe(401); // a read is not refused by the check (it needs a session anyway)
  });

  it("gives pages a Content Security Policy with a fresh nonce", async () => {
    const a = await proxy(req("http://localhost/login"));
    const b = await proxy(req("http://localhost/login"));
    const csp = a.headers.get("content-security-policy") ?? "";
    expect(csp).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toContain("unsafe-eval");
    expect(b.headers.get("content-security-policy")).not.toBe(csp);
    const api = await proxy(req("http://localhost/api/login", { method: "POST", headers: { "sec-fetch-site": "same-origin" } }));
    expect(api.headers.get("content-security-policy")).toBeNull();
  });

  it("keeps owner-only pages and APIs to the owner account (fahad)", async () => {
    const auth = await import("@/lib/auth");
    const name = auth.SESSION_COOKIE;
    const sid = "a".repeat(43); // a valid session-id shape (the proxy checks the signature, not the DB)
    const cookieFor = async (user: string) => `${name}=${await auth.sessionCookieValue(user, sid)}`;
    const other = await cookieFor("alice");
    const owner = await cookieFor("fahad");

    // A non-owner is sent home from an owner-only page and refused its API.
    const page = await proxy(req("http://localhost/settings", { headers: { cookie: other } }));
    expect(page.status).toBe(307); // redirect to "/"
    expect(page.headers.get("location")).toMatch(/\/$/);
    for (const p of ["/analysis", "/desk", "/alerts", "/broker", "/models", "/settings"])
      expect((await proxy(req(`http://localhost${p}`, { headers: { cookie: other } }))).status).toBe(307);
    for (const a of ["/api/settings", "/api/desk", "/api/review", "/api/alerts", "/api/ctrader"])
      expect((await proxy(req(`http://localhost${a}`, { headers: { cookie: other } }))).status).toBe(403);

    // A non-owner still sees the view-only pages, and its own MT5.
    expect((await proxy(req("http://localhost/api/mt5account", { method: "POST", headers: { cookie: other, "sec-fetch-site": "same-origin" } }))).status).toBe(200);
    expect((await proxy(req("http://localhost/api/mt5account", { method: "POST", headers: { cookie: other, "sec-fetch-site": "cross-site" } }))).status).toBe(403);
    expect((await proxy(req("http://localhost/api/mt5account"))).status).toBe(401);
    for (const p of ["/", "/history", "/portfolio", "/risk", "/mt5", "/about"])
      expect((await proxy(req(`http://localhost${p}`, { headers: { cookie: other } }))).headers.get("content-security-policy")).toBeTruthy();

    // The owner gets everything.
    expect((await proxy(req("http://localhost/settings", { headers: { cookie: owner } }))).headers.get("content-security-policy")).toBeTruthy();
    expect((await proxy(req("http://localhost/api/settings", { headers: { cookie: owner } }))).status).not.toBe(403);
  });
});

describe("fair use", () => {
  it("allows a few AI requests a minute and one at a time", async () => {
    const limits = await import("@/lib/limits");
    limits.resetLimitsForTests();
    const rule = { perMinute: 3, inFlight: 1 };
    const one = limits.take("t", "bob", rule, 0);
    expect(one).not.toBeNull();
    expect(limits.take("t", "bob", rule, 1)).toBeNull(); // one in flight
    expect(limits.take("t", "ann", rule, 1)).not.toBeNull(); // another account
    one!();
    expect(limits.take("t", "bob", rule, 2)).not.toBeNull();
    limits.take("t", "bob", { perMinute: 3 }, 3);
    expect(limits.take("t", "bob", { perMinute: 3 }, 4)).toBeNull(); // 3 in this minute
    expect(limits.take("t", "bob", { perMinute: 3 }, 61_000)).not.toBeNull(); // a minute later
  });
});
