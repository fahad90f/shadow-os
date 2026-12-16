// SPDX-License-Identifier: GPL-3.0-or-later
// What the site keeps of an account's cTrader connection (key "ctrader", one
// per signed-in account): its tokens, encrypted with a key made from the
// server's CTRADER_CLIENT_SECRET (AES-256-GCM), so the database alone cannot
// trade; the cTrader accounts it may use and the one chosen; whether the
// bot's trades are copied there; and the copies that are open.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { getJson, setJson } from "../db";
import type { CtidAccount } from "./proto";
import type { Tokens } from "./oauth";

export type Sizing = "risk" | "same";

// A trade of the bot copied to cTrader: the paper position it copies (the
// alert's ref) and the broker's position.
export interface Copy {
  ref: number;
  positionId: number;
  symbol: string; // the website's
  brokerSymbol: string;
  symbolId: number;
  side: "buy" | "sell";
  volume: number; // in 0.01 of a unit, as cTrader counts it
  lots: number;
  entry: number;
  sl: number; // the copy's stop and target on the broker
  tp: number;
  paperSl: number; // the paper trade's stop last copied (the trailing stop moves it)
  digits: number; // the broker symbol's price digits
  openedAt: number;
}

export interface Activity { time: number; kind: "trade" | "error" | "info"; text: string }

export interface AccountInfo { balance: number; currency: string; broker: string; login: number; isLive: boolean; leverage: number; checkedAt: number }

export interface CtraderState {
  tokens: string; // encrypted Tokens ("" when not connected)
  connectedAt: number;
  accounts: CtidAccount[];
  accountId: number; // the chosen one (0: none)
  copy: boolean; // place the bot's trades on it
  sizing: Sizing; // "risk": the Risk per trade of the cTrader balance; "same": the website's lots
  symbols: Record<string, string>; // the website's symbol -> the broker's name, where the automatic match is not wanted
  cursor: number; // the last alert handled (lib/alerts.ts)
  open: Copy[];
  activity: Activity[];
  info: AccountInfo | null;
  lastSync: number;
}

export function emptyState(): CtraderState {
  return { tokens: "", connectedAt: 0, accounts: [], accountId: 0, copy: false, sizing: "risk", symbols: {}, cursor: 0, open: [], activity: [], info: null, lastSync: 0 };
}

const KEY = "ctrader";
const KEEP_ACTIVITY = 60;

export async function loadState(): Promise<CtraderState> {
  const s = await getJson<Partial<CtraderState> | null>(KEY, null);
  return { ...emptyState(), ...(s ?? {}) };
}

export async function saveState(s: CtraderState): Promise<void> {
  if (s.activity.length > KEEP_ACTIVITY) s.activity = s.activity.slice(-KEEP_ACTIVITY);
  await setJson(KEY, s);
}

export function note(s: CtraderState, kind: Activity["kind"], text: string, time = Date.now()): void {
  s.activity.push({ time, kind, text });
}

// ---- the tokens, sealed ------------------------------------------------------------

function sealKey(secret: string): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, "apex-forex-ctrader", "tokens v1", 32));
}

export function seal(tokens: Tokens, secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", sealKey(secret), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(tokens), "utf8"), cipher.final()]);
  return `v1:${Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url")}`;
}

// The tokens, or null when they cannot be read (none, or sealed with another secret).
export function unseal(sealed: string, secret: string): Tokens | null {
  if (!sealed.startsWith("v1:")) return null;
  try {
    const raw = Buffer.from(sealed.slice(3), "base64url");
    const decipher = createDecipheriv("aes-256-gcm", sealKey(secret), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    const text = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
    const t = JSON.parse(text) as Tokens;
    return t.accessToken && t.refreshToken ? t : null;
  } catch {
    return null;
  }
}
