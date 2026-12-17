// SPDX-License-Identifier: GPL-3.0-or-later
// The Supabase tables (supabase/schemas/bot.sql), one account at a time. Only the
// server reaches them, with the project's secret key (SUPABASE_SECRET_KEY or
// SUPABASE_SERVICE_ROLE_KEY) and its address (SUPABASE_URL) from the
// environment; the key never goes to a browser. Row level security is on with
// no policies, so the public (anon) key reads nothing. lib/db.ts decides
// whose rows (the signed-in account's) and when.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { ActivityRow, DeskRow, EquityRow } from "./db";

export interface UserRow { username: string; password_hash: string; created_at: number; last_login: number }

export function supabaseSettings(): { url: string; key: string } | null {
  const env = process.env;
  const url = (env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || "").trim();
  const key = (env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  return url && key ? { url, key } : null;
}

let client: SupabaseClient | null = null;
let clientFor = "";

function sb(): SupabaseClient {
  const s = supabaseSettings();
  if (!s) throw new Error("Supabase is not configured (SUPABASE_URL and SUPABASE_SECRET_KEY).");
  if (!client || clientFor !== `${s.url}|${s.key}`) {
    client = createClient(s.url, s.key, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      // The global fetch, looked up at each call (so that the timer can count a run's outside calls: app/api/tick).
      global: { fetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args) },
    });
    clientFor = `${s.url}|${s.key}`;
  }
  return client;
}

// An answer's error as an exception (the message says which table).
function must<T>(what: string, r: { data: T; error: { message: string } | null }): T {
  if (r.error) throw new Error(`Supabase (${what}): ${r.error.message}`);
  return r.data;
}

// A LIKE pattern for keys starting with 'prefix' (its own % and _ taken literally).
const startsWith = (prefix: string) => `${prefix.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// ---- the key/value store ----------------------------------------------------------

export async function kvGet(username: string, key: string): Promise<{ value: unknown } | null> {
  const data = must("kv", await sb().from("kv").select("value").eq("username", username).eq("key", key).maybeSingle());
  return data ? { value: (data as { value: unknown }).value } : null;
}

export async function kvSet(username: string, key: string, value: unknown, updated: number): Promise<void> {
  must("kv", await sb().from("kv").upsert({ username, key, value: value ?? null, updated }, { onConflict: "username,key" }));
}

export async function kvList(username: string, prefix: string): Promise<{ key: string; value: unknown; updated: number }[]> {
  const data = must("kv", await sb().from("kv").select("key,value,updated").eq("username", username).like("key", startsWith(prefix))
    .order("updated", { ascending: true }).limit(5000));
  return (data ?? []) as { key: string; value: unknown; updated: number }[];
}

export async function kvDelete(username: string, key: string): Promise<void> {
  must("kv", await sb().from("kv").delete().eq("username", username).eq("key", key));
}

export async function kvDeletePrefix(username: string, prefix: string): Promise<void> {
  must("kv", await sb().from("kv").delete().eq("username", username).like("key", startsWith(prefix)));
}

// ---- the log, the equity curve, the reviews, the desk ------------------------------

// The newest rows kept of each account's log, curve and desk.
const KEEP = 2000;
const added = new Map<string, number>();

// Every 100 rows an account adds to a table, the oldest past KEEP are removed.
async function trimSometimes(table: "activity" | "equity" | "desk", username: string): Promise<void> {
  const k = `${table}|${username}`;
  const n = (added.get(k) ?? 0) + 1;
  added.set(k, n);
  if (n % 100 !== 1) return;
  must("trim", await sb().rpc("trim_rows", { p_table: table, p_username: username, p_keep: KEEP }));
}

export async function logInsert(username: string, time: number, kind: string, text: string): Promise<void> {
  must("activity", await sb().from("activity").insert({ username, time, kind, text }));
  await trimSometimes("activity", username);
}

export async function activityList(username: string, limit: number): Promise<ActivityRow[]> {
  const data = must("activity", await sb().from("activity").select("id,time,kind,text").eq("username", username)
    .order("id", { ascending: false }).limit(limit));
  return ((data ?? []) as ActivityRow[]).map((r) => ({ id: Number(r.id), time: Number(r.time), kind: r.kind, text: r.text }));
}

export async function equityUpsert(username: string, time: number, value: number): Promise<void> {
  must("equity", await sb().from("equity").upsert({ username, time, value }, { onConflict: "username,time" }));
  await trimSometimes("equity", username);
}

export async function equityList(username: string, limit: number): Promise<EquityRow[]> {
  const data = must("equity", await sb().from("equity").select("time,value").eq("username", username)
    .order("time", { ascending: false }).limit(limit));
  return ((data ?? []) as EquityRow[]).map((r) => ({ time: Number(r.time), value: Number(r.value) }));
}

export async function equityClear(username: string): Promise<void> {
  must("equity", await sb().from("equity").delete().eq("username", username));
}

export async function reviewSet(username: string, setupId: string, time: number, result: unknown): Promise<void> {
  must("reviews", await sb().from("reviews").upsert({ username, setup_id: setupId, time, result: result ?? null }, { onConflict: "username,setup_id" }));
}

export async function reviewGet(username: string, setupId: string): Promise<{ result: unknown } | null> {
  const data = must("reviews", await sb().from("reviews").select("result").eq("username", username).eq("setup_id", setupId).maybeSingle());
  return data ? { result: (data as { result: unknown }).result } : null;
}

export async function deskInsert(username: string, m: Omit<DeskRow, "id">): Promise<number> {
  const data = must("desk", await sb().from("desk").insert({ username, ...m }).select("id").single());
  await trimSometimes("desk", username);
  return Number((data as { id: number }).id);
}

export async function deskList(username: string, limit: number): Promise<DeskRow[]> {
  const data = must("desk", await sb().from("desk").select("id,time,role,text,market,model,state").eq("username", username)
    .order("id", { ascending: false }).limit(limit));
  return ((data ?? []) as DeskRow[]).map((r) => ({ ...r, id: Number(r.id), time: Number(r.time) }));
}

export async function deskClear(username: string): Promise<void> {
  must("desk", await sb().from("desk").delete().eq("username", username));
}

// ---- accounts ---------------------------------------------------------------------------

export async function usersList(): Promise<UserRow[]> {
  const data = must("app_users", await sb().from("app_users").select("username,password_hash,created_at,last_login").order("username"));
  return ((data ?? []) as UserRow[]).map((u) => ({ ...u, created_at: Number(u.created_at), last_login: Number(u.last_login) }));
}

export async function userGet(username: string): Promise<UserRow | null> {
  const data = must("app_users", await sb().from("app_users").select("username,password_hash,created_at,last_login").eq("username", username).maybeSingle());
  if (!data) return null;
  const u = data as UserRow;
  return { ...u, created_at: Number(u.created_at), last_login: Number(u.last_login) };
}

// False when the username is taken.
export async function userInsert(u: UserRow): Promise<boolean> {
  const r = await sb().from("app_users").insert(u);
  if (r.error && /duplicate key|23505/.test(`${r.error.message} ${(r.error as { code?: string }).code ?? ""}`)) return false;
  must("app_users", r);
  return true;
}

export async function userUpdate(username: string, fields: Partial<Pick<UserRow, "password_hash" | "last_login">>): Promise<void> {
  must("app_users", await sb().from("app_users").update(fields).eq("username", username));
}

// The account and every row of its data.
export async function userDelete(username: string): Promise<void> {
  for (const table of ["kv", "activity", "equity", "reviews", "desk"])
    must(table, await sb().from(table).delete().eq("username", username));
  must("app_users", await sb().from("app_users").delete().eq("username", username));
}

// ---- locks and markers -----------------------------------------------------------------

export async function lockTake(name: string, until: number, now: number): Promise<boolean> {
  return Boolean(must("take_lock", await sb().rpc("take_lock", { p_name: name, p_until: until, p_now: now })));
}

export async function lockRelease(name: string, until: number): Promise<void> {
  must("locks", await sb().from("locks").update({ until: 0 }).eq("name", name).eq("until", until));
}

export async function metaGet(key: string): Promise<unknown> {
  const data = must("app_meta", await sb().from("app_meta").select("value").eq("key", key).maybeSingle());
  return data ? (data as { value: unknown }).value : null;
}

// False when the marker exists already.
export async function metaClaim(key: string, value: unknown, now: number): Promise<boolean> {
  const r = await sb().from("app_meta").insert({ key, value, updated: now });
  if (r.error && /duplicate key|23505/.test(`${r.error.message} ${(r.error as { code?: string }).code ?? ""}`)) return false;
  must("app_meta", r);
  return true;
}

export async function metaSet(key: string, value: unknown, now: number): Promise<void> {
  must("app_meta", await sb().from("app_meta").upsert({ key, value, updated: now }, { onConflict: "key" }));
}

// ---- the import (lib/db.ts): many rows at once --------------------------------------

export async function bulkUpsert(table: "kv" | "equity" | "reviews", rows: Record<string, unknown>[], onConflict: string): Promise<void> {
  for (const chunk of chunks(rows)) must(table, await sb().from(table).upsert(chunk, { onConflict }));
}

export async function bulkInsert(table: "activity" | "desk", rows: Record<string, unknown>[]): Promise<void> {
  for (const chunk of chunks(rows)) must(table, await sb().from(table).insert(chunk));
}

export async function deleteRows(table: "activity" | "desk", username: string): Promise<void> {
  must(table, await sb().from(table).delete().eq("username", username));
}

// Rows in groups of at most 500 and about 2 MB.
function chunks(rows: Record<string, unknown>[]): Record<string, unknown>[][] {
  const out: Record<string, unknown>[][] = [];
  let group: Record<string, unknown>[] = [];
  let size = 0;
  for (const r of rows) {
    const n = JSON.stringify(r).length;
    if (group.length && (group.length >= 500 || size + n > 2_000_000)) {
      out.push(group);
      group = [];
      size = 0;
    }
    group.push(r);
    size += n;
  }
  if (group.length) out.push(group);
  return out;
}
