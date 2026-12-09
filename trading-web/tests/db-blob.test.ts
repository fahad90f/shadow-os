// SPDX-License-Identifier: GPL-3.0-or-later
// The JSON database kept in Vercel Blob (lib/db.ts), against a stand-in for
// the Blob service: the document is read once per server instance, trades and
// settings are uploaded at once and the rest in batches, a new instance reads
// what was saved, a write that lost a race to another instance is merged and
// never overwrites it, and a failed read never lets an empty document
// overwrite the saved one.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ---- a stand-in for Vercel Blob: one store, ETags, conditional writes ----
const remote = new Map<string, { text: string; etag: string }>();
const calls = { get: 0, put: 0, head: 0 };
let refuseIfMatch = false; // a store whose conditional writes never match
const fail = { get: 0, put: 0 }; // fail the next N calls
let etags = 0;
const credentials: { token?: string; storeId?: string }[] = []; // what each call signed in with

vi.mock("@vercel/blob", () => {
  class BlobPreconditionFailedError extends Error {
    constructor() { super("Vercel Blob: Precondition failed: ETag mismatch."); }
  }
  class BlobNotFoundError extends Error {
    constructor() { super("Vercel Blob: The requested blob does not exist"); }
  }
  // Like the real service, a download's HTTP ETag header is not in the form
  // the API (head, put, ifMatch) uses.
  return {
    BlobPreconditionFailedError,
    BlobNotFoundError,
    head: async (path: string, options: { token?: string; storeId?: string }) => {
      calls.head++;
      credentials.push({ token: options.token, storeId: options.storeId });
      if (fail.get > 0) { fail.get--; throw new Error("Vercel Blob: service unavailable"); }
      const item = remote.get(path);
      if (!item) throw new BlobNotFoundError();
      return { etag: item.etag };
    },
    get: async (path: string, options: { access: string; useCache?: boolean; token?: string; storeId?: string }) => {
      calls.get++;
      credentials.push({ token: options.token, storeId: options.storeId });
      expect(options.access).toBe("private");
      expect(options.useCache).toBe(false); // always the latest, never a cached copy
      if (fail.get > 0) { fail.get--; throw new Error("Vercel Blob: service unavailable"); }
      const item = remote.get(path);
      if (!item) return null;
      return { statusCode: 200, stream: new Response(item.text).body, headers: new Headers(), blob: { etag: `W/"${item.etag}"` } };
    },
    put: async (path: string, body: string, options: { access: string; ifMatch?: string; allowOverwrite?: boolean; addRandomSuffix?: boolean; token?: string; storeId?: string }) => {
      calls.put++;
      credentials.push({ token: options.token, storeId: options.storeId });
      expect(options.access).toBe("private");
      expect(options.addRandomSuffix).toBe(false);
      if (fail.put > 0) { fail.put--; throw new Error("Vercel Blob: service unavailable"); }
      const item = remote.get(path);
      if (options.ifMatch && (refuseIfMatch || item?.etag !== options.ifMatch)) throw new BlobPreconditionFailedError();
      if (!options.ifMatch && !options.allowOverwrite && item) throw new Error("Vercel Blob: This blob already exists");
      const etag = `e${++etags}`;
      remote.set(path, { text: body, etag });
      return { etag };
    },
  };
});

process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_test";
delete process.env.DATABASE_FILE;
process.env.DATABASE_SAVE_MINUTES = "30";

const db = await import("@/lib/db");
// The document holds every account (version 2); the tests' data is the default account's.
const savedDoc = () => JSON.parse(remote.get(db.BLOB_PATH)!.text);
const saved = () => savedDoc().users.fahad;
// Another server instance writes the document.
const theirs = (edit: (doc: { kv: Record<string, { value: unknown; updated: number }> }) => void) => {
  const doc = savedDoc();
  edit(doc.users.fahad);
  remote.set(db.BLOB_PATH, { text: JSON.stringify(doc), etag: `e${++etags}` });
};

beforeEach(() => {
  remote.clear();
  calls.get = calls.put = calls.head = 0;
  refuseIfMatch = false;
  fail.get = fail.put = 0;
  credentials.length = 0;
  db.resetForTests();
});
afterEach(() => vi.useRealTimers());

describe("the JSON database in Vercel Blob", () => {
  it("is permanent: what one instance saved, the next one reads", async () => {
    expect(db.databaseKind()).toBe("blob");
    expect(await db.getJson("settings", "none")).toBe("none"); // no document yet
    await db.setJson("settings", { symbol: "XAUUSD" });
    await db.log("info", "hello");
    await db.saveNow();
    expect(calls.put).toBe(1);
    expect(saved().kv.settings.value).toEqual({ symbol: "XAUUSD" });
    // A new server instance (after a restart or a deployment).
    db.resetForTests();
    expect(await db.getJson("settings", null)).toEqual({ symbol: "XAUUSD" });
    expect((await db.activity(5)).map((a) => a.text)).toEqual(["hello"]);
  });

  it("signs in with the store's token, or with its id (OIDC) when that is how it is connected", async () => {
    await db.setJson("a", 1);
    await db.saveNow();
    expect(credentials.length).toBeGreaterThan(0);
    expect(credentials.every((c) => c.token === "vercel_blob_rw_test" && c.storeId === undefined)).toBe(true);
    const token = process.env.BLOB_READ_WRITE_TOKEN;
    delete process.env.BLOB_READ_WRITE_TOKEN;
    process.env.STORAGE_STORE_ID = "store_abc123"; // a custom prefix
    process.env.VERCEL = "1";
    try {
      db.resetForTests();
      credentials.length = 0;
      expect(db.databaseKind()).toBe("blob");
      expect(await db.getJson("a", 0)).toBe(1);
      expect(credentials.length).toBe(2); // head + get
      expect(credentials.every((c) => c.token === undefined && c.storeId === "store_abc123")).toBe(true);
    } finally {
      process.env.BLOB_READ_WRITE_TOKEN = token;
      delete process.env.STORAGE_STORE_ID;
      delete process.env.VERCEL;
    }
  });

  it("a server that read the document saves it without a false conflict (the ETag from head, not the download)", async () => {
    await db.setJson("account", { balance: 100 });
    await db.saveNow();
    db.resetForTests(); // a new server instance reads it
    expect(await db.getJson("account", null)).toEqual({ balance: 100 });
    const puts = calls.put;
    await db.setJson("account", { balance: 95 });
    await db.saveNow();
    expect(calls.put).toBe(puts + 1); // accepted at once
    expect(db.databaseStatus()).toMatchObject({ unsaved: 0, error: "" });
    expect(saved().kv.account.value).toEqual({ balance: 95 });
  });

  it("never stays unsaved: when every conditional write is refused, the merged copy is written", async () => {
    await db.setJson("account", { balance: 100 });
    await db.saveNow();
    refuseIfMatch = true;
    await db.setJson("account", { balance: 80 });
    await db.saveNow();
    expect(db.databaseStatus()).toMatchObject({ unsaved: 0, error: "" });
    expect(saved().kv.account.value).toEqual({ balance: 80 });
  });

  it("reads the document once per instance, not at every request", async () => {
    for (let i = 0; i < 20; i++) await db.getJson("x", 0);
    await db.activity();
    expect(calls.head + calls.get).toBe(1); // no document yet: head says so, nothing to download
  });

  it("uploads the log and the scan state in batches, a trade at once", async () => {
    await db.saveNow(); // nothing changed: nothing to upload
    expect(calls.put).toBe(0);
    for (let i = 0; i < 50; i++) await db.log("info", `line ${i}`);
    await db.setJson("bot:EURUSD", { lastTick: 1 });
    await db.flush(); // the last save (the load) is recent: wait
    expect(calls.put).toBe(0);
    expect(db.databaseStatus().unsaved).toBe(51);
    db.markUrgent(); // a trade opened or closed
    await db.flush();
    expect(calls.put).toBe(1); // everything in one upload
    expect(saved().activity.length).toBe(50);
    expect(db.databaseStatus()).toMatchObject({ kind: "blob", unsaved: 0, error: "" });
    // Later changes wait for the interval, then go in one upload.
    vi.useFakeTimers({ toFake: ["Date"] });
    await db.log("info", "later");
    await db.flush();
    expect(calls.put).toBe(1);
    vi.setSystemTime(Date.now() + 31 * 60_000);
    await db.flush();
    expect(calls.put).toBe(2);
    expect(saved().activity.at(-1).text).toBe("later");
  });

  it("never overwrites what another instance saved: its changes are kept and ours applied on top", async () => {
    await db.setJson("account", { balance: 100 });
    await db.saveNow();
    theirs((doc) => { doc.kv.settings = { value: { symbol: "GBPUSD" }, updated: 1 }; });
    await db.setJson("account", { balance: 90 });
    await db.log("trade", "ours");
    await db.saveNow();
    expect(calls.put).toBe(3); // the refused one, then the merged one
    const doc = saved();
    expect(doc.kv.settings.value).toEqual({ symbol: "GBPUSD" }); // theirs, kept
    expect(doc.kv.account.value).toEqual({ balance: 90 }); // ours
    expect(doc.activity.map((a: { text: string }) => a.text)).toEqual(["ours"]);
    expect(await db.getJson("settings", null)).toEqual({ symbol: "GBPUSD" }); // this instance sees theirs now
  });

  it("two instances starting together: the second does not replace the first's new document", async () => {
    await db.getJson("x", 0); // loaded: there is no document yet
    remote.set(db.BLOB_PATH, { text: JSON.stringify({ kv: { first: { value: 1, updated: 1 } } }), etag: "other" });
    await db.setJson("second", 2);
    await db.saveNow();
    expect(saved().kv.first.value).toBe(1);
    expect(saved().kv.second.value).toBe(2);
  });

  it("a failed read never lets an empty document overwrite the saved one", async () => {
    await db.setJson("account", { balance: 100 });
    await db.saveNow();
    db.resetForTests();
    fail.get = 1;
    vi.useFakeTimers({ toFake: ["Date"] });
    expect(await db.getJson("account", "unknown")).toBe("unknown");
    expect(db.databaseStatus().error).toMatch(/could not be read from Vercel Blob/);
    await db.setJson("settings", { symbol: "EURUSD" }); // kept in memory
    await db.saveNow();
    expect(calls.put).toBe(1); // nothing uploaded while the document is unknown
    expect(saved().kv.account.value).toEqual({ balance: 100 });
    // Read again a little later: the saved document, with the change made meanwhile on top.
    vi.setSystemTime(Date.now() + 31_000);
    expect(await db.getJson("account", null)).toEqual({ balance: 100 });
    expect(await db.getJson("settings", null)).toEqual({ symbol: "EURUSD" });
    expect(db.databaseStatus().error).toBe("");
    await db.saveNow();
    expect(saved().kv.account.value).toEqual({ balance: 100 });
    expect(saved().kv.settings.value).toEqual({ symbol: "EURUSD" });
  });

  it("a failed upload is reported, kept in memory and tried again", async () => {
    await db.setJson("account", { balance: 100 });
    fail.put = 1;
    await db.saveNow();
    expect(db.databaseStatus().error).toMatch(/could not be saved to Vercel Blob/);
    expect(db.databaseStatus().unsaved).toBe(1);
    expect(await db.getJson("account", null)).toEqual({ balance: 100 });
    await db.saveNow();
    expect(db.databaseStatus()).toMatchObject({ unsaved: 0, error: "" });
    expect(saved().kv.account.value).toEqual({ balance: 100 });
  });

  it("uploads one at a time when saves overlap", async () => {
    await db.setJson("a", 1);
    const first = db.saveNow();
    await db.setJson("b", 2);
    const second = db.saveNow();
    await Promise.all([first, second]);
    expect(saved().kv.a.value).toBe(1);
    expect(saved().kv.b.value).toBe(2);
    expect(db.databaseStatus().unsaved).toBe(0);
  });
});
