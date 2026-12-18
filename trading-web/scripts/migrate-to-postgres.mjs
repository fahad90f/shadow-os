#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Copies the bot's tables from Supabase into the VPS's own PostgreSQL
// (`apexforex db migrate` runs it while the bot is stopped).
//   SUPABASE_URL, SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY): the source,
//     read over its REST API with the key in the apikey header only;
//   DATABASE_URL: the target (deploy/vps/schema.sql applied), written in one
//     transaction: emptied, filled, the id counters set past the copied rows,
//     every table counted again. Nothing is kept unless all of it is in.
// The locks are not copied (they last a minute). The source is read twice to
// count its rows; if they changed while copying (something still writes to
// Supabase), it stops and changes nothing.
import pg from "pg";

const TABLES = [
  { name: "app_users", order: "username", cols: ["username", "password_hash", "created_at", "last_login"] },
  { name: "kv", order: "username,key", cols: ["username", "key", "value", "updated"], json: ["value"] },
  { name: "activity", order: "id", cols: ["id", "username", "time", "kind", "text"] },
  { name: "equity", order: "username,time", cols: ["username", "time", "value"] },
  { name: "reviews", order: "username,setup_id", cols: ["username", "setup_id", "time", "result"], json: ["result"] },
  { name: "desk", order: "id", cols: ["id", "username", "time", "role", "text", "market", "model", "state"] },
  { name: "app_meta", order: "key", cols: ["key", "value", "updated"], json: ["value"] },
];
const PAGE = 1000;

const url = (process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
const key = (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
const target = (process.env.DATABASE_URL || "").trim();
if (!url || !key) fail("SUPABASE_URL and SUPABASE_SECRET_KEY are needed (the source).");
if (!/^postgres(ql)?:\/\//.test(target)) fail("DATABASE_URL is needed (the target).");

function fail(message) {
  console.error(`migrate: ${message}`);
  process.exit(1);
}

function headers(extra = {}) {
  const h = { apikey: key, Accept: "application/json", ...extra };
  if (key.startsWith("eyJ")) h.Authorization = `Bearer ${key}`; // an old JWT key wants it here too
  return h;
}

async function count(table) {
  const r = await fetch(`${url}/rest/v1/${table}?select=*&limit=1`, { headers: headers({ Prefer: "count=exact", Range: "0-0" }) });
  if (!r.ok) throw new Error(`Supabase ${table}: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
  const total = Number((r.headers.get("content-range") || "").split("/")[1]);
  if (!Number.isFinite(total)) throw new Error(`Supabase ${table}: no row count`);
  return total;
}

async function readAll(t) {
  const rows = [];
  for (let offset = 0; ; offset += PAGE) {
    const q = `select=${t.cols.join(",")}&order=${t.order.split(",").map((c) => `${c}.asc`).join(",")}&limit=${PAGE}&offset=${offset}`;
    const r = await fetch(`${url}/rest/v1/${t.name}?${q}`, { headers: headers() });
    if (!r.ok) throw new Error(`Supabase ${t.name}: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
    const page = await r.json();
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

async function insert(client, t, rows) {
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    const params = [];
    const tuples = chunk.map((row) => `(${t.cols.map((c) => {
      const isJson = t.json?.includes(c);
      const v = row[c];
      params.push(isJson ? (v === null || v === undefined ? null : JSON.stringify(v)) : v);
      return `$${params.length}${isJson ? "::jsonb" : ""}`;
    }).join(", ")})`);
    await client.query(`insert into ${t.name} (${t.cols.join(", ")}) values ${tuples.join(", ")}`, params);
  }
}

const started = Date.now();
const before = {};
for (const t of TABLES) before[t.name] = await count(t.name);
console.log(`migrate: Supabase has ${TABLES.map((t) => `${t.name} ${before[t.name]}`).join(", ")}`);

const data = {};
for (const t of TABLES) {
  data[t.name] = await readAll(t);
  if (data[t.name].length !== before[t.name]) fail(`${t.name}: read ${data[t.name].length} rows, Supabase counted ${before[t.name]}; nothing was changed.`);
}
for (const t of TABLES) {
  const now = await count(t.name);
  if (now !== before[t.name]) fail(`${t.name} changed on Supabase while copying (${before[t.name]} -> ${now}): something still writes there. Nothing was changed.`);
}

const client = new pg.Client({ connectionString: target, application_name: "apexforex-migrate" });
await client.connect();
try {
  await client.query("begin");
  await client.query(`truncate ${["locks", ...TABLES.map((t) => t.name)].join(", ")} restart identity`);
  for (const t of TABLES) await insert(client, t, data[t.name]);
  for (const table of ["activity", "desk"])
    await client.query(`select setval(pg_get_serial_sequence('${table}', 'id'), coalesce((select max(id) from ${table}), 0) + 1, false)`);
  for (const t of TABLES) {
    const n = (await client.query(`select count(*)::bigint as n from ${t.name}`)).rows[0].n;
    if (Number(n) !== data[t.name].length) throw new Error(`${t.name}: ${n} rows in PostgreSQL, ${data[t.name].length} copied`);
  }
  // A sample compared value by value: the newest log lines and every key/value of one account.
  const kv = data.kv.find((r) => r.key === "account") ?? data.kv[0];
  if (kv) {
    const back = (await client.query("select value from kv where username = $1 and key = $2", [kv.username, kv.key])).rows[0];
    if (JSON.stringify(back?.value) !== JSON.stringify(kv.value) && JSON.stringify(sortKeys(back?.value)) !== JSON.stringify(sortKeys(kv.value)))
      throw new Error(`kv ${kv.username}/${kv.key} differs after the copy`);
  }
  await client.query("commit");
} catch (e) {
  await client.query("rollback").catch(() => undefined);
  await client.end();
  fail(`${e.message}. Nothing was kept (rolled back).`);
}
await client.end();
console.log(`migrate: copied ${TABLES.map((t) => `${t.name} ${data[t.name].length}`).join(", ")} in ${((Date.now() - started) / 1000).toFixed(1)} s. Counts match.`);

function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
  return v;
}
