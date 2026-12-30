// SPDX-License-Identifier: GPL-3.0-or-later
// Capital.com on the admin dashboard (Settings, Prices): connecting its key,
// checking it, and moving the whole site to its prices or back. The connection
// is one for all accounts (lib/capitalrow.ts), its prices are read by
// lib/market/capital.ts.
//
// Nothing changes by connecting: the site goes over when it is switched on, and
// then every account at once, charts, setups and trades. Its strategy starts
// anew there (the state of a market belongs to its price service, marketKey()),
// so nothing made on the other candles is traded; open trades go on.
import { botAccounts } from "./accounts";
import { loadAccount } from "./bot";
import { capitalRow, loginOf, saveCapital, sealLogin, type CapitalRow } from "./capitalrow";
import { asUser, log } from "./db";
import { capitalClient, findMarkets, tryCandles, type CapitalClient, type CapitalLogin } from "./market/capital";
import { displayName, MarketError, oandaToken, otherSource } from "./market";
import { OANDA_MARKETS } from "./market/oanda";
import { secretboxReady } from "./secretbox";
import { loadSettings } from "./settings";

export interface CapitalView {
  connected: boolean;
  on: boolean;
  account: "demo" | "live";
  checkedAt: number;
  error: string;
  other: string; // the price service the site reads while this one is off
  markets: { symbol: string; name: string; epic: string }[];
  missing: { symbol: string; name: string; why: string; watched: string[] }[]; // 'watched': the accounts that trade it
}

const said = (e: unknown) => (e instanceof MarketError ? e.message : `Something went wrong: ${(e as Error).message}`);

export async function capitalView(): Promise<CapitalView> {
  const row = await capitalRow();
  const watched = new Map<string, string[]>();
  if (row.missing.length) for (const user of await botAccounts()) {
    const s = await asUser(user, loadSettings);
    for (const m of s.watchlist[s.source] ?? []) watched.set(m, [...(watched.get(m) ?? []), user]);
  }
  return {
    connected: !!row.sealed, on: row.on, account: row.account, checkedAt: row.checkedAt, error: row.error, other: otherSource().label.replace(/ \(.*/, ""),
    markets: Object.entries(row.epics).map(([symbol, epic]) => ({ symbol, name: displayName(symbol), epic })),
    missing: row.missing.map((m) => ({ ...m, name: displayName(m.symbol), watched: watched.get(m.symbol) ?? [] })),
  };
}

const FAR = 0.03; // a price this far from OANDA's: another instrument under the same name

// What a login gives: the site's markets it has, and whether their candles can be read.
async function look(client: CapitalClient): Promise<Pick<CapitalRow, "epics" | "missing">> {
  const found = await findMarkets(client, OANDA_MARKETS);
  if (!found.length) throw new MarketError("Capital.com shows none of the site's markets to this login.");
  const wrong = await tryCandles(client, (found.find((f) => f.symbol === "EURUSD") ?? found[0]).epic);
  if (wrong) throw new MarketError(wrong);
  const other = oandaToken() ? otherSource() : null;
  const epics: Record<string, string> = {}, why: Record<string, string> = {};
  await Promise.all(found.map(async (f) => {
    const there = other ? await other.ticker(f.symbol).then((t) => t.price, () => 0) : 0;
    if (there > 0 && Math.abs(f.price / there - 1) > FAR) why[f.symbol] = `its price there is another one (${f.price}, OANDA ${there})`;
  }));
  for (const f of found) if (!why[f.symbol]) epics[f.symbol] = f.epic;
  return { epics, missing: OANDA_MARKETS.filter((s) => !epics[s]).map((symbol) => ({ symbol, why: why[symbol] ?? "not offered there" })) };
}

/** Connect a key: the login is tried first, on the demo server and then on the live one, and kept only when its prices can be read. "" when done. */
export async function connectCapital(given: { login?: unknown; key?: unknown; password?: unknown }, now = Date.now()): Promise<string> {
  const login = String(given.login ?? "").trim(), key = String(given.key ?? "").trim(), password = String(given.password ?? "").replace(/[\r\n]+$/, "");
  if (!login || !key || !password) return "Fill in all three: the login e-mail, the API key and its custom password.";
  if (login.length > 200 || key.length > 200 || password.length > 200 || /[^\x21-\x7e]/.test(key)) return "That does not look like a Capital.com API key.";
  if (!secretboxReady()) return "The server has no SESSION_SECRET, so the login cannot be kept safely.";
  let refused: MarketError | null = null;
  for (const account of ["demo", "live"] as const) {
    const as: CapitalLogin = { login, key, password, account };
    const client = capitalClient(as);
    try {
      await client.signIn();
    } catch (e) {
      if (!(e instanceof MarketError) || e.code !== "token") return said(e);
      // (Which of the two is wrong: the server that knows the key says it.)
      if (!refused || /know this API key/.test(refused.message)) refused = e;
      continue;
    }
    try {
      const got = await look(client);
      await saveCapital({ ...(await capitalRow()), ...got, sealed: sealLogin(as), account, connectedAt: now, checkedAt: now, error: "" });
      return "";
    } catch (e) {
      return said(e);
    }
  }
  return refused?.message ?? "Capital.com refused the sign-in.";
}

/** Sign in again and look at every market again. "" when all is well. */
export async function checkCapital(now = Date.now()): Promise<string> {
  const row = await capitalRow();
  if (!row.sealed) return "Capital.com is not connected.";
  const login = loginOf(row);
  let error = "Its login cannot be read any more: connect it again.";
  if (login) {
    try {
      const got = await look(capitalClient(login));
      const lost = row.on ? await tradesOn(got.missing.map((m) => m.symbol)) : "";
      // (While it is in use a market with an open trade stays, whatever this look says.)
      await saveCapital({ ...(await capitalRow()), ...(lost ? {} : got), checkedAt: now, error: "" });
      return lost ? `Capital.com did not show every market just now: ${lost}. Check again in a moment.` : "";
    } catch (e) {
      error = said(e);
    }
  }
  await saveCapital({ ...(await capitalRow()), checkedAt: now, error });
  return error;
}

// The open trades on these markets, in words; "": none.
async function tradesOn(symbols: string[]): Promise<string> {
  const open: string[] = [];
  if (symbols.length) for (const user of await botAccounts()) {
    const held = await asUser(user, async () => (await loadAccount(await loadSettings())).account.positions());
    open.push(...held.filter((p) => symbols.includes(p.symbol)).map((p) => `${user} has an open trade on ${displayName(p.symbol)}`));
  }
  return open.join(", ");
}

/** The whole site on Capital.com's prices, or back. "" when done. */
export async function switchCapital(on: boolean): Promise<string> {
  const before = await capitalRow();
  if (before.on === on) return "";
  if (on) {
    const wrong = await checkCapital();
    if (wrong) return wrong;
    const held = await tradesOn((await capitalRow()).missing.map((m) => m.symbol));
    if (held) return `Not switched: Capital.com does not have every market in use (${held}). Switch when that trade is closed.`;
  }
  await saveCapital({ ...(await capitalRow()), on });
  const now = on ? "Capital.com" : otherSource().label;
  for (const user of await botAccounts())
    await asUser(user, () => log("info", `The prices come from ${now} from now on. The history of every market is read again there: nothing made on the other candles is traded; open trades go on.`));
  return "";
}

export async function disconnectCapital(): Promise<string> {
  if ((await capitalRow()).on) return "The site reads its prices there: switch it off first.";
  await saveCapital({ on: false, sealed: "", account: "demo", epics: {}, missing: [], connectedAt: 0, checkedAt: 0, error: "" });
  return "";
}
