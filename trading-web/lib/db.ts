// SPDX-License-Identifier: GPL-3.0-or-later
// The site's database, one account at a time.
//
// Every account (lib/accounts.ts) has its own data: settings, the paper
// account, the bot's state, the log, the equity curve, the reviews and the AI
// Desk. Whose data a call reads or changes is the signed-in account's: the
// request runs inside asUser() (lib/session.ts), and the scheduler runs each
// account in turn. Only the economic calendar and the scheduler's last call
// are shared ("" in the tables).
//
// Where it is kept:
//  - Supabase (SUPABASE_URL and SUPABASE_SECRET_KEY or SUPABASE_SERVICE_ROLE_KEY
//    in the environment): tables, one row per value (lib/supabase.ts,
//    supabase/schemas/bot.sql); every change is saved at once. The first time a
//    server reaches it, what the site kept in Vercel Blob before (or in the
//    local file) is imported once, the old single-user data going to the
//    account "fahad".
//  - Without Supabase, one JSON document as before: on your computer the file
//    data/shadow-trading.json (DATABASE_FILE moves it); on Vercel with a Blob
//    store connected (BLOB_READ_WRITE_TOKEN, or BLOB_STORE_ID with Vercel's
//    OIDC token) a private file in Vercel Blob; on Vercel without either,
//    /tmp/shadow-trading.json, lost with the server instance. The document
//    holds every account (version 2); a version 1 document (one user) is read
//    as the account "fahad".
//
// Vercel Blob counts every upload (2,000 a month on the Hobby plan) and every
// read (10,000), so the document is read once when a server instance starts,
// kept in memory, uploaded at once after what must not be lost (saveNow())
// and otherwise at most every DATABASE_SAVE_MINUTES (30) when something
// changed (flush()). A write is accepted only if nobody else saved the
// document since it was read (ETag); otherwise the newer document is read and
// this instance's changes are applied to it again.
import { AsyncLocalStorage } from "node:async_hooks";
import { BlobNotFoundError, BlobPreconditionFailedError, get, head, put } from "@vercel/blob";
import fs from "node:fs";
import path from "node:path";
import * as sb from "./tables";

export interface ActivityRow { id: number; time: number; kind: string; text: string }
export interface EquityRow { time: number; value: number }
export interface DeskRow { id: number; time: number; role: string; text: string; market: string; model: string; state: string }
export interface AccountRow { username: string; passwordHash: string; createdAt: number; lastLogin: number }

// One account's data in the document.
interface UserStore {
  kv: Record<string, { value: unknown; updated: number }>; // settings, the paper account, the bot's state
  activity: ActivityRow[]; // oldest first
  activityId: number;
  equity: EquityRow[]; // oldest first, one point per time
  reviews: Record<string, { time: number; result: unknown }>; // the AI team's review of a setup
  desk: DeskRow[]; // oldest first
  deskId: number;
}

export interface Doc {
  version: 2;
  users: Record<string, UserStore>; // by username; "" holds what the accounts share
  accounts: Record<string, AccountRow>;
}

type Edit = (doc: Doc) => unknown;

const KEEP_ACTIVITY = 2000;
const KEEP_EQUITY = 2000;
export const BLOB_PATH = "shadow-trading/database.json";

// ---- whose data ----------------------------------------------------------------------------

// The account the data of a single-user site went to, and whose data a call
// outside any account (a site without accounts, the tests) reads.
export const DEFAULT_USER = "fahad";
const scope = new AsyncLocalStorage<string>();

// Runs 'work' on the data of 'username'.
export function asUser<T>(username: string, work: () => Promise<T>): Promise<T> {
  return scope.run(username, work);
}

export function currentUser(): string {
  return scope.getStore() ?? DEFAULT_USER;
}

// The keys every account shares: the economic calendar (one copy for all), the
// scheduler's last call, which account each MT5 bridge key is for, and the
// Discord channel of the setup alerts.
const SHARED = new Set(["news:calendar", "bot:timer", "alerts:keys", "discord:alerts", "discord:status", "mt5:host", "mt5:accounts", "mt5:status", "vps:load:mt5", "vps:load:site", "vps:command", "vps:commands", "capital"]);
const ownerOf = (key: string) => (SHARED.has(key) ? "" : currentUser());

const emptyUser = (): UserStore => ({ kv: {}, activity: [], activityId: 0, equity: [], reviews: {}, desk: [], deskId: 0 });
const emptyDoc = (): Doc => ({ version: 2, users: {}, accounts: {} });

function userOf(doc: Doc, username: string): UserStore {
  return (doc.users[username] ??= emptyUser());
}

// A stored document of either version. Version 1 (a single user) becomes the
// account "fahad", its shared keys going to "".
export function parseDoc(text: string): Doc {
  const read = JSON.parse(text) as Partial<Doc> & Partial<UserStore> & { version?: number; locks?: unknown };
  if (read.version === 2 && read.users && typeof read.users === "object") {
    const doc: Doc = { version: 2, users: {}, accounts: { ...(read.accounts ?? {}) } };
    for (const [name, u] of Object.entries(read.users)) doc.users[name] = { ...emptyUser(), ...u };
    return doc;
  }
  delete read.locks; // older files kept the run lock here
  const one: UserStore = { ...emptyUser(), ...read } as UserStore;
  delete (one as unknown as Record<string, unknown>).version;
  const shared: UserStore = emptyUser();
  for (const key of Object.keys(one.kv ?? {})) {
    if (SHARED.has(key)) {
      shared.kv[key] = one.kv[key];
      delete one.kv[key];
    }
  }
  return { version: 2, users: { [DEFAULT_USER]: one, "": shared }, accounts: {} };
}

// ---- where the data lives -----------------------------------------------------------------

// The Blob store connected to the project. Vercel connects a store in one of
// two ways: a read-write token (BLOB_READ_WRITE_TOKEN), or the store's id
// (BLOB_STORE_ID) with the project's OIDC token, which Vercel hands the
// server with every request (not as a variable). With a custom prefix chosen
// when connecting, the names are <PREFIX>_READ_WRITE_TOKEN / <PREFIX>_STORE_ID.
interface BlobCredentials { token?: string; storeId?: string }

function blobCredentials(): BlobCredentials | null {
  const env = process.env;
  const pick = (exact: string, suffix: string, looks: RegExp) => {
    const own = env[exact]?.trim();
    if (own) return own;
    for (const [name, value] of Object.entries(env))
      if (name.endsWith(suffix) && value && looks.test(value.trim())) return value.trim();
    return "";
  };
  const token = pick("BLOB_READ_WRITE_TOKEN", "_READ_WRITE_TOKEN", /^vercel_blob_rw_/);
  if (token) return { token };
  const storeId = pick("BLOB_STORE_ID", "_STORE_ID", /^store_/i);
  if (storeId && (env.VERCEL || env.VERCEL_OIDC_TOKEN)) return { storeId };
  return null;
}

function blobConfigured(): boolean {
  return blobCredentials() !== null;
}

// The names (never the values) of the variables that look like a Blob store's,
// to tell why none was found.
export function blobVariablesSeen(): string[] {
  return Object.keys(process.env).filter((n) => /BLOB|_READ_WRITE_TOKEN$|_STORE_ID$|^VERCEL_OIDC_TOKEN$/.test(n)).sort();
}

export function databaseFile(): string {
  const file = (process.env.DATABASE_FILE ?? "").trim();
  if (file) return path.resolve(file);
  if (process.env.VERCEL) return "/tmp/shadow-trading.json";
  return path.join(process.cwd(), "data", "shadow-trading.json");
}

// "postgres": the tables in the server's own PostgreSQL (the VPS); "supabase":
// the tables on Supabase; "file": a file that stays (your computer); "blob":
// Vercel Blob (stays); "temporary": Vercel's /tmp (lost with the instance).
export type DatabaseKind = "postgres" | "supabase" | "file" | "blob" | "temporary";

export function databaseKind(): DatabaseKind {
  const tables = sb.tablesKind();
  if (tables) return tables;
  if (blobConfigured()) return "blob";
  return process.env.VERCEL ? "temporary" : "file";
}

// The tables (PostgreSQL or Supabase), not one JSON document.
const onSupabase = () => sb.tablesKind() !== null;

// How often what can wait is uploaded to Blob: every 30 minutes while somebody
// has a page open, every 60 while only a timer runs the bot.
// DATABASE_SAVE_MINUTES sets one time for both.
const LOOKING_MS = 10 * 60_000;
let lookedAt = 0; // when a page last asked this instance for the state

export function noteLooking(now = Date.now()): void {
  lookedAt = now;
}

export function saveEveryMs(now = Date.now()): number {
  const minutes = Number(process.env.DATABASE_SAVE_MINUTES);
  if (Number.isFinite(minutes) && minutes >= 1) return minutes * 60_000;
  return (now - lookedAt <= LOOKING_MS ? 30 : 60) * 60_000;
}

// ---- the file -------------------------------------------------------------------------------
// (turbopackIgnore: the path is only known at run time; without it the build
// would trace the whole project into the server bundle.)

let fileCache: { file: string; doc: Doc; mtimeMs: number; size: number } | null = null;

function stamp(file: string): { mtimeMs: number; size: number } | null {
  try {
    const s = fs.statSync(/*turbopackIgnore: true*/ file);
    return { mtimeMs: s.mtimeMs, size: s.size };
  } catch {
    return null;
  }
}

function loadFile(): Doc {
  const file = databaseFile();
  const now = stamp(file);
  if (fileCache && fileCache.file === file
      && (now ? now.mtimeMs === fileCache.mtimeMs && now.size === fileCache.size : fileCache.size < 0))
    return fileCache.doc;
  let doc = emptyDoc();
  if (now) {
    try {
      doc = parseDoc(fs.readFileSync(/*turbopackIgnore: true*/ file, "utf8"));
    } catch {
      // A damaged file is kept aside, never thrown away, and the site starts afresh.
      try {
        fs.renameSync(/*turbopackIgnore: true*/ file, `${file}.damaged-${Date.now()}`);
      } catch {
        /* nothing to keep */
      }
    }
  }
  fileCache = { file, doc, mtimeMs: now?.mtimeMs ?? -1, size: now?.size ?? -1 };
  return doc;
}

function saveFile(doc: Doc): void {
  const file = databaseFile();
  fs.mkdirSync(/*turbopackIgnore: true*/ path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(/*turbopackIgnore: true*/ temp, JSON.stringify(doc));
  fs.renameSync(/*turbopackIgnore: true*/ temp, file);
  const now = stamp(file);
  fileCache = { file, doc, mtimeMs: now?.mtimeMs ?? -1, size: now?.size ?? -1 };
}

// ---- Vercel Blob ----------------------------------------------------------------------------

interface BlobState {
  doc: Doc;
  etag: string | null; // of the document this copy is based on; null: there was none
  loaded: boolean;
  loadError: string; // reading failed: nothing is saved until it succeeds (it would overwrite the data)
  loadTried: number;
  pending: Edit[]; // changes not saved yet, in order (applied again on a newer document)
  urgent: boolean; // saveNow() wanted, or a trade changed since the last save
  savedAt: number; // last successful save (or the load)
  saveError: string;
  loading: Promise<void> | null;
  saving: Promise<void> | null;
}

let blob: BlobState = freshBlob();

function freshBlob(): BlobState {
  return {
    doc: emptyDoc(), etag: null, loaded: false, loadError: "", loadTried: 0, pending: [], urgent: false,
    savedAt: 0, saveError: "", loading: null, saving: null,
  };
}

// For the tests: forget what this instance holds, as a new server instance would.
export function resetForTests(): void {
  blob = freshBlob();
  fileCache = null;
  locks.clear();
  lookedAt = 0;
  supabaseReady = null;
}

// The document and its ETag. The ETag comes from head() (Blob's API), the
// form put()'s ifMatch is checked against; get()'s comes from the download's
// HTTP headers, in another form, and would make every save look like a
// conflict. head() first: when the document changes in between, the older
// ETag only costs a retry, never another instance's changes.
async function readBlob(): Promise<{ doc: Doc; etag: string | null }> {
  const credentials = blobCredentials();
  let etag: string;
  try {
    etag = (await head(BLOB_PATH, { ...credentials })).etag;
  } catch (e) {
    if (e instanceof BlobNotFoundError) return { doc: emptyDoc(), etag: null }; // no document yet
    throw e;
  }
  const got = await get(BLOB_PATH, { access: "private", useCache: false, ...credentials });
  if (!got || got.statusCode !== 200) return { doc: emptyDoc(), etag: null };
  const text = await new Response(got.stream).text();
  return { doc: parseDoc(text), etag };
}

async function ensureLoaded(): Promise<void> {
  if (blob.loaded) return;
  if (blob.loadError && Date.now() - blob.loadTried < 30_000) return; // try again in a while
  blob.loading ??= (async () => {
    blob.loadTried = Date.now();
    try {
      const { doc, etag } = await readBlob();
      // Changes made while it could not be read are applied to what was read.
      for (const edit of blob.pending) edit(doc);
      blob.doc = doc;
      blob.etag = etag;
      blob.loaded = true;
      blob.loadError = "";
      blob.savedAt = Date.now();
    } catch (e) {
      blob.loadError = `The database could not be read from Vercel Blob: ${(e as Error).message}`;
      console.error(blob.loadError);
    } finally {
      blob.loading = null;
    }
  })();
  await blob.loading;
}

// Someone else saved the document since this copy was read (ETag), or created
// it first.
function isConflict(e: unknown): boolean {
  return e instanceof BlobPreconditionFailedError || /precondition failed|already exists/i.test((e as Error)?.message ?? "");
}

async function saveBlob(): Promise<void> {
  if (!blob.loaded || blob.pending.length === 0) return;
  while (blob.saving) await blob.saving; // one upload at a time
  if (blob.pending.length === 0) return;
  blob.saving = (async () => {
    try {
      for (let attempt = 0; attempt < 4; attempt++) {
        const sending = blob.pending.length;
        // The last attempt writes without the ETag check: the copy was just
        // read again and this instance's changes applied on top, so only a
        // write in the last moment could be lost; never saving would lose more.
        const last = attempt === 3;
        try {
          const result = await put(BLOB_PATH, JSON.stringify(blob.doc), {
            access: "private", addRandomSuffix: false, contentType: "application/json", cacheControlMaxAge: 60,
            ...blobCredentials(),
            ...(last ? { allowOverwrite: true } : blob.etag ? { ifMatch: blob.etag } : { allowOverwrite: false }),
          });
          blob.etag = result.etag;
          blob.pending.splice(0, sending); // changes made while uploading stay pending
          blob.urgent = blob.pending.length > 0 && blob.urgent;
          blob.savedAt = Date.now();
          blob.saveError = "";
          return;
        } catch (e) {
          if (!isConflict(e) || last) throw e;
          if (attempt === 2) console.warn("Vercel Blob: the database kept changing while saving; writing the merged copy.");
          // Someone else saved since: take theirs and apply this instance's changes to it.
          const { doc, etag } = await readBlob();
          for (const edit of blob.pending) edit(doc);
          blob.doc = doc;
          blob.etag = etag;
        }
      }
    } catch (e) {
      blob.saveError = `The database could not be saved to Vercel Blob (it is kept in memory and tried again): ${(e as Error).message}`;
      console.error(blob.saveError);
    } finally {
      blob.saving = null;
    }
  })();
  await blob.saving;
}

// ---- the document: reading and changing ------------------------------------------------

async function current(): Promise<Doc> {
  if (databaseKind() !== "blob") return loadFile();
  await ensureLoaded();
  return blob.doc;
}

// Reads and changes the document in one step (nothing else runs in between).
async function change<T>(edit: (doc: Doc) => T): Promise<T> {
  if (databaseKind() !== "blob") {
    const doc = loadFile();
    const result = edit(doc);
    saveFile(doc);
    return result;
  }
  await ensureLoaded();
  const result = edit(blob.doc);
  blob.pending.push(edit);
  return result;
}

// ---- Supabase: the one-time import --------------------------------------------------------

// What the site kept before Supabase, imported once: the Vercel Blob document
// when a store is connected, else the local file (not Vercel's /tmp). The
// first server to reach Supabase does it (app_meta "import"); the others wait
// for it. A version 1 document is the account "fahad"; a version 2 one keeps
// its accounts. Then "fahad" signs in with APP_PASSWORD (lib/accounts.ts).
let supabaseReady: Promise<void> | null = null;

async function readyForSupabase(): Promise<void> {
  supabaseReady ??= importOnce().catch((e) => {
    supabaseReady = null; // tried again by the next call
    throw e;
  });
  await supabaseReady;
}

export interface ImportResult { from: string; users: string[]; values: number; logLines: number; equityPoints: number; reviews: number; deskMessages: number; accounts: number }

async function importOnce(): Promise<void> {
  const done = (v: unknown) => !!v && (v as { state?: string }).state === "done";
  if (done(await sb.metaGet("import"))) return;
  const now = Date.now();
  if (!(await sb.metaClaim("import", { state: "running", at: now }, now))) {
    // Another server is importing (or one that died did): wait for it.
    for (let i = 0; i < 25; i++) {
      const v = (await sb.metaGet("import")) as { state?: string; at?: number } | null;
      if (done(v)) return;
      if (v && Date.now() - Number(v.at ?? 0) > 5 * 60_000) break; // it died: take it over
      await new Promise((r) => setTimeout(r, 2000));
    }
    const v = (await sb.metaGet("import")) as { state?: string; at?: number } | null;
    if (done(v)) return;
    if (v && Date.now() - Number(v.at ?? 0) <= 5 * 60_000) throw new Error("The database is being imported into Supabase; try again in a minute.");
    await sb.metaSet("import", { state: "running", at: Date.now() }, Date.now());
  }
  try {
    const source = blobConfigured() ? "vercel-blob" : !process.env.VERCEL && stamp(databaseFile()) ? "file" : "none";
    const doc = source === "vercel-blob" ? (await readBlob()).doc : source === "file" ? loadFile() : emptyDoc();
    const result = await importDoc(doc, source);
    await sb.metaSet("import", { state: "done", at: Date.now(), ...result }, Date.now());
    console.info(`Supabase: imported ${source}: ${JSON.stringify(result)}`);
  } catch (e) {
    await sb.metaSet("import", { state: "failed", at: Date.now(), error: (e as Error).message }, Date.now()).catch(() => undefined);
    throw e;
  }
}

// Every account's data of a document into the tables (again from the start
// when an import is repeated: the log and the desk are replaced, the rest
// written over). Accounts that exist already keep their passwords.
export async function importDoc(doc: Doc, from: string): Promise<ImportResult> {
  const result: ImportResult = { from, users: [], values: 0, logLines: 0, equityPoints: 0, reviews: 0, deskMessages: 0, accounts: 0 };
  for (const [username, u] of Object.entries(doc.users)) {
    if (username) result.users.push(username);
    const kv = Object.entries(u.kv ?? {}).map(([key, v]) => ({ username, key, value: v.value ?? null, updated: Number(v.updated) || 0 }));
    await sb.bulkUpsert("kv", kv, "username,key");
    result.values += kv.length;
    if (!username) continue; // "": shared values only
    await sb.deleteRows("activity", username);
    await sb.bulkInsert("activity", (u.activity ?? []).map((a) => ({ username, time: a.time, kind: a.kind, text: a.text })));
    result.logLines += (u.activity ?? []).length;
    await sb.bulkUpsert("equity", (u.equity ?? []).map((p) => ({ username, time: p.time, value: p.value })), "username,time");
    result.equityPoints += (u.equity ?? []).length;
    const reviews = Object.entries(u.reviews ?? {}).map(([setupId, r]) => ({ username, setup_id: setupId, time: r.time, result: r.result ?? null }));
    await sb.bulkUpsert("reviews", reviews, "username,setup_id");
    result.reviews += reviews.length;
    await sb.deleteRows("desk", username);
    await sb.bulkInsert("desk", (u.desk ?? []).map((m) => ({ username, time: m.time, role: m.role, text: m.text, market: m.market ?? "", model: m.model ?? "", state: m.state ?? "" })));
    result.deskMessages += (u.desk ?? []).length;
  }
  for (const a of Object.values(doc.accounts ?? {})) {
    if (await sb.userInsert({ username: a.username, password_hash: a.passwordHash, created_at: a.createdAt, last_login: a.lastLogin })) result.accounts++;
  }
  return result;
}

// What the import did (null before it ran, or without Supabase).
export async function importStatus(): Promise<Record<string, unknown> | null> {
  if (!onSupabase()) return null;
  return (await sb.metaGet("import")) as Record<string, unknown> | null;
}

// ---- saving --------------------------------------------------------------------------------

// Save now what must not be lost (a trade, a setting). The file and Supabase
// are saved at every change already.
export async function saveNow(): Promise<void> {
  if (databaseKind() !== "blob") return;
  await ensureLoaded();
  await saveBlob();
}

// Asks for the next flush() to save, whatever the time since the last save.
export function markUrgent(): void {
  blob.urgent = true;
}

// Save if a trade changed since the last save (markUrgent) or the last save is
// DATABASE_SAVE_MINUTES old. Called at the end of every bot run.
export async function flush(): Promise<void> {
  if (databaseKind() !== "blob" || blob.pending.length === 0) return;
  if (blob.urgent || Date.now() - blob.savedAt >= saveEveryMs()) await saveNow();
}

export interface DatabaseStatus {
  kind: DatabaseKind;
  savedAt: number; // Vercel Blob: the last save (0: not yet)
  unsaved: number; // changes not saved yet
  saveEveryMinutes: number;
  error: string;
  variables: string[]; // on Vercel without a store: the Blob-like variable names the server sees
}

let supabaseError = "";

export function databaseStatus(): DatabaseStatus {
  const kind = databaseKind();
  return {
    kind,
    savedAt: kind === "blob" ? blob.savedAt : 0,
    unsaved: kind === "blob" ? blob.pending.length : 0,
    saveEveryMinutes: Math.round(saveEveryMs() / 60_000),
    error: kind === "blob" ? blob.loadError || blob.saveError : kind === "supabase" || kind === "postgres" ? supabaseError : "",
    variables: kind === "temporary" ? blobVariablesSeen() : [],
  };
}

// A Supabase call, after the import, remembering its error for the status.
async function onTables<T>(work: () => Promise<T>): Promise<T> {
  try {
    await readyForSupabase();
    const out = await work();
    supabaseError = "";
    return out;
  } catch (e) {
    supabaseError = (e as Error).message;
    throw e;
  }
}

// A deep copy, so a caller changing what it read never changes the store.
const copy = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T));

// ---- small key/value store: settings, the paper account, the bot's state ----

export async function getJson<T>(key: string, fallback: T): Promise<T> {
  const owner = ownerOf(key);
  if (onSupabase()) {
    const row = await onTables(() => sb.kvGet(owner, key));
    return row && row.value !== null && row.value !== undefined ? (row.value as T) : fallback;
  }
  const item = (await current()).users[owner]?.kv[key];
  return item ? copy(item.value as T) : fallback;
}

export async function setJson(key: string, value: unknown): Promise<void> {
  const owner = ownerOf(key);
  const stored = copy(value);
  const updated = Date.now();
  if (onSupabase()) return onTables(() => sb.kvSet(owner, key, stored, updated));
  await change((d) => {
    userOf(d, owner).kv[key] = { value: stored, updated };
  });
}

// The values whose key starts with 'prefix', oldest change first.
export async function listJson<T>(prefix: string): Promise<T[]> {
  const owner = ownerOf(prefix);
  if (onSupabase()) return (await onTables(() => sb.kvList(owner, prefix))).map((r) => r.value as T);
  return Object.entries((await current()).users[owner]?.kv ?? {})
    .filter(([k]) => k.startsWith(prefix))
    .sort((a, b) => a[1].updated - b[1].updated)
    .map(([, v]) => copy(v.value as T));
}

export async function deleteKey(key: string): Promise<void> {
  const owner = ownerOf(key);
  if (onSupabase()) return onTables(() => sb.kvDelete(owner, key));
  await change((d) => {
    delete userOf(d, owner).kv[key];
  });
}

export async function deleteKeys(prefix: string): Promise<void> {
  const owner = ownerOf(prefix);
  if (onSupabase()) return onTables(() => sb.kvDeletePrefix(owner, prefix));
  await change((d) => {
    const kv = userOf(d, owner).kv;
    for (const k of Object.keys(kv)) if (k.startsWith(prefix)) delete kv[k];
  });
}

// ---- one bot run at a time per account: requests (and servers) can overlap ----
// In this server's memory, and on Supabase also in the database (other server
// instances); a lock left by a run that died expires after 'ms'.

const locks = new Map<string, number>();

export async function withLock<T>(name: string, ms: number, work: () => Promise<T>): Promise<T | null> {
  const key = `${currentUser()}:${name}`;
  const now = Date.now();
  if ((locks.get(key) ?? 0) >= now) return null; // someone else is running it
  const until = now + ms;
  if (onSupabase() && !(await onTables(() => sb.lockTake(key, until, now)))) return null;
  locks.set(key, until);
  try {
    return await work();
  } finally {
    locks.delete(key);
    if (onSupabase()) await sb.lockRelease(key, until).catch(() => undefined);
  }
}

// ---- the activity log ---------------------------------------------------------

export async function log(kind: string, text: string, time = Date.now()): Promise<void> {
  const owner = currentUser();
  if (onSupabase()) return onTables(() => sb.logInsert(owner, time, kind, text));
  await change((d) => {
    const s = userOf(d, owner);
    s.activity.push({ id: ++s.activityId, time, kind, text });
    if (s.activity.length > KEEP_ACTIVITY) s.activity.splice(0, s.activity.length - KEEP_ACTIVITY);
  });
}

// The newest lines first.
export async function activity(limit = 200): Promise<ActivityRow[]> {
  const owner = currentUser();
  if (onSupabase()) return onTables(() => sb.activityList(owner, limit));
  return ((await current()).users[owner]?.activity ?? []).slice(-limit).reverse().map((a) => ({ ...a }));
}

// ---- the equity curve -------------------------------------------------------------

export async function addEquity(time: number, value: number): Promise<void> {
  const owner = currentUser();
  if (onSupabase()) return onTables(() => sb.equityUpsert(owner, time, value));
  await change((d) => {
    const s = userOf(d, owner);
    const last = s.equity[s.equity.length - 1];
    if (!last || last.time < time) s.equity.push({ time, value }); // the usual case: a newer point
    else {
      const at = s.equity.findIndex((p) => p.time === time);
      if (at >= 0) s.equity[at].value = value;
      else {
        s.equity.push({ time, value });
        s.equity.sort((a, b) => a.time - b.time);
      }
    }
    if (s.equity.length > KEEP_EQUITY) s.equity.splice(0, s.equity.length - KEEP_EQUITY);
  });
}

// The newest points first.
export async function equityPoints(limit: number): Promise<EquityRow[]> {
  const owner = currentUser();
  if (onSupabase()) return onTables(() => sb.equityList(owner, limit));
  return ((await current()).users[owner]?.equity ?? []).slice(-limit).reverse().map((p) => ({ ...p }));
}

export async function clearEquity(): Promise<void> {
  const owner = currentUser();
  if (onSupabase()) return onTables(() => sb.equityClear(owner));
  await change((d) => {
    userOf(d, owner).equity = [];
  });
}

// ---- the AI team's reviews ------------------------------------------------------

export async function saveReview(setupId: string, time: number, result: unknown): Promise<void> {
  const owner = currentUser();
  const stored = copy(result);
  if (onSupabase()) return onTables(() => sb.reviewSet(owner, setupId, time, stored));
  await change((d) => {
    userOf(d, owner).reviews[setupId] = { time, result: stored };
  });
}

export async function loadReview<T>(setupId: string): Promise<T | null> {
  const owner = currentUser();
  if (onSupabase()) {
    const r = await onTables(() => sb.reviewGet(owner, setupId));
    return r ? (r.result as T) : null;
  }
  const r = (await current()).users[owner]?.reviews[setupId];
  return r ? copy(r.result as T) : null;
}

// ---- the AI Desk's conversation ------------------------------------------------

export async function addDeskMessage(m: Omit<DeskRow, "id">): Promise<number> {
  const owner = currentUser();
  if (onSupabase()) return onTables(() => sb.deskInsert(owner, m));
  return change((d) => {
    const s = userOf(d, owner);
    const id = ++s.deskId;
    s.desk.push({ id, ...m });
    if (s.desk.length > KEEP_ACTIVITY) s.desk.splice(0, s.desk.length - KEEP_ACTIVITY);
    return id;
  });
}

// The newest messages first.
export async function deskMessages(limit: number): Promise<DeskRow[]> {
  const owner = currentUser();
  if (onSupabase()) return onTables(() => sb.deskList(owner, limit));
  return ((await current()).users[owner]?.desk ?? []).slice(-limit).reverse().map((m) => ({ ...m }));
}

export async function clearDesk(): Promise<void> {
  const owner = currentUser();
  if (onSupabase()) return onTables(() => sb.deskClear(owner));
  await change((d) => {
    userOf(d, owner).desk = [];
  });
}

// ---- accounts (lib/accounts.ts has the rules; here only where they are kept) ---------------

export async function accountList(): Promise<AccountRow[]> {
  if (onSupabase())
    return (await onTables(() => sb.usersList())).map((u) => ({ username: u.username, passwordHash: u.password_hash, createdAt: u.created_at, lastLogin: u.last_login }));
  return Object.values((await current()).accounts).map((a) => ({ ...a })).sort((a, b) => a.username.localeCompare(b.username));
}

export async function accountGet(username: string): Promise<AccountRow | null> {
  if (onSupabase()) {
    const u = await onTables(() => sb.userGet(username));
    return u ? { username: u.username, passwordHash: u.password_hash, createdAt: u.created_at, lastLogin: u.last_login } : null;
  }
  const a = (await current()).accounts[username];
  return a ? { ...a } : null;
}

// False when the username is taken.
export async function accountCreate(a: AccountRow): Promise<boolean> {
  if (onSupabase())
    return onTables(() => sb.userInsert({ username: a.username, password_hash: a.passwordHash, created_at: a.createdAt, last_login: a.lastLogin }));
  const made = await change((d) => {
    if (d.accounts[a.username]) return false;
    d.accounts[a.username] = { ...a };
    return true;
  });
  await saveNow();
  return made;
}

export async function accountUpdate(username: string, fields: Partial<Pick<AccountRow, "passwordHash" | "lastLogin">>): Promise<void> {
  if (onSupabase()) {
    const row: Partial<Pick<sb.UserRow, "password_hash" | "last_login">> = {};
    if (fields.passwordHash !== undefined) row.password_hash = fields.passwordHash;
    if (fields.lastLogin !== undefined) row.last_login = fields.lastLogin;
    return onTables(() => sb.userUpdate(username, row));
  }
  await change((d) => {
    const a = d.accounts[username];
    if (a) Object.assign(a, fields);
  });
  if (fields.passwordHash !== undefined) await saveNow();
}

// The account and all its data.
export async function accountDelete(username: string): Promise<void> {
  if (onSupabase()) return onTables(() => sb.userDelete(username));
  await change((d) => {
    delete d.accounts[username];
    delete d.users[username];
  });
  await saveNow();
}
