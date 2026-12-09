// SPDX-License-Identifier: GPL-3.0-or-later
// No trades around economic news.
//
// From an hour before a medium or high impact release to an hour after it
// (both times and the impact are settings), no SBT model opens a trade on a
// market the release concerns: a currency pair by its two currencies; gold,
// silver, the gold tokens, the indexes and oil by the dollar; a release for
// "All" currencies (an OPEC meeting) concerns every market. An entry that
// comes in such a window is recorded as not traded and never bought later;
// positions already open are left alone.
//
// The releases come from the public weekly economic calendar that Forex
// Factory publishes as JSON (this week's releases, with their impact). The
// server reads it at most once an hour and keeps the last copy in the
// database, so every server instance uses the same one. When it cannot be
// read, the copy kept is used; with no copy at all there is nothing to hold a
// trade back by, and the pages say so.
import { getJson, setJson } from "./db";
import { displayName } from "./market/types";
import type { NewsSettings } from "./settings";

export interface NewsEvent {
  time: number; // epoch ms
  currency: string; // "USD", "EUR" … or "All"
  impact: "high" | "medium";
  title: string;
}

export interface Calendar {
  read: number; // when it was last read successfully (0: never)
  tried: number; // when the server last asked
  error: string; // why the last try failed, "" when it did not
  events: NewsEvent[]; // medium and high impact, in time order
}

const FEED = "https://nfs.faireconomy.media/ff_calendar_thisweek.json";
const READ_EVERY_MS = 3_600_000; // the calendar asks its readers not to come more often
const RETRY_MS = 600_000; // after a failed try
const TIMEOUT_MS = 8_000;
const KEY = "news:calendar";

// For the tests: a calendar in place of the real one (the tests never ask it).
let testFeed: (() => Promise<unknown>) | null = null;
export function setTestNews(feed: (() => Promise<unknown>) | null): void {
  testFeed = feed;
}

async function readFeed(): Promise<unknown> {
  if (testFeed) return testFeed();
  if (process.env.NODE_ENV === "test") return [];
  const reply = await fetch(process.env.NEWS_CALENDAR_URL?.trim() || FEED, {
    cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { accept: "application/json", "user-agent": "Mozilla/5.0 (compatible; calendar-reader)" },
  });
  if (!reply.ok) throw new Error(`the calendar answered with error ${reply.status}`);
  return JSON.parse(await reply.text());
}

// The calendar's answer as the releases that matter here; null when it is not
// a calendar (an error page, another format).
export function parseCalendar(body: unknown): NewsEvent[] | null {
  if (!Array.isArray(body)) return null;
  const events: NewsEvent[] = [];
  for (const row of body) {
    if (!row || typeof row !== "object") return null;
    const r = row as Record<string, unknown>;
    const impact = String(r.impact ?? "").toLowerCase();
    if (impact !== "high" && impact !== "medium") continue; // low impact, bank holidays
    const time = Date.parse(String(r.date ?? ""));
    const currency = String(r.country ?? "").trim();
    if (!Number.isFinite(time) || !/^[A-Za-z]{3}$/.test(currency)) continue;
    events.push({
      time, impact, currency: currency.toLowerCase() === "all" ? "All" : currency.toUpperCase(),
      title: String(r.title ?? "").replace(/\s+/g, " ").trim().slice(0, 120) || "News",
    });
  }
  return events.sort((a, b) => a.time - b.time);
}

// The calendar as the bot uses it now: read again when an hour has passed
// (ten minutes after a failed try), else the copy kept.
export async function loadCalendar(now = Date.now()): Promise<Calendar> {
  const kept = await getJson<Calendar | null>(KEY, null);
  if (kept && now >= kept.tried && now - kept.tried < (kept.error ? RETRY_MS : READ_EVERY_MS)) return kept;
  let next: Calendar;
  try {
    const events = parseCalendar(await readFeed());
    if (!events) throw new Error("the answer is not a calendar");
    next = { read: now, tried: now, error: "", events };
  } catch (e) {
    const why = e instanceof Error ? (e.name === "TimeoutError" || e.name === "AbortError" ? "it did not answer in time" : e.message) : String(e);
    next = { read: kept?.read ?? 0, tried: now, error: why.slice(0, 160), events: kept?.events ?? [] };
  }
  await setJson(KEY, next);
  return next;
}

// The copy kept, without asking for a new one (the pages).
export async function keptCalendar(): Promise<Calendar> {
  return getJson<Calendar>(KEY, { read: 0, tried: 0, error: "", events: [] });
}

// The currencies whose news concerns a market.
export function currenciesOf(symbol: string): string[] {
  if (symbol === "NAS100" || symbol === "US30" || symbol === "USOIL") return ["USD"];
  // Gold and silver move with the dollar; priced in another currency (XAU/GBP), its news counts too.
  if (/^(XAU|XAG|PAXG)/.test(symbol)) return symbol.endsWith("USD") ? ["USD"] : ["USD", symbol.slice(-3)];
  if (symbol.length === 6) return [symbol.slice(0, 3), symbol.slice(3)];
  return ["USD"];
}

const concerns = (e: NewsEvent, symbol: string, rules: NewsSettings) =>
  (rules.impact === "medium" || e.impact === "high") && (e.currency === "All" || currenciesOf(symbol).includes(e.currency));

// The release that holds a trade on this market back now: the nearest one
// whose window (before it and after it) the time is in. null: none.
export function newsNear(events: NewsEvent[], symbol: string, rules: NewsSettings, now: number): NewsEvent | null {
  if (!rules.enabled) return null;
  let nearest: NewsEvent | null = null;
  for (const e of events) {
    if (!concerns(e, symbol, rules)) continue;
    if (now < e.time - rules.before_minutes * 60_000 || now > e.time + rules.after_minutes * 60_000) continue;
    if (!nearest || Math.abs(e.time - now) < Math.abs(nearest.time - now)) nearest = e;
  }
  return nearest;
}

// When the hold on this market ends: windows that follow on one another count
// as one. 0: no trade is held back now.
export function heldUntil(events: NewsEvent[], symbol: string, rules: NewsSettings, now: number): number {
  if (!rules.enabled) return 0;
  let until = 0;
  for (const e of events) { // in time order
    if (!concerns(e, symbol, rules)) continue;
    const from = e.time - rules.before_minutes * 60_000;
    const to = e.time + rules.after_minutes * 60_000;
    if (to < now || from > Math.max(now, until)) continue;
    until = Math.max(until, to);
  }
  return until;
}

// The next releases that will hold a trade back on any of these markets, with
// the markets each concerns.
export function comingNews(events: NewsEvent[], markets: string[], rules: NewsSettings, now: number, limit = 8): (NewsEvent & { markets: string[] })[] {
  const out: (NewsEvent & { markets: string[] })[] = [];
  for (const e of events) {
    if (e.time + rules.after_minutes * 60_000 < now) continue;
    const hit = markets.filter((m) => concerns(e, m, rules));
    if (hit.length) out.push({ ...e, markets: hit });
    if (out.length >= limit) break;
  }
  return out;
}

const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16);

// "high impact news (USD Non-Farm Employment Change, 13:30 UTC)".
export function newsText(e: NewsEvent): string {
  return `${e.impact} impact news (${e.currency === "All" ? "all currencies" : e.currency} ${e.title}, ${hhmm(e.time)} UTC)`;
}

// Why an entry on a market was not traded.
export function heldText(e: NewsEvent, symbol: string, rules: NewsSettings): string {
  return `Not traded: ${newsText(e)}. No trade on ${displayName(symbol)} from ${rules.before_minutes} min before a release to ${rules.after_minutes} min after it.`;
}
