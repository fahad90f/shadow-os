// SPDX-License-Identifier: GPL-3.0-or-later
// Accounts: each has its own data (lib/db.ts), the old single-user data is
// the account "fahad" (no longer made from APP_PASSWORD: the admin makes every
// account), sign-in with a username and a password gives a signed session
// cookie for a session kept in the database (lib/auth.ts, lib/authstore.ts),
// the API runs as that account (lib/session.ts), and only the admin creates
// accounts. A fresh JSON database file.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-accounts-"));
const file = path.join(dir, "store.json");
process.env.DATABASE_FILE = file;
process.env.APP_PASSWORD = "the old site password";
process.env.ADMIN_PASSWORD = "the admin password";
delete process.env.OANDA_TOKEN;
delete process.env.MARKET_SOURCE;
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

let db: typeof import("@/lib/db");
let accounts: typeof import("@/lib/accounts");
let auth: typeof import("@/lib/auth");

beforeAll(async () => {
  // The site before accounts: a version 1 document of one user, with a shared key.
  fs.writeFileSync(file, JSON.stringify({
    version: 1, kv: { settings: { value: { symbol: "XAUUSD" }, updated: 1 }, "news:calendar": { value: { read: 5 }, updated: 1 } },
    activity: [{ id: 1, time: 1, kind: "info", text: "an old line" }], activityId: 1, equity: [{ time: 1, value: 10_000 }], reviews: {}, desk: [], deskId: 0,
  }));
  db = await import("@/lib/db");
  accounts = await import("@/lib/accounts");
  auth = await import("@/lib/auth");
});

describe("the data of the site before accounts", () => {
  it("is the account fahad's; the shared keys are everyone's", async () => {
    expect(await db.getJson("settings", null)).toEqual({ symbol: "XAUUSD" }); // the default account: fahad
    expect((await db.activity(5)).map((a) => a.text)).toEqual(["an old line"]);
    expect(await db.asUser("fahad", () => db.getJson("settings", null))).toEqual({ symbol: "XAUUSD" });
    expect(await db.asUser("someone", () => db.getJson("settings", null))).toBeNull(); // another account: nothing of fahad's
    expect(await db.asUser("someone", () => db.getJson("news:calendar", null))).toEqual({ read: 5 }); // shared
    const doc = db.parseDoc(fs.readFileSync(file, "utf8"));
    expect(Object.keys(doc.users).sort()).toEqual(["", "fahad"]);
  });

  it("does not let anybody in with the site's old password; the admin makes fahad", async () => {
    expect(await accounts.listAccounts()).toEqual([]);
    expect(await accounts.checkLogin("fahad", "the old site password")).toBeNull();
    expect(await accounts.listAccounts()).toEqual([]); // nothing made by a sign-in
    expect(await accounts.createAccount("fahad", "fahads-own-password")).toBe("");
    expect(await accounts.checkLogin("Fahad ", "fahads-own-password")).toBe("fahad");
    const [f] = await accounts.listAccounts();
    expect(f.lastLogin).toBeGreaterThan(0);
    // The password is kept as a salted hash (2^15 rounds), never as typed.
    expect(fs.readFileSync(file, "utf8")).not.toContain("fahads-own-password");
    expect(fs.readFileSync(file, "utf8")).toContain("scrypt$32768$");
  });

  it("makes an older, lighter hash again at the next right sign-in", async () => {
    const light = `scrypt$16384$8$1$${Buffer.alloc(16, 7).toString("base64")}$`;
    const { scryptSync } = await import("node:crypto");
    const hash = scryptSync("lighter-password", Buffer.alloc(16, 7), 32, { N: 16384, r: 8, p: 1 }).toString("base64");
    await db.accountCreate({ username: "legacy", passwordHash: light + hash, createdAt: 1, lastLogin: 0 });
    expect(await accounts.checkLogin("legacy", "lighter-password")).toBe("legacy");
    expect((await db.accountGet("legacy"))?.passwordHash.startsWith("scrypt$32768$")).toBe(true);
    expect(await accounts.checkLogin("legacy", "lighter-password")).toBe("legacy");
    await accounts.deleteAccount("legacy");
  });
});

describe("each account", () => {
  it("has its own settings, log, equity curve, reviews and desk", async () => {
    await db.asUser("alice", async () => {
      await db.setJson("settings", { symbol: "EURUSD" });
      await db.log("info", "alice's line");
      await db.addEquity(5, 500);
      await db.saveReview("s1", 1, { by: "alice" });
      await db.addDeskMessage({ time: 1, role: "user", text: "alice asks", market: "", model: "", state: "done" });
    });
    await db.asUser("bob", async () => {
      expect(await db.getJson("settings", null)).toBeNull();
      expect(await db.activity(10)).toEqual([]);
      expect(await db.equityPoints(10)).toEqual([]);
      expect(await db.loadReview("s1")).toBeNull();
      expect(await db.deskMessages(10)).toEqual([]);
      await db.setJson("settings", { symbol: "GBPUSD" });
    });
    expect(await db.asUser("alice", () => db.getJson("settings", null))).toEqual({ symbol: "EURUSD" });
    expect(await db.asUser("bob", () => db.getJson("settings", null))).toEqual({ symbol: "GBPUSD" });
    expect(await db.getJson("settings", null)).toEqual({ symbol: "XAUUSD" }); // fahad's untouched
    expect((await db.asUser("alice", () => db.activity(5))).map((a) => a.text)).toEqual(["alice's line"]);
  });

  it("runs the bot one at a time, apart from the others", async () => {
    let inside = 0;
    const a = db.asUser("alice", () => db.withLock("tick", 5000, async () => { inside++; await new Promise((r) => setTimeout(r, 30)); return "a"; }));
    const b = db.asUser("bob", () => db.withLock("tick", 5000, async () => { inside++; return "b"; })); // another account: not held back
    const a2 = db.asUser("alice", () => db.withLock("tick", 5000, async () => "again")); // the same account: busy
    expect(await Promise.all([a, b, a2])).toEqual(["a", "b", null]);
    expect(inside).toBe(2);
  });
});

describe("the accounts the admin makes", () => {
  it("need a valid username and a password of 12 or more, once each", async () => {
    expect(await accounts.createAccount("Alice", "alice-secret-1")).toBe("");
    expect(await accounts.createAccount("alice", "another-pass-1")).toBe("The username alice is taken.");
    expect(await accounts.createAccount("a", "alice-secret-1")).toMatch(/^A username is/);
    expect(await accounts.createAccount("has space", "alice-secret-1")).toMatch(/^A username is/);
    expect(await accounts.createAccount("bob", "eleven-char")).toBe("A password has at least 12 characters.");
    expect(await accounts.createAccount("bob", "bobs-password-1")).toBe("");
    expect((await accounts.listAccounts()).map((a) => a.username)).toEqual(["alice", "bob", "fahad"]);
    expect(await accounts.botAccounts()).toEqual(["alice", "bob", "fahad"]);
    // BOT_ACCOUNTS: only those (the others keep their data).
    process.env.BOT_ACCOUNTS = " Fahad, bob ,nobody";
    try {
      expect(accounts.botOnly()).toEqual(["fahad", "bob", "nobody"]);
      expect(await accounts.botAccounts()).toEqual(["bob", "fahad"]);
      expect((await accounts.listAccounts()).map((a) => a.username)).toEqual(["alice", "bob", "fahad"]);
    } finally {
      delete process.env.BOT_ACCOUNTS;
    }
    expect(accounts.botOnly()).toBeNull();
  });

  it("sign in with their own password, which the admin can change", async () => {
    expect(await accounts.checkLogin("alice", "alice-secret-1")).toBe("alice");
    expect(await accounts.checkLogin("alice", "bobs-password-1")).toBeNull();
    expect(await accounts.checkLogin("nobody", "alice-secret-1")).toBeNull();
    expect(await accounts.setPassword("alice", "new-secret-123")).toBe("");
    expect(await accounts.checkLogin("alice", "alice-secret-1")).toBeNull();
    expect(await accounts.checkLogin("alice", "new-secret-123")).toBe("alice");
    expect(await accounts.setPassword("alice", "too-short")).toBe("A password has at least 12 characters.");
    expect(await accounts.setPassword("nobody", "whatever-long-1")).toBe("There is no such account.");
  });

  it("are deleted with all their data", async () => {
    expect(await accounts.deleteAccount("bob")).toBe("");
    expect(await accounts.accountExists("bob")).toBe(false);
    expect(await db.asUser("bob", () => db.getJson("settings", null))).toBeNull();
    expect(await accounts.deleteAccount("bob")).toBe("There is no such account.");
  });
});

describe("signing in", () => {
  it("gives a signed session cookie that cannot be changed, for a session the database keeps", async () => {
    expect(auth.signInRequired()).toBe(true);
    const store = await import("@/lib/authstore");
    const info = { ip: "1.2.3.4", country: "PK", agent: "test" };
    const sid = await store.createSession("alice", info, "ok", false, 1_000);
    const cookie = await auth.sessionCookieValue("alice", sid);
    expect(await auth.sessionClaim(cookie)).toEqual({ username: "alice", sid });
    expect(await auth.sessionUser(cookie.replace("alice.", "fahad."))).toBeNull(); // another name: the signature fails
    expect(await auth.sessionUser(`alice.${sid}.forged`)).toBeNull();
    expect(await auth.sessionUser("alice.99999999999999.x")).toBeNull(); // the old kind of cookie
    expect(await auth.sessionUser(undefined)).toBeNull();
    // The session: alive, then gone after 24 hours unused or 7 days in all.
    expect((await store.getSession("alice", sid, 2_000))?.ip).toBe("1.2.3.4");
    expect(await store.getSession("alice", sid, 2_000 + 25 * 3_600_000)).toBeNull();
    const sid2 = await store.createSession("alice", info, "ok", false, 10_000);
    let t = 10_000;
    for (let i = 0; i < 7; i++) { t += 23 * 3_600_000; expect(await store.getSession("alice", sid2, t)).not.toBeNull(); }
    t += 23 * 3_600_000;
    expect(await store.getSession("alice", sid2, t)).toBeNull(); // past 7 days, however often used
    expect(await store.getSession("alice", "not-a-session", 11_000)).toBeNull();
  });

  it("'remember me' keeps a session for 30 days, even unused, then ends it", async () => {
    const store = await import("@/lib/authstore");
    const info = { ip: "1.2.3.4", country: "PK", agent: "test" };
    const sid = await store.createSession("bob", info, "ok", true, 1_000);
    // Still alive after 10 days unused (a normal session would have ended at 24h / 7 days).
    expect((await store.getSession("bob", sid, 1_000 + 10 * 86_400_000))?.ip).toBe("1.2.3.4");
    expect(await store.getSession("bob", sid, 1_000 + 29 * 86_400_000)).not.toBeNull();
    // Gone once past 30 days.
    expect(await store.getSession("bob", sid, 1_000 + 31 * 86_400_000)).toBeNull();
  });

  it("through the login route, with the account's own data afterwards", async () => {
    const login = await import("@/app/api/login/route");
    const post = (body: unknown) => login.POST(new Request("http://localhost/trading/api/login", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    }));
    const wrong = await post({ username: "alice", password: "nope" });
    expect(wrong.status).toBe(401);
    expect(await wrong.json()).toEqual({ error: "Wrong username or password." });
    const ok = await post({ username: "alice", password: "new-secret-123" });
    expect(ok.status).toBe(200);
    const cookie = (ok.headers.get("set-cookie") ?? "").split(";")[0];
    expect(cookie.startsWith(`${auth.SESSION_COOKIE}=alice.`)).toBe(true);
    // An API route runs as alice: her settings, not fahad's.
    const { withUser } = await import("@/lib/session");
    const whose = withUser(async () => Response.json({ user: db.currentUser(), settings: await db.getJson("settings", null) }));
    const as = await whose(new Request("http://localhost/trading/api/x", { headers: { cookie } }));
    expect(await as.json()).toEqual({ user: "alice", settings: { symbol: "EURUSD" } });
    expect((await whose(new Request("http://localhost/trading/api/x"))).status).toBe(401); // no cookie
    // A deleted account's cookie no longer works.
    await accounts.createAccount("carol", "carols-password");
    const carolIn = await post({ username: "carol", password: "carols-password" });
    const carol = (carolIn.headers.get("set-cookie") ?? "").split(";")[0];
    expect((await whose(new Request("http://localhost/x", { headers: { cookie: carol } }))).status).toBe(200);
    await accounts.deleteAccount("carol");
    expect((await whose(new Request("http://localhost/x", { headers: { cookie: carol } }))).status).toBe(401);
    // Signing out ends the session itself, not only the cookie.
    const out = await login.DELETE(new Request("http://localhost/x", { method: "DELETE", headers: { cookie } }));
    expect(out.headers.get("set-cookie")?.toLowerCase()).toContain("max-age=0");
    expect((await whose(new Request("http://localhost/trading/api/x", { headers: { cookie } }))).status).toBe(401);
    // A new password signs out everywhere (the admin's change, app/api/admin/accounts).
    const again = await post({ username: "alice", password: "new-secret-123" });
    const c2 = (again.headers.get("set-cookie") ?? "").split(";")[0];
    expect((await whose(new Request("http://localhost/x", { headers: { cookie: c2 } }))).status).toBe(200);
    const store = await import("@/lib/authstore");
    expect(await store.endAllSessions("alice")).toBeGreaterThan(0);
    expect((await whose(new Request("http://localhost/x", { headers: { cookie: c2 } }))).status).toBe(401);
  });

  it("has no sign-up: only the admin makes accounts", async () => {
    const route = await import("@/app/api/admin/accounts/route");
    const { ADMIN_COOKIE } = await import("@/lib/admin");
    const store = await import("@/lib/authstore");
    const call = (body?: unknown, admin = true) => {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (admin) headers.cookie = `${ADMIN_COOKIE}=${encodeURIComponent("")}`;
      return headers;
    };
    // Without the admin cookie: refused.
    const no = await route.POST(new Request("http://localhost/x", { method: "POST", headers: call(), body: JSON.stringify({ action: "create", username: "dave", password: "daves-password" }) }));
    expect(no.status).toBe(401);
    const admin = `${ADMIN_COOKIE}=${await store.createAdminSession({ ip: "1.2.3.4", country: "", agent: "" }, "the admin password")}`;
    const make = await route.POST(new Request("http://localhost/x", { method: "POST", headers: { "Content-Type": "application/json", cookie: admin },
      body: JSON.stringify({ action: "create", username: "dave", password: "daves-password" }) }));
    expect(make.status).toBe(200);
    const listed = (await make.json()) as { accounts: { username: string }[]; database: string };
    expect(listed.accounts.map((a) => a.username)).toContain("dave");
    expect(listed.database).toBe("file");
    expect(JSON.stringify(listed)).not.toContain("scrypt"); // no password hashes go to the browser
    // Deleting needs the username typed again.
    const slip = await route.POST(new Request("http://localhost/x", { method: "POST", headers: { "Content-Type": "application/json", cookie: admin },
      body: JSON.stringify({ action: "delete", username: "dave", confirm: "dav" }) }));
    expect(slip.status).toBe(400);
    expect(await accounts.accountExists("dave")).toBe(true);
    const gone = await route.POST(new Request("http://localhost/x", { method: "POST", headers: { "Content-Type": "application/json", cookie: admin },
      body: JSON.stringify({ action: "delete", username: "dave", confirm: "dave" }) }));
    expect(gone.status).toBe(200);
    expect(await accounts.accountExists("dave")).toBe(false);
  });
});
