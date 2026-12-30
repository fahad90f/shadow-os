// SPDX-License-Identifier: GPL-3.0-or-later
// What the site keeps about Capital.com, for every account together (one row of
// the database): the login, sealed (lib/secretbox.ts), the markets found with
// it, and whether the site takes its prices there. lib/market reads it from the
// server's memory, where it is put here; every reading of an account's settings
// (lib/settings.ts) sees to it that it is there.
import { asUser, getJson, saveNow, setJson } from "./db";
import { capitalOn, useCapital, type CapitalLogin } from "./market/capital";
import { open, seal } from "./secretbox";

export interface CapitalRow {
  on: boolean;
  sealed: string; // the login as JSON; "": not connected
  account: "demo" | "live";
  epics: Record<string, string>; // the site's markets by Capital.com's names, those it has
  missing: { symbol: string; why: string }[]; // those it has not
  connectedAt: number;
  checkedAt: number;
  error: string; // what the last check met
}

const ROW = "capital", PURPOSE = "capital-login";
const NONE: CapitalRow = { on: false, sealed: "", account: "demo", epics: {}, missing: [], connectedAt: 0, checkedAt: 0, error: "" };
const AGAIN_MS = 10_000;
const memory = ((globalThis as { __capitalRow?: { at: number } }).__capitalRow ??= { at: 0 });

export async function capitalRow(): Promise<CapitalRow> {
  return { ...NONE, ...(await asUser("", () => getJson<Partial<CapitalRow> | null>(ROW, null))) };
}

export function loginOf(row: CapitalRow): CapitalLogin | null {
  const text = row.sealed ? open(row.sealed, PURPOSE) : null;
  return text ? { ...(JSON.parse(text) as Omit<CapitalLogin, "account">), account: row.account } : null;
}
export const sealLogin = ({ login, key, password }: CapitalLogin): string => seal(JSON.stringify({ login, key, password }), PURPOSE);

function put(row: CapitalRow): void {
  const login = row.on ? loginOf(row) : null;
  // Switched on and not readable (another SESSION_SECRET): no prices, and said so. Never another service's in its place.
  useCapital({ on: row.on, login, epics: row.epics, why: row.on && !login ? "Capital.com's login cannot be read any more: connect it again (admin dashboard, Settings, Prices)." : "" });
  memory.at = Date.now();
}

export async function saveCapital(row: CapitalRow): Promise<void> {
  await asUser("", () => setJson(ROW, row));
  await saveNow();
  put(row);
}

/** The server knows whether the site reads Capital.com (as of a few seconds ago). */
export async function readyCapital(): Promise<void> {
  if (memory.at && Math.abs(Date.now() - memory.at) < AGAIN_MS) return;
  try {
    put(await capitalRow());
  } catch (e) {
    if (!memory.at) throw e; // not known yet: no account may be read as if it were off
    memory.at = Date.now();
  }
}

/** Tests: as a new server. */
export function forgetCapitalRow(): void {
  memory.at = 0;
  if (capitalOn()) useCapital({ on: false, login: null, epics: {} });
}
