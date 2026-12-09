// SPDX-License-Identifier: GPL-3.0-or-later
// The timer that runs the bot with no page open.
//
// A site on Vercel does nothing by itself: a function runs only when a
// request comes in. While a page of the app is open, the page asks every few
// seconds and the bot runs with it. With every page closed, something outside
// has to ask: a timer service (cron-job.org, Vercel's own scheduler on the
// Pro plan) that opens /api/tick once a minute.
//
// Who may call it:
//  - a timer key: the address ends in ?key=<key>. The repository holds only
//    the key's SHA-256 (lib/timer-keys.ts), never the key, so a new site needs
//    no setting for it: scripts/timer-key.mjs makes a key and its address;
//  - CRON_SECRET, when it is set in the server's environment: as
//    "Authorization: Bearer <secret>" (what Vercel's scheduler sends) or
//    ?secret=<secret>;
//  - anyone, on a site with neither a password nor any of the two (your own
//    computer).
// A call does one thing: it runs the bot now, as an open page does.
import { createHash, timingSafeEqual } from "node:crypto";
import { getJson, setJson } from "./db";
import { TIMER_KEY_HASHES } from "./timer-keys";

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest();

// The same length whatever is compared, so the time taken says nothing.
function same(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

export function keyAccepted(key: string, hashes: readonly string[] = TIMER_KEY_HASHES): boolean {
  if (key.length < 20 || key.length > 200) return false; // a key is 43 characters
  const given = sha256(key);
  let found = false;
  for (const hash of hashes) {
    if (/^[0-9a-f]{64}$/.test(hash) && same(given, Buffer.from(hash, "hex"))) found = true;
  }
  return found;
}

export interface Caller { allowed: boolean; why: string }

// May this request run the bot?
export function timerCaller(req: Request, env: Record<string, string | undefined> = process.env, hashes: readonly string[] = TIMER_KEY_HASHES): Caller {
  const url = new URL(req.url);
  const secret = (env.CRON_SECRET ?? "").trim();
  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1]?.trim() ?? "";
  const given = [bearer, url.searchParams.get("secret") ?? "", url.searchParams.get("key") ?? ""].filter((g) => g.length > 0);
  for (const g of given) {
    if (secret && same(sha256(g), sha256(secret))) return { allowed: true, why: "" };
    if (keyAccepted(g, hashes)) return { allowed: true, why: "" };
  }
  if (given.length) return { allowed: false, why: "This key is not one of this site's." };
  // A site with no password or secret at all (your computer): anyone may.
  const locked = ["APP_PASSWORD", "ADMIN_PASSWORD", "SESSION_SECRET", "SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY"].some((n) => (env[n] ?? "").trim());
  if (!secret && !locked) return { allowed: true, why: "" };
  return { allowed: false, why: "The timer's address needs its key: /api/tick?key=… (see the README), or the CRON_SECRET." };
}

// ---- what the pages show ------------------------------------------------------------------

export interface TimerSeen {
  last: number; // the newest call (0: no timer has called yet)
  before: number; // the one before it
  first: number; // the first of this run of calls (it starts again after a pause)
  calls: number; // in this run
}

const KEY = "bot:timer";
// Calls further apart than this are not one run (the timer was paused, or
// switched off after errors).
const RUN_GAP_MS = 10 * 60_000;
// The pages say the timer stopped when its last call is this old. More than
// the longest time between two saves of the database, so that a server
// instance that has just started (and knows only what was saved) is not
// taken for a stopped timer.
export const TIMER_STOPPED_MS = 90 * 60_000;

export async function noteTimerCall(now = Date.now()): Promise<TimerSeen> {
  const seen = await timerSeen();
  const next: TimerSeen = seen.last > 0 && now - seen.last <= RUN_GAP_MS
    ? { last: now, before: seen.last, first: seen.first || seen.last, calls: seen.calls + 1 }
    : { last: now, before: 0, first: now, calls: 1 };
  await setJson(KEY, next);
  return next;
}

export async function timerSeen(): Promise<TimerSeen> {
  const kept = await getJson<Partial<TimerSeen> | null>(KEY, null);
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
  return { last: n(kept?.last), before: n(kept?.before), first: n(kept?.first), calls: n(kept?.calls) };
}

export interface TimerView {
  last: number;
  everySeconds: number; // between the two newest calls (0: not known yet)
  since: number; // calling without a pause since then
  state: "never" | "running" | "late" | "stopped";
}

// 'running': it called in the last three minutes; 'late': not for a while
// (a slow timer, or this server instance has only just started); 'stopped':
// not for an hour and a half.
export function timerView(seen: TimerSeen, now: number): TimerView {
  const age = now - seen.last;
  const state = seen.last <= 0 ? "never" : age <= 3 * 60_000 ? "running" : age <= TIMER_STOPPED_MS ? "late" : "stopped";
  return {
    last: seen.last, since: seen.first, state,
    everySeconds: seen.before > 0 ? Math.round((seen.last - seen.before) / 1000) : 0,
  };
}
