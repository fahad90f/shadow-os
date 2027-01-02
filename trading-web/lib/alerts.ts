// SPDX-License-Identifier: GPL-3.0-or-later
// Trade alerts: every trade the bot opens or closes on an account is kept as
// an alert (the pair, buy or sell, the size in lots and in units, the entry,
// the stop loss, the take profit, the risk, the break-even and trailing
// setting). The Alerts page lists them, and the MT5 Expert Advisor
// (public/mt5/ApexForexBridge.mq5) reads them from /api/mt5 with the
// account's bridge key, places the same trades on MT5, closes them when the
// website closes them, and moves their stops by the website's break-even and
// trailing rule (lib/trail.ts).
//
// The bridge key is made on the Alerts page and shown once. The database keeps
// only its SHA-256 (and which account it is for), never the key.
import { createHash, randomBytes } from "node:crypto";
import { getJson, setJson } from "./db";

export interface Alert {
  id: number; // in order, per account
  time: number;
  type: "open" | "close" | "stop"; // "stop": an open trade's stop, set by hand on the admin dashboard
  ref: number; // the paper position's id: the open and the close of one trade share it
  symbol: string; // the website's name (XAUUSD, NAS100 …); the EA maps it to the broker's
  side: "buy" | "sell";
  lots: number; // in the website's lots (lib/market/types.ts lotUnits)
  units: number; // the real units (ounces, index units, the pair's first currency): the EA's size
  entry: number;
  sl: number;
  tp: number;
  riskUsd: number; // what the stop loses on the website's paper account
  riskPct: number; // the risk per trade, percent of the account
  riskFixed?: number; // the fixed amount each trade loses, where that is set (for the cTrader copy)
  trailR: number; // at this many R the stop to +this many R (the 1:1 lock), then this many R behind the best price; 0: off
  bePct?: number; // break-even: at this many percent of the way to the target the stop moves to the entry; 0 or missing: off
  model: string; // "SBT Model 7A" …
  interval: string;
  exit?: number; // a close: its price, why, and what it made
  reason?: string; // a "stop": how it is set now (sl, be, trail, auto: lib/trail.ts StopMode); 'sl' is the new stop
  pnl?: number;
}

interface Box { next: number; list: Alert[] }

const ALERTS = "alerts";
const KEEP = 300;

async function box(): Promise<Box> {
  const b = await getJson<Partial<Box> | null>(ALERTS, null);
  const list = Array.isArray(b?.list) ? b!.list : [];
  const next = Math.max(Number(b?.next) || 1, (list.at(-1)?.id ?? 0) + 1);
  return { next, list };
}

// The account's alerts, the oldest first, and the id the next one gets.
export async function alertBox(): Promise<Box> {
  return box();
}

export async function pushAlert(a: Omit<Alert, "id">): Promise<Alert> {
  const b = await box();
  const alert: Alert = { ...a, id: b.next };
  await setJson(ALERTS, { next: b.next + 1, list: [...b.list, alert].slice(-KEEP) });
  return alert;
}

// ---- the bridge key ------------------------------------------------------------------

const KEYS = "alerts:keys"; // shared by every account: { sha256: username }
const MINE = "alerts:key"; // the account's own: { hash, createdAt, hint }

export interface KeyInfo { set: boolean; createdAt: number; hint: string }

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

export async function keyInfo(): Promise<KeyInfo> {
  const k = await getJson<{ hash?: string; createdAt?: number; hint?: string } | null>(MINE, null);
  return k?.hash ? { set: true, createdAt: Number(k.createdAt) || 0, hint: String(k.hint ?? "") } : { set: false, createdAt: 0, hint: "" };
}

// A new key for the signed-in account ('username'), replacing its old one.
// Returned once: only its SHA-256 is kept.
export async function newBridgeKey(username: string, now = Date.now()): Promise<string> {
  const key = randomBytes(32).toString("base64url");
  const hash = sha256(key);
  const old = await getJson<{ hash?: string } | null>(MINE, null);
  const all = await getJson<Record<string, string>>(KEYS, {});
  if (old?.hash) delete all[old.hash];
  all[hash] = username;
  await setJson(KEYS, all);
  await setJson(MINE, { hash, createdAt: now, hint: key.slice(-4) });
  return key;
}

export async function revokeBridgeKey(): Promise<void> {
  const old = await getJson<{ hash?: string } | null>(MINE, null);
  if (!old?.hash) return;
  const all = await getJson<Record<string, string>>(KEYS, {});
  delete all[old.hash];
  await setJson(KEYS, all);
  await setJson(MINE, null);
}

// Every key of an account (it is being deleted).
export async function forgetBridgeKeysOf(username: string): Promise<void> {
  const all = await getJson<Record<string, string>>(KEYS, {});
  let changed = false;
  for (const [hash, user] of Object.entries(all)) if (user === username) { delete all[hash]; changed = true; }
  if (changed) await setJson(KEYS, all);
}

// The account a key is for; null when it is none of this site's.
export async function userOfBridgeKey(key: string): Promise<string | null> {
  if (key.length < 20 || key.length > 200) return null;
  const all = await getJson<Record<string, string>>(KEYS, {});
  const user = all[sha256(key)];
  return typeof user === "string" && user ? user : null;
}

// ---- what the page shows of the EA ---------------------------------------------------

export interface BridgeSeen { lastSeen: number; account: string; server: string; version: string }

const SEEN = "alerts:bridge";
const SEEN_EVERY_MS = 20_000; // written at most this often

export async function bridgeSeen(): Promise<BridgeSeen | null> {
  return getJson<BridgeSeen | null>(SEEN, null);
}

export async function noteBridge(seen: BridgeSeen): Promise<void> {
  const had = await bridgeSeen();
  // A call that does not say which MT5 account keeps the one known.
  const next: BridgeSeen = { ...seen, account: seen.account || had?.account || "", server: seen.server || had?.server || "", version: seen.version || had?.version || "" };
  if (had && next.lastSeen - had.lastSeen < SEEN_EVERY_MS && had.account === next.account && had.server === next.server) return;
  await setJson(SEEN, next);
}

// ---- what the EA reads ---------------------------------------------------------------

// Plain text, one line each, fields split by "|" (MQL5 has no JSON reader):
//   OK|<last id>|<server time ms>
//   A|<id>|<time ms>|<open, close or stop>|<ref>|<symbol>|<buy or sell>|<lots>|<units>|<entry>|<sl>|<tp>|<risk USD>|<risk %>|<trail R>|<model>|<interval>|<exit>|<reason>|<break-even %>
// or ERR|<message>. New fields go at the end: an Expert Advisor made before a
// field existed reads the ones it knows and ignores the rest. The third kind,
// "stop" (an open trade's stop set by hand: <sl> the new stop, <reason> sl, be,
// trail or auto, <trail R> how far behind a trailing one follows), is passed
// over by an Expert Advisor before 1.03.
const field = (v: unknown) => String(v ?? "").replace(/[|\r\n]/g, " ");
const num = (v: number | undefined) => (Number.isFinite(v) ? String(+(v as number).toPrecision(12)) : "0");

export function mt5Text(alerts: readonly Alert[], last: number, now: number): string {
  const lines = [`OK|${last}|${now}`];
  for (const a of alerts) {
    lines.push(["A", a.id, a.time, a.type, a.ref, field(a.symbol), a.side, num(a.lots), num(a.units), num(a.entry), num(a.sl), num(a.tp),
      num(a.riskUsd), num(a.riskPct), num(a.trailR), field(a.model), field(a.interval), num(a.exit), field(a.reason), num(a.bePct)].join("|"));
  }
  return lines.join("\n") + "\n";
}

// A market priced in another currency (XAU/GBP): the account holds the units
// times the dollar rate the trade opened at; the real units are the quantity
// divided by it (kept with its story, lib/bot.ts placeOrder).
export function usdRateOfSetup(setup: string | undefined): number {
  try {
    const r = Number((JSON.parse(setup || "null") as { usdRate?: unknown } | null)?.usdRate);
    return r > 0 ? r : 1;
  } catch {
    return 1;
  }
}
