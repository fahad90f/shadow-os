// SPDX-License-Identifier: GPL-3.0-or-later
// The database on Supabase (lib/db.ts over lib/supabase.ts), with the tables
// in memory in place of the project: the one-time import of what the site kept
// before (the old single-user document becomes the account "fahad", its
// shared keys everyone's), every value in its account's rows, the lock, and
// the accounts. The SQL itself (supabase/schemas/bot.sql) is applied to the project.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-supabase-"));
const file = path.join(dir, "store.json");
process.env.DATABASE_FILE = file;
delete process.env.VERCEL;
delete process.env.BLOB_READ_WRITE_TOKEN;
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

// ---- the tables, in memory ----
const t = {
  kv: new Map<string, { username: string; key: string; value: unknown; updated: number }>(),
  activity: [] as { id: number; username: string; time: number; kind: string; text: string }[],
  equity: new Map<string, { username: string; time: number; value: number }>(),
  reviews: new Map<string, { username: string; setup_id: string; time: number; result: unknown }>(),
  desk: [] as { id: number; username: string; time: number; role: string; text: string; market: string; model: string; state: string }[],
  users: new Map<string, { username: string; password_hash: string; created_at: number; last_login: number }>(),
  locks: new Map<string, number>(),
  meta: new Map<string, unknown>(),
  serial: 0,
  calls: { metaClaim: 0, bulk: 0 },
};
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v ?? null));

vi.mock("@/lib/supabase", () => ({
  supabaseSettings: () => ({ url: "https://example.supabase.co", key: "a secret key" }),
  kvGet: async (u: string, k: string) => (t.kv.has(`${u}|${k}`) ? { value: clone(t.kv.get(`${u}|${k}`)!.value) } : null),
  kvSet: async (u: string, k: string, value: unknown, updated: number) => { t.kv.set(`${u}|${k}`, { username: u, key: k, value: clone(value), updated }); },
  kvList: async (u: string, p: string) => [...t.kv.values()].filter((r) => r.username === u && r.key.startsWith(p)).sort((a, b) => a.updated - b.updated).map((r) => ({ ...r, value: clone(r.value) })),
  kvDelete: async (u: string, k: string) => { t.kv.delete(`${u}|${k}`); },
  kvDeletePrefix: async (u: string, p: string) => { for (const [id, r] of t.kv) if (r.username === u && r.key.startsWith(p)) t.kv.delete(id); },
  logInsert: async (u: string, time: number, kind: string, text: string) => { t.activity.push({ id: ++t.serial, username: u, time, kind, text }); },
  activityList: async (u: string, limit: number) => t.activity.filter((a) => a.username === u).sort((a, b) => b.id - a.id).slice(0, limit).map(({ id, time, kind, text }) => ({ id, time, kind, text })),
  equityUpsert: async (u: string, time: number, value: number) => { t.equity.set(`${u}|${time}`, { username: u, time, value }); },
  equityList: async (u: string, limit: number) => [...t.equity.values()].filter((p) => p.username === u).sort((a, b) => b.time - a.time).slice(0, limit).map(({ time, value }) => ({ time, value })),
  equityClear: async (u: string) => { for (const [id, p] of t.equity) if (p.username === u) t.equity.delete(id); },
  reviewSet: async (u: string, id: string, time: number, result: unknown) => { t.reviews.set(`${u}|${id}`, { username: u, setup_id: id, time, result: clone(result) }); },
  reviewGet: async (u: string, id: string) => (t.reviews.has(`${u}|${id}`) ? { result: clone(t.reviews.get(`${u}|${id}`)!.result) } : null),
  deskInsert: async (u: string, m: { time: number; role: string; text: string; market: string; model: string; state: string }) => { const id = ++t.serial; t.desk.push({ id, username: u, ...m }); return id; },
  deskList: async (u: string, limit: number) => t.desk.filter((m) => m.username === u).sort((a, b) => b.id - a.id).slice(0, limit).map(({ username: _u, ...m }) => m),
  deskClear: async (u: string) => { t.desk = t.desk.filter((m) => m.username !== u); },
  usersList: async () => [...t.users.values()].sort((a, b) => a.username.localeCompare(b.username)).map((u) => ({ ...u })),
  userGet: async (u: string) => (t.users.has(u) ? { ...t.users.get(u)! } : null),
  userInsert: async (u: { username: string; password_hash: string; created_at: number; last_login: number }) => { if (t.users.has(u.username)) return false; t.users.set(u.username, { ...u }); return true; },
  userUpdate: async (u: string, fields: object) => { const row = t.users.get(u); if (row) Object.assign(row, fields); },
  userDelete: async (u: string) => {
    for (const [id, r] of t.kv) if (r.username === u) t.kv.delete(id);
    t.activity = t.activity.filter((a) => a.username !== u);
    t.users.delete(u);
  },
  lockTake: async (name: string, until: number, now: number) => { if ((t.locks.get(name) ?? 0) >= now) return false; t.locks.set(name, until); return true; },
  lockRelease: async (name: string, until: number) => { if (t.locks.get(name) === until) t.locks.set(name, 0); },
  metaGet: async (k: string) => clone(t.meta.get(k) ?? null),
  metaClaim: async (k: string, v: unknown) => { t.calls.metaClaim++; if (t.meta.has(k)) return false; t.meta.set(k, clone(v)); return true; },
  metaSet: async (k: string, v: unknown) => { t.meta.set(k, clone(v)); },
  bulkUpsert: async (table: string, rows: Record<string, unknown>[]) => {
    t.calls.bulk++;
    for (const r of rows) {
      if (table === "kv") t.kv.set(`${r.username}|${r.key}`, clone(r) as never);
      if (table === "equity") t.equity.set(`${r.username}|${r.time}`, clone(r) as never);
      if (table === "reviews") t.reviews.set(`${r.username}|${r.setup_id}`, clone(r) as never);
    }
  },
  bulkInsert: async (table: string, rows: Record<string, unknown>[]) => {
    for (const r of rows) {
      if (table === "activity") t.activity.push({ id: ++t.serial, ...(clone(r) as { username: string; time: number; kind: string; text: string }) });
      if (table === "desk") t.desk.push({ id: ++t.serial, ...(clone(r) as { username: string; time: number; role: string; text: string; market: string; model: string; state: string }) });
    }
  },
  deleteRows: async (table: string, u: string) => {
    if (table === "activity") t.activity = t.activity.filter((a) => a.username !== u);
    if (table === "desk") t.desk = t.desk.filter((m) => m.username !== u);
  },
}));

let db: typeof import("@/lib/db");

beforeAll(async () => {
  // What the site kept before: one user's document (version 1), with a shared key.
  fs.writeFileSync(file, JSON.stringify({
    version: 1,
    kv: {
      settings: { value: { symbol: "XAUUSD", autoTrade: true }, updated: 10 },
      account: { value: { balance: 9_870 }, updated: 11 },
      "view:XAUUSD:15m": { value: { price: 4_000 }, updated: 12 },
      "bot:timer": { value: { last: 99 }, updated: 13 },
    },
    activity: [{ id: 1, time: 1, kind: "info", text: "first" }, { id: 2, time: 2, kind: "trade", text: "second" }], activityId: 2,
    equity: [{ time: 1, value: 10_000 }, { time: 2, value: 9_870 }],
    reviews: { "s-1": { time: 3, result: { ok: true } } },
    desk: [{ id: 1, time: 4, role: "user", text: "hello", market: "XAUUSD", model: "", state: "done" }], deskId: 1,
  }));
  db = await import("@/lib/db");
});

describe("the database on Supabase", () => {
  it("is used when the project's address and secret key are set", () => {
    expect(db.databaseKind()).toBe("supabase");
  });

  it("imports what the site kept before, once, the old data being the account fahad's", async () => {
    expect(await db.getJson("settings", null)).toEqual({ symbol: "XAUUSD", autoTrade: true }); // fahad (the default) after the import
    expect(t.kv.get("fahad|account")?.value).toEqual({ balance: 9_870 });
    expect(t.kv.get("fahad|view:XAUUSD:15m")?.value).toEqual({ price: 4_000 });
    expect(t.kv.get("|bot:timer")?.value).toEqual({ last: 99 }); // shared
    expect(t.kv.has("fahad|bot:timer")).toBe(false);
    expect((await db.activity(10)).map((a) => a.text)).toEqual(["second", "first"]);
    expect(await db.equityPoints(10)).toEqual([{ time: 2, value: 9_870 }, { time: 1, value: 10_000 }]);
    expect(await db.loadReview("s-1")).toEqual({ ok: true });
    expect((await db.deskMessages(5)).map((m) => m.text)).toEqual(["hello"]);
    const status = await db.importStatus();
    expect(status).toMatchObject({ state: "done", from: "file", users: ["fahad"], values: 4, logLines: 2, equityPoints: 2, reviews: 1, deskMessages: 1 });
    // Once: later calls do not import again.
    const bulk = t.calls.bulk;
    await db.getJson("settings", null);
    await db.setJson("x", 1);
    expect(t.calls.bulk).toBe(bulk);
    expect(t.calls.metaClaim).toBe(1);
  });

  it("keeps every value in its account's rows", async () => {
    await db.asUser("alice", async () => {
      await db.setJson("settings", { symbol: "EURUSD" });
      await db.log("info", "alice's line");
      await db.addEquity(5, 500);
      expect(await db.getJson("settings", null)).toEqual({ symbol: "EURUSD" });
      expect(await db.getJson("bot:timer", null)).toEqual({ last: 99 }); // shared
    });
    expect(t.kv.get("alice|settings")?.value).toEqual({ symbol: "EURUSD" });
    expect(await db.getJson("settings", null)).toEqual({ symbol: "XAUUSD", autoTrade: true }); // fahad's own
    expect((await db.asUser("alice", () => db.activity(5))).map((a) => a.text)).toEqual(["alice's line"]);
    await db.asUser("alice", () => db.deleteKeys("sett"));
    expect(t.kv.has("alice|settings")).toBe(false);
    expect(t.kv.has("fahad|settings")).toBe(true);
    expect(db.databaseStatus()).toMatchObject({ kind: "supabase", error: "" });
  });

  it("holds a run's lock in the database, by account", async () => {
    const got = await db.asUser("alice", () => db.withLock("tick", 60_000, async () => [...t.locks.keys()]));
    expect(got).toEqual(["alice:tick"]);
    expect(t.locks.get("alice:tick")).toBe(0); // released
    t.locks.set("bob:tick", Date.now() + 60_000); // another server runs bob's bot
    expect(await db.asUser("bob", () => db.withLock("tick", 60_000, async () => "ran"))).toBeNull();
    expect(await db.asUser("alice", () => db.withLock("tick", 60_000, async () => "ran"))).toBe("ran");
  });

  it("keeps the accounts (none made from the old site password)", async () => {
    process.env.APP_PASSWORD = "the old site password";
    const accounts = await import("@/lib/accounts");
    expect(await accounts.checkLogin("fahad", "the old site password")).toBeNull();
    expect([...t.users.keys()]).toEqual([]);
    expect(await accounts.createAccount("fahad", "fahads-long-password")).toBe("");
    expect(await accounts.checkLogin("fahad", "fahads-long-password")).toBe("fahad");
    expect([...t.users.keys()]).toEqual(["fahad"]);
    expect(t.users.get("fahad")!.password_hash.startsWith("scrypt$")).toBe(true);
    expect(await accounts.createAccount("alice", "alices-long-password")).toBe("");
    expect(await accounts.botAccounts()).toEqual(["alice", "fahad"]);
    expect(await accounts.deleteAccount("alice")).toBe("");
    expect(t.kv.has("alice|settings")).toBe(false);
    expect(await accounts.botAccounts()).toEqual(["fahad"]);
  });
});
