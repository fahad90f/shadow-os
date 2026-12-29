// SPDX-License-Identifier: GPL-3.0-or-later
// The same tables as lib/supabase.ts, in a PostgreSQL database of the server's
// own (deploy/vps/schema.sql): DATABASE_URL in the environment, for example
//   postgresql://apexbot@localhost/apexforex?host=/var/run/postgresql
// On the VPS the database listens on its Unix socket only (no network port)
// and knows the bot by its system user (peer authentication), so there is no
// password to keep. lib/tables.ts picks this module when DATABASE_URL is set.
import { Pool, types, type PoolClient } from "pg";
import type { ActivityRow, DeskRow, EquityRow } from "./db";
import type { UserRow } from "./supabase";

export function postgresSettings(): { url: string } | null {
  const url = (process.env.DATABASE_URL ?? "").trim();
  return /^postgres(ql)?:\/\//i.test(url) ? { url } : null;
}

// bigint (times in ms) as numbers, as the Supabase API gives them: every value
// here is far below 2^53.
const pgTypes = {
  getTypeParser: ((oid: number, format?: "text" | "binary") =>
    oid === 20 ? (v: string) => Number(v) : types.getTypeParser(oid, format as "text")) as typeof types.getTypeParser,
};

let pool: Pool | null = null;
let poolFor = "";

function db(): Pool {
  const s = postgresSettings();
  if (!s) throw new Error("PostgreSQL is not configured (DATABASE_URL).");
  if (!pool || poolFor !== s.url) {
    void pool?.end().catch(() => undefined);
    pool = new Pool({
      connectionString: s.url,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      statement_timeout: 30_000,
      application_name: "apexforex-bot",
      types: pgTypes,
    });
    pool.on("error", () => undefined); // an idle connection that dropped: the next query opens a new one
    poolFor = s.url;
  }
  return pool;
}

async function q<T = Record<string, unknown>>(what: string, sql: string, params: unknown[] = []): Promise<T[]> {
  try {
    return (await db().query(sql, params)).rows as T[];
  } catch (e) {
    throw new Error(`PostgreSQL (${what}): ${(e as Error).message}`);
  }
}

// JSON values go in as text, so a string or an array is stored as JSON too
// (node-postgres would send an array as a Postgres array).
const json = (v: unknown): string | null => (v === undefined || v === null ? null : JSON.stringify(v));

// A LIKE pattern for keys starting with 'prefix' (its own %, _ and \ taken literally).
const startsWith = (prefix: string) => `${prefix.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// ---- the key/value store ----------------------------------------------------------

export async function kvGet(username: string, key: string): Promise<{ value: unknown } | null> {
  const rows = await q<{ value: unknown }>("kv", "select value from kv where username = $1 and key = $2", [username, key]);
  return rows.length ? { value: rows[0].value } : null;
}

export async function kvSet(username: string, key: string, value: unknown, updated: number): Promise<void> {
  await q("kv", `insert into kv (username, key, value, updated) values ($1, $2, $3::jsonb, $4)
    on conflict (username, key) do update set value = excluded.value, updated = excluded.updated`, [username, key, json(value), updated]);
}

export async function kvList(username: string, prefix: string): Promise<{ key: string; value: unknown; updated: number }[]> {
  return q("kv", `select key, value, updated from kv where username = $1 and key like $2 escape '\\'
    order by updated asc limit 5000`, [username, startsWith(prefix)]);
}

export async function kvDelete(username: string, key: string): Promise<void> {
  await q("kv", "delete from kv where username = $1 and key = $2", [username, key]);
}

export async function kvDeletePrefix(username: string, prefix: string): Promise<void> {
  await q("kv", "delete from kv where username = $1 and key like $2 escape '\\'", [username, startsWith(prefix)]);
}

// ---- the log, the equity curve, the reviews, the desk ------------------------------

const KEEP = 2000;
const added = new Map<string, number>();

// Every 100 rows an account adds to a table, the oldest past KEEP are removed.
async function trimSometimes(table: "activity" | "equity" | "desk", username: string): Promise<void> {
  const k = `${table}|${username}`;
  const n = (added.get(k) ?? 0) + 1;
  added.set(k, n);
  if (n % 100 !== 1) return;
  await q("trim", "select trim_rows($1, $2, $3)", [table, username, KEEP]);
}

export async function logInsert(username: string, time: number, kind: string, text: string): Promise<void> {
  await q("activity", "insert into activity (username, time, kind, text) values ($1, $2, $3, $4)", [username, time, kind, text]);
  await trimSometimes("activity", username);
}

export async function activityList(username: string, limit: number): Promise<ActivityRow[]> {
  return q<ActivityRow>("activity", "select id, time, kind, text from activity where username = $1 order by id desc limit $2", [username, limit]);
}

export async function equityUpsert(username: string, time: number, value: number): Promise<void> {
  await q("equity", `insert into equity (username, time, value) values ($1, $2, $3)
    on conflict (username, time) do update set value = excluded.value`, [username, time, value]);
  await trimSometimes("equity", username);
}

export async function equityList(username: string, limit: number): Promise<EquityRow[]> {
  return q<EquityRow>("equity", "select time, value from equity where username = $1 order by time desc limit $2", [username, limit]);
}

export async function equityClear(username: string): Promise<void> {
  await q("equity", "delete from equity where username = $1", [username]);
}

export async function reviewSet(username: string, setupId: string, time: number, result: unknown): Promise<void> {
  await q("reviews", `insert into reviews (username, setup_id, time, result) values ($1, $2, $3, $4::jsonb)
    on conflict (username, setup_id) do update set time = excluded.time, result = excluded.result`, [username, setupId, time, json(result)]);
}

export async function reviewGet(username: string, setupId: string): Promise<{ result: unknown } | null> {
  const rows = await q<{ result: unknown }>("reviews", "select result from reviews where username = $1 and setup_id = $2", [username, setupId]);
  return rows.length ? { result: rows[0].result } : null;
}

export async function deskInsert(username: string, m: Omit<DeskRow, "id">): Promise<number> {
  const rows = await q<{ id: number }>("desk", `insert into desk (username, time, role, text, market, model, state)
    values ($1, $2, $3, $4, $5, $6, $7) returning id`,
  [username, m.time, m.role, m.text, m.market ?? "", m.model ?? "", m.state ?? ""]);
  await trimSometimes("desk", username);
  return Number(rows[0].id);
}

export async function deskList(username: string, limit: number): Promise<DeskRow[]> {
  return q<DeskRow>("desk", "select id, time, role, text, market, model, state from desk where username = $1 order by id desc limit $2", [username, limit]);
}

export async function deskClear(username: string): Promise<void> {
  await q("desk", "delete from desk where username = $1", [username]);
}

// ---- accounts ---------------------------------------------------------------------------

export async function usersList(): Promise<UserRow[]> {
  return q<UserRow>("app_users", "select username, password_hash, created_at, last_login from app_users order by username");
}

export async function userGet(username: string): Promise<UserRow | null> {
  const rows = await q<UserRow>("app_users", "select username, password_hash, created_at, last_login from app_users where username = $1", [username]);
  return rows[0] ?? null;
}

// False when the username is taken.
export async function userInsert(u: UserRow): Promise<boolean> {
  const rows = await q("app_users", `insert into app_users (username, password_hash, created_at, last_login) values ($1, $2, $3, $4)
    on conflict (username) do nothing returning username`, [u.username, u.password_hash, u.created_at, u.last_login]);
  return rows.length > 0;
}

export async function userUpdate(username: string, fields: Partial<Pick<UserRow, "password_hash" | "last_login">>): Promise<void> {
  const sets: string[] = [];
  const params: unknown[] = [username];
  if (fields.password_hash !== undefined) { params.push(fields.password_hash); sets.push(`password_hash = $${params.length}`); }
  if (fields.last_login !== undefined) { params.push(fields.last_login); sets.push(`last_login = $${params.length}`); }
  if (!sets.length) return;
  await q("app_users", `update app_users set ${sets.join(", ")} where username = $1`, params);
}

// The account and every row of its data, all or nothing.
export async function userDelete(username: string): Promise<void> {
  await inTransaction("app_users", async (c) => {
    for (const table of ["kv", "activity", "equity", "reviews", "desk", "app_users"])
      await c.query(`delete from ${table} where username = $1`, [username]);
  });
}

// ---- locks and markers -----------------------------------------------------------------

export async function lockTake(name: string, until: number, now: number): Promise<boolean> {
  const rows = await q<{ take_lock: boolean }>("take_lock", "select take_lock($1, $2, $3) as take_lock", [name, until, now]);
  return Boolean(rows[0]?.take_lock);
}

export async function lockRelease(name: string, until: number): Promise<void> {
  await q("locks", "update locks set until = 0 where name = $1 and until = $2", [name, until]);
}

// The database itself, for the admin dashboard: its size, who is connected, its version and since when it runs.
export async function databaseFigures(): Promise<{ bytes: number; connections: number; version: string; since: number }> {
  const [r] = await q<{ bytes: number; connections: number; version: string; since: number }>("figures",
    `select pg_database_size(current_database()) as bytes, current_setting('server_version') as version,
       (select count(*) from pg_stat_activity where datname = current_database()) as connections,
       floor(extract(epoch from pg_postmaster_start_time()) * 1000)::bigint as since`);
  return r;
}

export async function metaGet(key: string): Promise<unknown> {
  const rows = await q<{ value: unknown }>("app_meta", "select value from app_meta where key = $1", [key]);
  return rows.length ? rows[0].value : null;
}

// False when the marker exists already.
export async function metaClaim(key: string, value: unknown, now: number): Promise<boolean> {
  const rows = await q("app_meta", `insert into app_meta (key, value, updated) values ($1, $2::jsonb, $3)
    on conflict (key) do nothing returning key`, [key, json(value), now]);
  return rows.length > 0;
}

export async function metaSet(key: string, value: unknown, now: number): Promise<void> {
  await q("app_meta", `insert into app_meta (key, value, updated) values ($1, $2::jsonb, $3)
    on conflict (key) do update set value = excluded.value, updated = excluded.updated`, [key, json(value), now]);
}

// ---- the import (lib/db.ts): many rows at once --------------------------------------

const COLUMNS: Record<"kv" | "equity" | "reviews" | "activity" | "desk", string[]> = {
  kv: ["username", "key", "value", "updated"],
  equity: ["username", "time", "value"],
  reviews: ["username", "setup_id", "time", "result"],
  activity: ["username", "time", "kind", "text"],
  desk: ["username", "time", "role", "text", "market", "model", "state"],
};
const JSON_COLUMNS = new Set(["kv.value", "reviews.result"]);

function insertSql(table: keyof typeof COLUMNS, rows: Record<string, unknown>[]): { sql: string; params: unknown[] } {
  const cols = COLUMNS[table];
  const params: unknown[] = [];
  const tuples = rows.map((r) => `(${cols.map((c) => {
    const isJson = JSON_COLUMNS.has(`${table}.${c}`);
    params.push(isJson ? json(r[c]) : (r[c] ?? (table === "desk" && ["market", "model", "state"].includes(c) ? "" : null)));
    return `$${params.length}${isJson ? "::jsonb" : ""}`;
  }).join(", ")})`);
  return { sql: `insert into ${table} (${cols.join(", ")}) values ${tuples.join(", ")}`, params };
}

export async function bulkUpsert(table: "kv" | "equity" | "reviews", rows: Record<string, unknown>[], onConflict: string): Promise<void> {
  const keys = onConflict.split(",").map((s) => s.trim());
  const rest = COLUMNS[table].filter((c) => !keys.includes(c));
  for (const chunk of chunks(rows)) {
    const { sql, params } = insertSql(table, chunk);
    await q(table, `${sql} on conflict (${keys.join(", ")}) do update set ${rest.map((c) => `${c} = excluded.${c}`).join(", ")}`, params);
  }
}

export async function bulkInsert(table: "activity" | "desk", rows: Record<string, unknown>[]): Promise<void> {
  for (const chunk of chunks(rows)) {
    const { sql, params } = insertSql(table, chunk);
    await q(table, sql, params);
  }
}

export async function deleteRows(table: "activity" | "desk", username: string): Promise<void> {
  await q(table, `delete from ${table === "desk" ? "desk" : "activity"} where username = $1`, [username]);
}

async function inTransaction(what: string, work: (c: PoolClient) => Promise<void>): Promise<void> {
  const c = await db().connect();
  try {
    await c.query("begin");
    await work(c);
    await c.query("commit");
  } catch (e) {
    await c.query("rollback").catch(() => undefined);
    throw new Error(`PostgreSQL (${what}): ${(e as Error).message}`);
  } finally {
    c.release();
  }
}

// Rows in groups of at most 500 (and far below Postgres' 65535 parameters).
function chunks(rows: Record<string, unknown>[]): Record<string, unknown>[][] {
  const out: Record<string, unknown>[][] = [];
  for (let i = 0; i < rows.length; i += 500) out.push(rows.slice(i, i + 500));
  return out;
}

// For the tests: close the pool.
export async function closePool(): Promise<void> {
  const p = pool;
  pool = null;
  poolFor = "";
  await p?.end();
}
