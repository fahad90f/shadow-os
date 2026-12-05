// SPDX-License-Identifier: GPL-3.0-or-later
// The site's database: one JSON document, no database server.
//
// Where it is kept:
//  - On your computer: the file data/shadow-trading.json (DATABASE_FILE moves
//    it), written at every change. Permanent.
//  - On Vercel with a Blob store connected (BLOB_READ_WRITE_TOKEN, or
//    BLOB_STORE_ID with Vercel's OIDC token): the same JSON document as one
//    private file in the project's own Vercel Blob storage. Permanent.
//  - On Vercel without one: /tmp/shadow-trading.json, which lasts only as long
//    as the server instance (Vercel keeps no files between instances).
//
// Vercel Blob counts every upload (2,000 a month on the Hobby plan) and every
// read from storage (10,000), and it stops answering for the rest of the month
// past them. So the document is read once when a server instance starts and
// kept in memory; it is uploaded at once after what must not be lost (a trade
// opened or closed, a setting, the account reset, a review: saveNow()), and
// otherwise at most every DATABASE_SAVE_MINUTES (30) when something changed
// (the log, the equity curve, the bot's scan state: flush()). A write is
// accepted only if nobody else saved the document since it was read (ETag);
// otherwise the newer document is read and this instance's changes are
// applied to it again.
import { BlobNotFoundError, BlobPreconditionFailedError, get, head, put } from "@vercel/blob";
import fs from "node:fs";
import path from "node:path";

export interface ActivityRow { id: number; time: number; kind: string; text: string }
export interface EquityRow { time: number; value: number }
export interface DeskRow { id: number; time: number; role: string; text: string; market: string; model: string; state: string }

interface Store {
  version: 1;
  kv: Record<string, { value: unknown; updated: number }>; // settings, the paper account, the bot's state
  activity: ActivityRow[]; // oldest first
  activityId: number;
  equity: EquityRow[]; // oldest first, one point per time
  reviews: Record<string, { time: number; result: unknown }>; // the AI team's review of a setup
  desk: DeskRow[]; // oldest first
  deskId: number;
}

type Edit = (store: Store) => unknown;

const KEEP_ACTIVITY = 2000;
const KEEP_EQUITY = 2000;
export const BLOB_PATH = "shadow-trading/database.json";

const empty = (): Store => ({
  version: 1, kv: {}, activity: [], activityId: 0, equity: [], reviews: {}, desk: [], deskId: 0,
});

function parse(text: string): Store {
  const read = JSON.parse(text) as Partial<Store> & { locks?: unknown };
  delete read.locks; // older files kept the run lock here
  return { ...empty(), ...read, version: 1 };
}

// ---- where the document lives ---------------------------------------------------------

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

// "file": a file that stays (your computer); "blob": Vercel Blob (stays);
// "temporary": Vercel's /tmp (lost with the server instance).
export function databaseKind(): "file" | "blob" | "temporary" {
  if (blobConfigured()) return "blob";
  return process.env.VERCEL ? "temporary" : "file";
}

// How often what can wait is uploaded: every 30 minutes while somebody has a
// page open, every 60 while only a timer runs the bot (all day, that is 720
// uploads a month instead of 1,440, of the 2,000 the Hobby plan allows).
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

let fileCache: { file: string; store: Store; mtimeMs: number; size: number } | null = null;

function stamp(file: string): { mtimeMs: number; size: number } | null {
  try {
    const s = fs.statSync(/*turbopackIgnore: true*/ file);
    return { mtimeMs: s.mtimeMs, size: s.size };
  } catch {
    return null;
  }
}

function loadFile(): Store {
  const file = databaseFile();
  const now = stamp(file);
  if (fileCache && fileCache.file === file
      && (now ? now.mtimeMs === fileCache.mtimeMs && now.size === fileCache.size : fileCache.size < 0))
    return fileCache.store;
  let store = empty();
  if (now) {
    try {
      store = parse(fs.readFileSync(/*turbopackIgnore: true*/ file, "utf8"));
    } catch {
      // A damaged file is kept aside, never thrown away, and the site starts afresh.
      try {
        fs.renameSync(/*turbopackIgnore: true*/ file, `${file}.damaged-${Date.now()}`);
      } catch {
        /* nothing to keep */
      }
    }
  }
  fileCache = { file, store, mtimeMs: now?.mtimeMs ?? -1, size: now?.size ?? -1 };
  return store;
}

function saveFile(store: Store): void {
  const file = databaseFile();
  fs.mkdirSync(/*turbopackIgnore: true*/ path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(/*turbopackIgnore: true*/ temp, JSON.stringify(store));
  fs.renameSync(/*turbopackIgnore: true*/ temp, file);
  const now = stamp(file);
  fileCache = { file, store, mtimeMs: now?.mtimeMs ?? -1, size: now?.size ?? -1 };
}

// ---- Vercel Blob ----------------------------------------------------------------------------

interface BlobState {
  store: Store;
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
    store: empty(), etag: null, loaded: false, loadError: "", loadTried: 0, pending: [], urgent: false,
    savedAt: 0, saveError: "", loading: null, saving: null,
  };
}

// For the tests: forget what this instance holds, as a new server instance would.
export function resetForTests(): void {
  blob = freshBlob();
  fileCache = null;
  locks.clear();
  lookedAt = 0;
}

// The document and its ETag. The ETag comes from head() (Blob's API), the
// form put()'s ifMatch is checked against; get()'s comes from the download's
// HTTP headers, in another form, and would make every save look like a
// conflict. head() first: when the document changes in between, the older
// ETag only costs a retry, never another instance's changes.
async function readBlob(): Promise<{ store: Store; etag: string | null }> {
  const credentials = blobCredentials();
  let etag: string;
  try {
    etag = (await head(BLOB_PATH, { ...credentials })).etag;
  } catch (e) {
    if (e instanceof BlobNotFoundError) return { store: empty(), etag: null }; // no document yet
    throw e;
  }
  const got = await get(BLOB_PATH, { access: "private", useCache: false, ...credentials });
  if (!got || got.statusCode !== 200) return { store: empty(), etag: null };
  const text = await new Response(got.stream).text();
  return { store: parse(text), etag };
}

async function ensureLoaded(): Promise<void> {
  if (blob.loaded) return;
  if (blob.loadError && Date.now() - blob.loadTried < 30_000) return; // try again in a while
  blob.loading ??= (async () => {
    blob.loadTried = Date.now();
    try {
      const { store, etag } = await readBlob();
      // Changes made while it could not be read are applied to what was read.
      for (const edit of blob.pending) edit(store);
      blob.store = store;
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
          const result = await put(BLOB_PATH, JSON.stringify(blob.store), {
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
          const { store, etag } = await readBlob();
          for (const edit of blob.pending) edit(store);
          blob.store = store;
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

// ---- reading and changing -------------------------------------------------------------------

async function current(): Promise<Store> {
  if (databaseKind() !== "blob") return loadFile();
  await ensureLoaded();
  return blob.store;
}

// Reads and changes the document in one step (nothing else runs in between).
async function change<T>(edit: (store: Store) => T): Promise<T> {
  if (databaseKind() !== "blob") {
    const store = loadFile();
    const result = edit(store);
    saveFile(store);
    return result;
  }
  await ensureLoaded();
  const result = edit(blob.store);
  blob.pending.push(edit);
  return result;
}

// Save now what must not be lost (a trade, a setting). The file is saved at
// every change already.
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
  kind: "file" | "blob" | "temporary";
  savedAt: number; // Vercel Blob: the last save (0: not yet)
  unsaved: number; // changes not saved yet
  saveEveryMinutes: number;
  error: string;
  variables: string[]; // on Vercel without a store: the Blob-like variable names the server sees
}

export function databaseStatus(): DatabaseStatus {
  const kind = databaseKind();
  return {
    kind,
    savedAt: kind === "blob" ? blob.savedAt : 0,
    unsaved: kind === "blob" ? blob.pending.length : 0,
    saveEveryMinutes: Math.round(saveEveryMs() / 60_000),
    error: kind === "blob" ? blob.loadError || blob.saveError : "",
    variables: kind === "temporary" ? blobVariablesSeen() : [],
  };
}

// A deep copy, so a caller changing what it read never changes the store.
const copy = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T));

// ---- small key/value store: settings, the paper account, the bot's state ----

export async function getJson<T>(key: string, fallback: T): Promise<T> {
  const item = (await current()).kv[key];
  return item ? copy(item.value as T) : fallback;
}

export async function setJson(key: string, value: unknown): Promise<void> {
  const stored = copy(value);
  const updated = Date.now();
  await change((s) => {
    s.kv[key] = { value: stored, updated };
  });
}

// The values whose key starts with 'prefix', oldest change first.
export async function listJson<T>(prefix: string): Promise<T[]> {
  return Object.entries((await current()).kv)
    .filter(([k]) => k.startsWith(prefix))
    .sort((a, b) => a[1].updated - b[1].updated)
    .map(([, v]) => copy(v.value as T));
}

export async function deleteKey(key: string): Promise<void> {
  await change((s) => {
    delete s.kv[key];
  });
}

export async function deleteKeys(prefix: string): Promise<void> {
  await change((s) => {
    for (const k of Object.keys(s.kv)) if (k.startsWith(prefix)) delete s.kv[k];
  });
}

// ---- one bot run at a time: requests can overlap ------------------------------
// Held in this server's memory (a lock in the document would cost an upload
// each time); a lock left by a run that died expires after 'ms'.

const locks = new Map<string, number>();

export async function withLock<T>(name: string, ms: number, work: () => Promise<T>): Promise<T | null> {
  const now = Date.now();
  if ((locks.get(name) ?? 0) >= now) return null; // someone else is running it
  locks.set(name, now + ms);
  try {
    return await work();
  } finally {
    locks.delete(name);
  }
}

// ---- the activity log ---------------------------------------------------------

export async function log(kind: string, text: string, time = Date.now()): Promise<void> {
  await change((s) => {
    s.activity.push({ id: ++s.activityId, time, kind, text });
    if (s.activity.length > KEEP_ACTIVITY) s.activity.splice(0, s.activity.length - KEEP_ACTIVITY);
  });
}

// The newest lines first.
export async function activity(limit = 200): Promise<ActivityRow[]> {
  return (await current()).activity.slice(-limit).reverse().map((a) => ({ ...a }));
}

// ---- the equity curve -------------------------------------------------------------

export async function addEquity(time: number, value: number): Promise<void> {
  await change((s) => {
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
  return (await current()).equity.slice(-limit).reverse().map((p) => ({ ...p }));
}

export async function clearEquity(): Promise<void> {
  await change((s) => {
    s.equity = [];
  });
}

// ---- the AI team's reviews ------------------------------------------------------

export async function saveReview(setupId: string, time: number, result: unknown): Promise<void> {
  const stored = copy(result);
  await change((s) => {
    s.reviews[setupId] = { time, result: stored };
  });
}

export async function loadReview<T>(setupId: string): Promise<T | null> {
  const r = (await current()).reviews[setupId];
  return r ? copy(r.result as T) : null;
}

// ---- the AI Desk's conversation ------------------------------------------------

export async function addDeskMessage(m: Omit<DeskRow, "id">): Promise<number> {
  return change((s) => {
    const id = ++s.deskId;
    s.desk.push({ id, ...m });
    if (s.desk.length > KEEP_ACTIVITY) s.desk.splice(0, s.desk.length - KEEP_ACTIVITY);
    return id;
  });
}

// The newest messages first.
export async function deskMessages(limit: number): Promise<DeskRow[]> {
  return (await current()).desk.slice(-limit).reverse().map((m) => ({ ...m }));
}

export async function clearDesk(): Promise<void> {
  await change((s) => {
    s.desk = [];
  });
}
