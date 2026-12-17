// SPDX-License-Identifier: GPL-3.0-or-later
// Trading hours, in Pakistan time (UTC+5 all year, no summer time): no new
// trade on a currency pair (EUR/USD, GBP/USD, USD/CHF ...) from 22:00, and
// none on any market (gold, silver, the indexes, oil too) from 00:00, until
// 05:00. An entry in that time is shown and logged as not traded, like one
// around news, and is never bought later; positions already open keep their
// stop and target. The times are Pakistan's; every other country sees the
// same moments in its own time (17:00, 19:00 and 00:00 UTC).

export interface HoursSettings {
  enabled: boolean;
  currencies_from: string; // "HH:MM" Pakistan time: no new trade on a currency pair from then
  all_from: string; // "HH:MM" Pakistan time: no new trade on any market from then
  until: string; // "HH:MM" Pakistan time: both end then
}

export const HOURS_DEFAULTS: HoursSettings = { enabled: true, currencies_from: "22:00", all_from: "00:00", until: "05:00" };

// Pakistan Standard Time: UTC+5, the same all year.
export const PKT_OFFSET_MINUTES = 300;

const CURRENCIES = ["USD", "EUR", "GBP", "JPY", "CHF", "CAD", "AUD", "NZD"];

// "EURUSD", "USDCHF": two currencies. Gold and silver (XAU, XAG), gold
// tokens, the indexes, oil and crypto are not currency pairs.
export function isCurrencyPair(symbol: string): boolean {
  return symbol.length === 6 && CURRENCIES.includes(symbol.slice(0, 3)) && CURRENCIES.includes(symbol.slice(3));
}

// "22:00" -> 1320 (minutes after midnight); null when it is not a time.
export function minutesOf(hhmm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm ?? "").trim());
  if (!m) return null;
  const h = Number(m[1]), min = Number(m[2]);
  return h < 24 && min < 60 ? h * 60 + min : null;
}

// "5:0" -> "05:00".
export function hhmmOf(minutes: number): string {
  const t = ((minutes % 1440) + 1440) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}

// The same clock time in UTC: "22:00" Pakistan time -> "17:00".
export function utcOf(hhmm: string): string {
  const m = minutesOf(hhmm);
  return m === null ? hhmm : hhmmOf(m - PKT_OFFSET_MINUTES);
}

// The time of day in Pakistan, in minutes after midnight.
export function pakistanMinutes(now: number): number {
  return Math.floor((now + PKT_OFFSET_MINUTES * 60_000) / 60_000) % 1440;
}

// From 'from' to 'until' (minutes), across midnight when 'until' is earlier.
// The same time twice: never.
function within(t: number, from: number, until: number): boolean {
  if (from === until) return false;
  return from < until ? t >= from && t < until : t >= from || t < until;
}

// The clock the hours are read on: the tests set it, so that a run never
// depends on the time of day it happens at.
let testClock: (() => number) | null = null;
export function setTestClock(clock: (() => number) | null): void {
  testClock = clock;
}

// What holds a new trade on 'symbol' back now: the text shown and logged for
// an entry ("Not traded: ..."), or null when the market may trade.
export function hoursHold(symbol: string, rules: HoursSettings | undefined, now = Date.now()): string | null {
  if (!rules?.enabled) return null;
  const until = minutesOf(rules.until);
  if (until === null) return null;
  const t = pakistanMinutes(testClock ? testClock() : now);
  const pairs = minutesOf(rules.currencies_from);
  if (pairs !== null && isCurrencyPair(symbol) && within(t, pairs, until))
    return `Not traded: no new trade on currency pairs from ${rules.currencies_from} to ${rules.until} Pakistan time `
      + `(${utcOf(rules.currencies_from)} – ${utcOf(rules.until)} UTC).`;
  const all = minutesOf(rules.all_from);
  if (all !== null && within(t, all, until))
    return `Not traded: no new trade on any market from ${rules.all_from} to ${rules.until} Pakistan time `
      + `(${utcOf(rules.all_from)} – ${utcOf(rules.until)} UTC).`;
  return null;
}

// When 'symbol' may trade again, while the hours hold it back now (0: not held).
export function hoursUntil(symbol: string, rules: HoursSettings | undefined, now = Date.now()): number {
  const at = testClock ? testClock() : now;
  if (!hoursHold(symbol, rules, at)) return 0;
  const until = minutesOf(rules!.until)!;
  const t = pakistanMinutes(at);
  const ahead = ((until - t) % 1440 + 1440) % 1440;
  return Math.floor(at / 60_000) * 60_000 + ahead * 60_000;
}
