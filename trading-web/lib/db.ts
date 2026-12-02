// SPDX-License-Identifier: GPL-3.0-or-later
// The site's database: one JSON file, no database server and no outside service.
//
//  - On your computer: data/shadow-trading.json.
//  - DATABASE_FILE=/some/path.json: that file.
//  - On Vercel: /tmp/shadow-trading.json. A serverless function has no disk
//    that lasts: the file lives only as long as the server instance (and each
//    instance has its own), so the paper account, the settings and the log
//    start afresh after it. Fine for testing, which is what it is for.
//
// The store is held in memory and written back after every change, atomically
// (a temporary file renamed over the old one). When another process changed
// the file meanwhile, it is read again first. Every read and write is
// synchronous, so a change can never interleave with another in one process.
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
  locks: Record<string, number>; // name -> held until (ms)
}

const KEEP_ACTIVITY = 2000;
const KEEP_EQUITY = 2000;

const empty = (): Store => ({
  version: 1, kv: {}, activity: [], activityId: 0, equity: [], reviews: {}, desk: [], deskId: 0, locks: {},
});

export function databaseFile(): string {
  const file = (process.env.DATABASE_FILE ?? "").trim();
  if (file) return path.resolve(file);
  if (process.env.VERCEL) return "/tmp/shadow-trading.json";
  return path.join(process.cwd(), "data", "shadow-trading.json");
}

// Whether the data outlives the server instance: never on Vercel, which keeps
// no files between instances.
export function databaseKind(): "file" | "temporary" {
  return process.env.VERCEL ? "temporary" : "file";
}

let cache: { file: string; store: Store; mtimeMs: number; size: number } | null = null;

function stamp(file: string): { mtimeMs: number; size: number } | null {
  try {
    const s = fs.statSync(file);
    return { mtimeMs: s.mtimeMs, size: s.size };
  } catch {
    return null;
  }
}

function load(): Store {
  const file = databaseFile();
  const now = stamp(file);
  if (cache && cache.file === file && (now ? now.mtimeMs === cache.mtimeMs && now.size === cache.size : cache.size < 0))
    return cache.store;
  let store = empty();
  if (now) {
    try {
      const read = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<Store>;
      store = { ...empty(), ...read, version: 1 };
    } catch {
      // A damaged file is kept aside, never thrown away, and the site starts afresh.
      try {
        fs.renameSync(file, `${file}.damaged-${Date.now()}`);
      } catch {
        /* nothing to keep */
      }
    }
  }
  cache = { file, store, mtimeMs: now?.mtimeMs ?? -1, size: now?.size ?? -1 };
  return store;
}

function save(store: Store): void {
  const file = databaseFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(store));
  fs.renameSync(temp, file);
  const now = stamp(file);
  cache = { file, store, mtimeMs: now?.mtimeMs ?? -1, size: now?.size ?? -1 };
}

// Reads and changes the store in one step (nothing else runs in between).
function change<T>(edit: (store: Store) => T): T {
  const store = load();
  const result = edit(store);
  save(store);
  return result;
}

// A deep copy, so a caller changing what it read never changes the store.
const copy = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T));

// ---- small key/value store: settings, the paper account, the bot's state ----

export async function getJson<T>(key: string, fallback: T): Promise<T> {
  const item = load().kv[key];
  return item ? copy(item.value as T) : fallback;
}

export async function setJson(key: string, value: unknown): Promise<void> {
  const stored = copy(value);
  change((s) => {
    s.kv[key] = { value: stored, updated: Date.now() };
  });
}

// The values whose key starts with 'prefix', oldest change first.
export async function listJson<T>(prefix: string): Promise<T[]> {
  return Object.entries(load().kv)
    .filter(([k]) => k.startsWith(prefix))
    .sort((a, b) => a[1].updated - b[1].updated)
    .map(([, v]) => copy(v.value as T));
}

export async function deleteKey(key: string): Promise<void> {
  change((s) => {
    delete s.kv[key];
  });
}

export async function deleteKeys(prefix: string): Promise<void> {
  change((s) => {
    for (const k of Object.keys(s.kv)) if (k.startsWith(prefix)) delete s.kv[k];
  });
}

// ---- one bot run at a time: requests can overlap ------------------------------

export async function withLock<T>(name: string, ms: number, work: () => Promise<T>): Promise<T | null> {
  const got = change((s) => {
    const now = Date.now();
    if ((s.locks[name] ?? 0) >= now) return false; // someone else is running it
    s.locks[name] = now + ms;
    return true;
  });
  if (!got) return null;
  try {
    return await work();
  } finally {
    change((s) => {
      delete s.locks[name];
    });
  }
}

// ---- the activity log ---------------------------------------------------------

export async function log(kind: string, text: string, time = Date.now()): Promise<void> {
  change((s) => {
    s.activity.push({ id: ++s.activityId, time, kind, text });
    if (s.activity.length > KEEP_ACTIVITY) s.activity.splice(0, s.activity.length - KEEP_ACTIVITY);
  });
}

// The newest lines first.
export async function activity(limit = 200): Promise<ActivityRow[]> {
  return load().activity.slice(-limit).reverse().map((a) => ({ ...a }));
}

// ---- the equity curve -------------------------------------------------------------

export async function addEquity(time: number, value: number): Promise<void> {
  change((s) => {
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
  return load().equity.slice(-limit).reverse().map((p) => ({ ...p }));
}

export async function clearEquity(): Promise<void> {
  change((s) => {
    s.equity = [];
  });
}

// ---- the AI team's reviews ------------------------------------------------------

export async function saveReview(setupId: string, time: number, result: unknown): Promise<void> {
  const stored = copy(result);
  change((s) => {
    s.reviews[setupId] = { time, result: stored };
  });
}

export async function loadReview<T>(setupId: string): Promise<T | null> {
  const r = load().reviews[setupId];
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
  return load().desk.slice(-limit).reverse().map((m) => ({ ...m }));
}

export async function clearDesk(): Promise<void> {
  change((s) => {
    s.desk = [];
  });
}
