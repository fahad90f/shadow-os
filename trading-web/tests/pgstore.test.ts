// SPDX-License-Identifier: GPL-3.0-or-later
// The VPS database (lib/pgstore.ts over deploy/vps/schema.sql) against a real
// PostgreSQL: TEST_DATABASE_URL names a database with the schema applied,
// reached as the bot's role (apexbot). Without it these tests are skipped.
// Then the whole site (lib/db.ts) on those tables: an account's values, its
// log, curve, desk and reviews, the lock, the accounts.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const url = (process.env.TEST_DATABASE_URL ?? "").trim();
const run = url ? describe : describe.skip;

run("PostgreSQL tables (lib/pgstore.ts)", () => {
  let pg: typeof import("@/lib/pgstore");
  let raw: import("pg").Pool;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.DATABASE_FILE = "/nonexistent/apexforex-test.json"; // nothing to import
    pg = await import("@/lib/pgstore");
    const { Pool } = await import("pg");
    raw = new Pool({ connectionString: url, max: 2 });
  });
  afterAll(async () => {
    await pg.closePool();
    await raw.end();
    delete process.env.DATABASE_URL;
  });
  beforeEach(async () => {
    for (const t of ["kv", "activity", "equity", "reviews", "desk", "locks", "app_meta", "app_users"]) await raw.query(`delete from ${t}`);
  });

  it("is chosen by DATABASE_URL", async () => {
    const { tablesKind } = await import("@/lib/tables");
    expect(pg.postgresSettings()?.url).toBe(url);
    expect(tablesKind()).toBe("postgres");
  });

  it("keeps any JSON value, per account and key", async () => {
    const values: unknown[] = [{ a: 1, b: [1, "x", null], c: { d: true } }, [1, 2, 3], "text", 12.5, true, null];
    for (const [i, v] of values.entries()) await pg.kvSet("fahad", `k${i}`, v, 100 + i);
    for (const [i, v] of values.entries()) expect((await pg.kvGet("fahad", `k${i}`))?.value).toEqual(v);
    expect(await pg.kvGet("fahad", "nothing")).toBeNull();
    expect(await pg.kvGet("5m", "k0")).toBeNull();
    await pg.kvSet("fahad", "k0", { a: 2 }, 200); // an update, not a second row
    expect((await pg.kvGet("fahad", "k0"))?.value).toEqual({ a: 2 });
    const n = await raw.query("select count(*)::int as n from kv where username = 'fahad' and key = 'k0'");
    expect(n.rows[0].n).toBe(1);
  });

  it("lists and deletes by prefix, with %, _ and \\ taken literally", async () => {
    await pg.kvSet("fahad", "bot:a_1", 1, 3);
    await pg.kvSet("fahad", "bot:ab1", 2, 1);
    await pg.kvSet("fahad", "bot:a%x", 3, 2);
    await pg.kvSet("fahad", "bot:a\\y", 4, 4);
    await pg.kvSet("fahad", "other", 5, 5);
    expect((await pg.kvList("fahad", "bot:a_")).map((r) => r.key)).toEqual(["bot:a_1"]);
    expect((await pg.kvList("fahad", "bot:a%")).map((r) => r.key)).toEqual(["bot:a%x"]);
    expect((await pg.kvList("fahad", "bot:a\\")).map((r) => r.key)).toEqual(["bot:a\\y"]);
    expect((await pg.kvList("fahad", "bot:")).map((r) => r.key)).toEqual(["bot:ab1", "bot:a%x", "bot:a_1", "bot:a\\y"]); // oldest first
    const listed = await pg.kvList("fahad", "bot:ab");
    expect(typeof listed[0].updated).toBe("number");
    await pg.kvDeletePrefix("fahad", "bot:a_");
    expect((await pg.kvList("fahad", "bot:")).length).toBe(3);
    await pg.kvDelete("fahad", "other");
    expect(await pg.kvGet("fahad", "other")).toBeNull();
  });

  it("keeps the log, the curve, the reviews and the desk, newest first, with numbers", async () => {
    await pg.logInsert("fahad", 1000, "info", "first");
    await pg.logInsert("fahad", 2000, "trade", "second");
    await pg.logInsert("5m", 1500, "info", "other account");
    const log = await pg.activityList("fahad", 10);
    expect(log.map((r) => r.text)).toEqual(["second", "first"]);
    expect(typeof log[0].id).toBe("number");
    expect(log[0].time).toBe(2000);

    await pg.equityUpsert("fahad", 1, 10000);
    await pg.equityUpsert("fahad", 2, 10100.5);
    await pg.equityUpsert("fahad", 2, 10200.25); // same time: replaced
    expect(await pg.equityList("fahad", 10)).toEqual([{ time: 2, value: 10200.25 }, { time: 1, value: 10000 }]);
    await pg.equityClear("fahad");
    expect(await pg.equityList("fahad", 10)).toEqual([]);

    await pg.reviewSet("fahad", "oanda:XAUUSD:5m:1", 5, { verdict: "take", why: ["a"] });
    await pg.reviewSet("fahad", "oanda:XAUUSD:5m:1", 6, { verdict: "skip" });
    expect(await pg.reviewGet("fahad", "oanda:XAUUSD:5m:1")).toEqual({ result: { verdict: "skip" } });
    expect(await pg.reviewGet("fahad", "none")).toBeNull();

    const id1 = await pg.deskInsert("fahad", { time: 1, role: "user", text: "hello", market: "", model: "", state: "" });
    const id2 = await pg.deskInsert("fahad", { time: 2, role: "assistant", text: "hi", market: "XAUUSD", model: "m", state: "done" });
    expect(id2).toBeGreaterThan(id1);
    expect(await pg.deskList("fahad", 10)).toEqual([
      { id: id2, time: 2, role: "assistant", text: "hi", market: "XAUUSD", model: "m", state: "done" },
      { id: id1, time: 1, role: "user", text: "hello", market: "", model: "", state: "" },
    ]);
    await pg.deskClear("fahad");
    expect(await pg.deskList("fahad", 10)).toEqual([]);
  });

  it("trims an account's log to the newest rows", async () => {
    for (let i = 0; i < 30; i++) await raw.query("insert into activity (username, time, kind, text) values ('fahad', $1, 'info', $2)", [i, `line ${i}`]);
    await raw.query("insert into activity (username, time, kind, text) values ('5m', 1, 'info', 'kept')");
    await raw.query("select trim_rows('activity', 'fahad', 10)");
    const left = await pg.activityList("fahad", 100);
    expect(left.length).toBe(11); // the newest 10 and the one at the boundary, as the same function does on Supabase
    expect(left[0].text).toBe("line 29");
    expect((await pg.activityList("5m", 10)).length).toBe(1);
  });

  it("knows the accounts", async () => {
    expect(await pg.userInsert({ username: "fahad", password_hash: "h1", created_at: 1, last_login: 0 })).toBe(true);
    expect(await pg.userInsert({ username: "fahad", password_hash: "h2", created_at: 2, last_login: 0 })).toBe(false);
    expect(await pg.userInsert({ username: "5m", password_hash: "h3", created_at: 3, last_login: 0 })).toBe(true);
    expect((await pg.usersList()).map((u) => u.username)).toEqual(["5m", "fahad"]);
    await pg.userUpdate("fahad", { last_login: 99 });
    await pg.userUpdate("fahad", { password_hash: "h9" });
    expect(await pg.userGet("fahad")).toEqual({ username: "fahad", password_hash: "h9", created_at: 1, last_login: 99 });
    expect(await pg.userGet("nobody")).toBeNull();
    await pg.kvSet("5m", "settings", { a: 1 }, 1);
    await pg.logInsert("5m", 1, "info", "x");
    await pg.userDelete("5m");
    expect(await pg.userGet("5m")).toBeNull();
    expect(await pg.kvGet("5m", "settings")).toBeNull();
    expect(await pg.activityList("5m", 10)).toEqual([]);
  });

  it("gives a lock to one run at a time, and takes back an expired one", async () => {
    expect(await pg.lockTake("fahad:tick", 1000, 0)).toBe(true);
    expect(await pg.lockTake("fahad:tick", 2000, 500)).toBe(false); // held until 1000
    expect(await pg.lockTake("5m:tick", 2000, 500)).toBe(true); // another account's
    await pg.lockRelease("fahad:tick", 999); // not ours: stays
    expect(await pg.lockTake("fahad:tick", 2000, 600)).toBe(false);
    await pg.lockRelease("fahad:tick", 1000);
    expect(await pg.lockTake("fahad:tick", 3000, 700)).toBe(true);
    expect(await pg.lockTake("fahad:tick", 5000, 3001)).toBe(true); // expired at 3000
  });

  it("keeps markers, claimed once", async () => {
    expect(await pg.metaGet("import")).toBeNull();
    expect(await pg.metaClaim("import", { state: "running" }, 1)).toBe(true);
    expect(await pg.metaClaim("import", { state: "running" }, 2)).toBe(false);
    await pg.metaSet("import", { state: "done", n: [1, 2] }, 3);
    expect(await pg.metaGet("import")).toEqual({ state: "done", n: [1, 2] });
  });

  it("imports many rows at once", async () => {
    const kv = Array.from({ length: 1203 }, (_, i) => ({ username: "fahad", key: `k${i}`, value: { i }, updated: i }));
    await pg.bulkUpsert("kv", kv, "username,key");
    await pg.bulkUpsert("kv", [{ username: "fahad", key: "k1", value: ["again"], updated: 5 }], "username,key");
    expect((await raw.query("select count(*)::int as n from kv")).rows[0].n).toBe(1203);
    expect((await pg.kvGet("fahad", "k1"))?.value).toEqual(["again"]);
    await pg.bulkInsert("activity", Array.from({ length: 700 }, (_, i) => ({ username: "fahad", time: i, kind: "info", text: `l${i}` })));
    await pg.bulkInsert("desk", [{ username: "fahad", time: 1, role: "user", text: "x" }]);
    expect((await pg.activityList("fahad", 1000)).length).toBe(700);
    expect((await pg.deskList("fahad", 5))[0]).toMatchObject({ text: "x", market: "", model: "", state: "" });
    await pg.deleteRows("activity", "fahad");
    expect(await pg.activityList("fahad", 10)).toEqual([]);
  });

  it("runs the site's own storage (lib/db.ts) on these tables", async () => {
    const db = await import("@/lib/db");
    expect(db.databaseKind()).toBe("postgres");
    await db.asUser("fahad", async () => {
      await db.setJson("settings", { interval: "5m", markets: ["XAUUSD"] });
      expect(await db.getJson("settings", null)).toEqual({ interval: "5m", markets: ["XAUUSD"] });
      await db.log("info", "hello from the VPS database");
      expect((await db.activity(5))[0].text).toBe("hello from the VPS database");
      const got = await db.withLock("tick", 30_000, async () => "ran");
      expect(got).toBe("ran");
    });
    expect((await pg.kvGet("fahad", "settings"))?.value).toEqual({ interval: "5m", markets: ["XAUUSD"] });
    expect(db.databaseStatus()).toMatchObject({ kind: "postgres", error: "" });
  });
});
