// SPDX-License-Identifier: GPL-3.0-or-later
// The site's database: SQLite, through the libSQL client.
//
//  - DATABASE_URL unset, on your computer: the file data/shadow-trading.db.
//  - DATABASE_URL=file:/some/path.db: that SQLite file.
//  - DATABASE_URL=libsql://<name>.turso.io (+ DATABASE_AUTH_TOKEN): a hosted
//    SQLite database (Turso). Use this on Vercel to keep the data: a
//    serverless function's disk is temporary.
//  - On Vercel without DATABASE_URL: /tmp/shadow-trading.db, which lasts only
//    as long as the server instance (fine for a quick test, not more).
import { createClient, type Client, type InStatement, type Row } from "@libsql/client";
import fs from "node:fs";
import path from "node:path";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS kv (
     key TEXT PRIMARY KEY,
     value TEXT NOT NULL,
     updated INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS activity (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     time INTEGER NOT NULL,
     kind TEXT NOT NULL,
     text TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS activity_time ON activity(time)`,
  `CREATE TABLE IF NOT EXISTS equity (
     time INTEGER PRIMARY KEY,
     value REAL NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS reviews (
     setup_id TEXT PRIMARY KEY,
     time INTEGER NOT NULL,
     result TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS desk_messages (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     time INTEGER NOT NULL,
     role TEXT NOT NULL,
     text TEXT NOT NULL,
     market TEXT NOT NULL DEFAULT '',
     model TEXT NOT NULL DEFAULT '',
     state TEXT NOT NULL DEFAULT 'done',
     reply_to INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS locks (
     name TEXT PRIMARY KEY,
     until INTEGER NOT NULL)`,
];

let client: Client | null = null;
let ready: Promise<void> | null = null;

export function databaseUrl(): string {
  const url = (process.env.DATABASE_URL ?? "").trim();
  if (url) return url;
  if (process.env.VERCEL) return "file:/tmp/shadow-trading.db";
  return `file:${path.join(process.cwd(), "data", "shadow-trading.db")}`;
}

// Whether the data outlives the server instance.
export function databaseKind(): "file" | "hosted" | "temporary" {
  const url = databaseUrl();
  if (!url.startsWith("file:")) return "hosted";
  return url.startsWith("file:/tmp/") ? "temporary" : "file";
}

export async function db(): Promise<Client> {
  if (!client) {
    const url = databaseUrl();
    if (url.startsWith("file:")) fs.mkdirSync(path.dirname(url.slice(5)), { recursive: true });
    client = createClient({ url, authToken: process.env.DATABASE_AUTH_TOKEN?.trim() || undefined });
    ready = (async () => {
      for (const sql of SCHEMA) await client!.execute(sql);
    })();
  }
  await ready;
  return client;
}

export async function run(statement: InStatement) {
  return (await db()).execute(statement);
}

export async function rows<T = Row>(statement: InStatement): Promise<T[]> {
  return (await run(statement)).rows as unknown as T[];
}

// ---- small key/value store: settings, the paper account, the bot's state ----

export async function getJson<T>(key: string, fallback: T): Promise<T> {
  const r = await rows<{ value: string }>({ sql: "SELECT value FROM kv WHERE key = ?", args: [key] });
  if (!r.length) return fallback;
  try {
    return JSON.parse(r[0].value) as T;
  } catch {
    return fallback;
  }
}

export async function setJson(key: string, value: unknown): Promise<void> {
  await run({
    sql: "INSERT INTO kv(key, value, updated) VALUES(?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated = excluded.updated",
    args: [key, JSON.stringify(value), Date.now()],
  });
}

export async function deleteKeys(prefix: string): Promise<void> {
  await run({ sql: "DELETE FROM kv WHERE key LIKE ?", args: [`${prefix}%`] });
}

// ---- one bot run at a time: serverless requests can overlap ----------------

export async function withLock<T>(name: string, ms: number, work: () => Promise<T>): Promise<T | null> {
  const now = Date.now();
  const got = await run({
    sql: `INSERT INTO locks(name, until) VALUES(?, ?)
          ON CONFLICT(name) DO UPDATE SET until = excluded.until WHERE locks.until < ?`,
    args: [name, now + ms, now],
  });
  if (got.rowsAffected === 0) return null; // someone else is running it
  try {
    return await work();
  } finally {
    await run({ sql: "DELETE FROM locks WHERE name = ?", args: [name] });
  }
}

// ---- the activity log ---------------------------------------------------------

export async function log(kind: string, text: string, time = Date.now()): Promise<void> {
  await run({ sql: "INSERT INTO activity(time, kind, text) VALUES(?, ?, ?)", args: [time, kind, text] });
  // Kept to the newest 2,000 lines.
  await run("DELETE FROM activity WHERE id <= (SELECT id FROM activity ORDER BY id DESC LIMIT 1 OFFSET 2000)");
}

export async function activity(limit = 200): Promise<{ id: number; time: number; kind: string; text: string }[]> {
  const r = await rows<{ id: number; time: number; kind: string; text: string }>({
    sql: "SELECT id, time, kind, text FROM activity ORDER BY id DESC LIMIT ?",
    args: [limit],
  });
  return r.map((x) => ({ id: Number(x.id), time: Number(x.time), kind: String(x.kind), text: String(x.text) }));
}
