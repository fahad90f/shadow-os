// SPDX-License-Identifier: GPL-3.0-or-later
// The JSON file database (lib/db.ts): what is written is on disk at once and
// read back after a restart, another process's change is seen, a damaged
// file is kept aside, the lock lets one run at a time, the log and the equity
// curve keep their newest entries, and readers get copies.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-db-"));
const file = path.join(dir, "nested", "store.json");
process.env.DATABASE_FILE = file;

const db = await import("@/lib/db");
// The file holds every account (version 2); the tests' data is the default account's.
const disk = () => JSON.parse(fs.readFileSync(file, "utf8"));
const onDisk = () => disk().users.fahad;

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("the JSON database", () => {
  it("lives in the file DATABASE_FILE names, kept (not temporary)", () => {
    expect(db.databaseFile()).toBe(file);
    expect(db.databaseKind()).toBe("file");
  });

  it("writes every change to the file at once", async () => {
    expect(await db.getJson("missing", 7)).toBe(7);
    await db.setJson("settings", { symbol: "XAUUSD", list: [1, 2] });
    expect(onDisk().kv.settings.value).toEqual({ symbol: "XAUUSD", list: [1, 2] });
    expect(await db.getJson("settings", null)).toEqual({ symbol: "XAUUSD", list: [1, 2] });
    expect(fs.readdirSync(path.dirname(file)).filter((f) => f.endsWith(".tmp"))).toEqual([]); // renamed into place
  });

  it("hands out copies: changing what was read changes nothing stored", async () => {
    const s = await db.getJson<{ list: number[] }>("settings", { list: [] });
    s.list.push(3);
    const value = { a: 1 };
    await db.setJson("copy", value);
    value.a = 2;
    expect((await db.getJson<{ list: number[] }>("settings", { list: [] })).list).toEqual([1, 2]);
    expect(await db.getJson("copy", null)).toEqual({ a: 1 });
  });

  it("sees a change another process made to the file", async () => {
    const doc = disk();
    const store = doc.users.fahad;
    store.kv.settings.value = { symbol: "EURUSD" };
    store.kv.extra = { value: "theirs", updated: Date.now() };
    fs.writeFileSync(file, JSON.stringify(doc, null, 1)); // another size: read again
    expect(await db.getJson("settings", null)).toEqual({ symbol: "EURUSD" });
    expect(await db.getJson("extra", "")).toBe("theirs");
  });

  it("lists and deletes keys by prefix, oldest change first", async () => {
    await db.setJson("review-first:A:m1", 1);
    await new Promise((r) => setTimeout(r, 3));
    await db.setJson("review-first:A:m2", 2);
    await db.setJson("review-first:B:m1", 3);
    expect(await db.listJson<number>("review-first:A:")).toEqual([1, 2]);
    await db.deleteKeys("review-first:A:");
    expect(await db.listJson("review-first:A:")).toEqual([]);
    expect(await db.listJson("review-first:B:")).toEqual([3]);
    await db.deleteKey("review-first:B:m1");
    expect(await db.getJson("review-first:B:m1", null)).toBeNull();
  });

  it("lets one run hold a lock at a time, and frees it afterwards", async () => {
    let inner: unknown = "not run";
    const outer = await db.withLock("tick", 10_000, async () => {
      inner = await db.withLock("tick", 10_000, async () => "second");
      return "first";
    });
    expect(outer).toBe("first");
    expect(inner).toBeNull(); // busy
    expect(await db.withLock("tick", 10_000, async () => "again")).toBe("again"); // freed
    // A lock left by a run that died (still running past its time) is taken over once it expired.
    let release = () => {};
    const stuck = db.withLock("slow", 5, () => new Promise<string>((r) => { release = () => r("slow"); }));
    await new Promise((r) => setTimeout(r, 15));
    expect(await db.withLock("slow", 10_000, async () => "after expiry")).toBe("after expiry");
    release();
    expect(await stuck).toBe("slow");
  });

  it("keeps the newest 2,000 log lines, newest first", async () => {
    for (let i = 0; i < 2005; i++) await db.log("info", `line ${i}`, 1000 + i);
    const lines = await db.activity(3);
    expect(lines.map((l) => l.text)).toEqual(["line 2004", "line 2003", "line 2002"]);
    expect(onDisk().activity.length).toBe(2000);
    expect(onDisk().activity[0].text).toBe("line 5");
    expect(lines[0].id).toBeGreaterThan(lines[1].id);
  }, 60_000);

  it("keeps the equity curve, one point per time, and clears it", async () => {
    await db.addEquity(2000, 10_100);
    await db.addEquity(1000, 10_000);
    await db.addEquity(2000, 10_200); // the same time: replaced
    expect(await db.equityPoints(10)).toEqual([{ time: 2000, value: 10_200 }, { time: 1000, value: 10_000 }]);
    for (let t = 3000; t < 3000 + 2005; t++) await db.addEquity(t, t);
    expect(onDisk().equity.length).toBe(2000);
    await db.clearEquity();
    expect(await db.equityPoints(10)).toEqual([]);
  }, 60_000);

  it("stores reviews and the desk's conversation", async () => {
    await db.saveReview("setup-1", 5, { confirmed: true });
    expect(await db.loadReview("setup-1")).toEqual({ confirmed: true });
    expect(await db.loadReview("setup-2")).toBeNull();
    const a = await db.addDeskMessage({ time: 1, role: "user", text: "hi", market: "XAUUSD", model: "", state: "done" });
    const b = await db.addDeskMessage({ time: 2, role: "desk", text: "hello", market: "XAUUSD", model: "m", state: "done" });
    expect(b).toBeGreaterThan(a);
    expect((await db.deskMessages(10)).map((m) => m.text)).toEqual(["hello", "hi"]);
    await db.clearDesk();
    expect(await db.deskMessages(10)).toEqual([]);
  });

  it("keeps a damaged file aside and starts afresh", async () => {
    fs.writeFileSync(file, "{ not json");
    expect(await db.getJson("settings", "fresh")).toBe("fresh");
    expect(fs.readdirSync(path.dirname(file)).some((f) => f.startsWith("store.json.damaged-"))).toBe(true);
    await db.setJson("settings", { ok: true });
    expect(onDisk().kv.settings.value).toEqual({ ok: true });
  });

  it("keeps the data in Vercel Blob when a Blob store is connected, whichever way", () => {
    const withEnv = (vars: Record<string, string>, check: () => void) => {
      const before = { ...process.env };
      Object.assign(process.env, vars);
      try {
        check();
      } finally {
        for (const k of Object.keys(vars)) if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k];
      }
    };
    // A read-write token.
    withEnv({ BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_test" }, () => expect(db.databaseKind()).toBe("blob"));
    // The store's id; Vercel hands the OIDC token with each request.
    withEnv({ BLOB_STORE_ID: "store_abc123", VERCEL: "1" }, () => expect(db.databaseKind()).toBe("blob"));
    // A custom prefix chosen when connecting the store.
    withEnv({ TRADING_READ_WRITE_TOKEN: "vercel_blob_rw_abc_123" }, () => expect(db.databaseKind()).toBe("blob"));
    withEnv({ TRADING_STORE_ID: "store_abc123", VERCEL: "1" }, () => expect(db.databaseKind()).toBe("blob"));
    // Not a Blob store's: an unrelated token, or a store id with no way to sign in.
    withEnv({ OTHER_READ_WRITE_TOKEN: "something-else" }, () => expect(db.databaseKind()).toBe("file"));
    withEnv({ BLOB_STORE_ID: "store_abc123" }, () => expect(db.databaseKind()).toBe("file"));
    // On Vercel with no store: temporary, and the names it sees (never the values).
    withEnv({ VERCEL: "1", OTHER_READ_WRITE_TOKEN: "something-else" }, () => {
      expect(db.databaseKind()).toBe("temporary");
      expect(db.databaseStatus().variables).toContain("OTHER_READ_WRITE_TOKEN");
      expect(JSON.stringify(db.databaseStatus())).not.toContain("something-else");
    });
    expect(db.databaseKind()).toBe("file");
  });

  it("uses the server's temporary folder on Vercel when no file is named", () => {
    const before = { file: process.env.DATABASE_FILE, vercel: process.env.VERCEL };
    delete process.env.DATABASE_FILE;
    process.env.VERCEL = "1";
    try {
      expect(db.databaseFile()).toBe("/tmp/shadow-trading.json");
      expect(db.databaseKind()).toBe("temporary");
    } finally {
      process.env.DATABASE_FILE = before.file;
      if (before.vercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = before.vercel;
    }
  });
});
