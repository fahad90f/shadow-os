// SPDX-License-Identifier: GPL-3.0-or-later
// The trade copier: the bot's trades on the paper account, placed on the
// chosen cTrader account (Broker page). After every run of the bot it reads
// the account's alerts it has not handled (lib/alerts.ts): an open becomes a
// market order with the same stop and target distances, a close closes the
// copy. The paper trade's stop, when the trailing stop moves it (lib/trail.ts),
// is moved on the copy too. A session to cTrader is opened only when there
// is something to do.
//
// The size: by default the Risk per trade of the cTrader account's balance
// lost at the stop (the quote currency converted to the account's by
// cTrader's own conversion symbols), else the website's own lots. An order is
// sent at most once: the alert is marked handled before it goes. An open seen
// more than three minutes late is not copied (a later price is another trade).
import { alertBox, type Alert } from "../alerts";
import { getJson, log, withLock } from "../db";
import { displayName } from "../market/types";
import { MOST_RISK_PCT } from "../risksize";
import { CtraderError, type Connect } from "./client";
import { appKeys, type AppKeys } from "./oauth";
import { AccountSession, type Deps } from "./session";
import { loadState, note, saveState, seal, unseal, type Copy, type CtraderState } from "./store";
import type { LightSymbol, SymbolSpec } from "./proto";

export const LATE_OPEN_MS = 3 * 60_000;
const LABEL = "ApexForex";

// The names brokers give the website's markets, besides its own.
const ALIASES: Record<string, string[]> = {
  XAUUSD: ["XAUUSD", "GOLD", "GOLDUSD"],
  XAGUSD: ["XAGUSD", "SILVER", "SILVERUSD"],
  NAS100: ["NAS100", "US100", "USTEC", "NDX100", "NASDAQ100", "USTECH100", "NAS100USD"],
  US30: ["US30", "DJ30", "WS30", "DOW30", "US30USD", "DJI30"],
  USOIL: ["USOIL", "WTI", "XTIUSD", "USOUSD", "OILUSD", "USCRUDE"],
};

const norm = (name: string) => name.toUpperCase().replace(/[^A-Z0-9]/g, "");

// The broker's symbol for a website market: the name set on the Broker page,
// else the same name or a known alias, else one of those with a short
// suffix the broker adds (EURUSD.r, EURUSDm). Null when there is none.
export function matchSymbol(site: string, list: readonly LightSymbol[], override = ""): LightSymbol | null {
  const usable = list.filter((s) => s.enabled);
  if (override.trim()) return usable.find((s) => norm(s.name) === norm(override)) ?? null;
  const names = (ALIASES[site] ?? [site]).map(norm);
  for (const n of names) {
    const exact = usable.find((s) => norm(s.name) === n);
    if (exact) return exact;
  }
  const near = usable
    .filter((s) => names.some((n) => norm(s.name).startsWith(n) && norm(s.name).length - n.length <= 4))
    .sort((a, b) => a.name.length - b.name.length);
  return near[0] ?? null;
}

// An order's volume (in 0.01 of a unit) for 'units', on the symbol's step,
// within its limits; 0 with the reason when it cannot be traded.
export function volumeFor(units: number, spec: SymbolSpec): { volume: number; why: string } {
  if (!(units > 0) || !Number.isFinite(units)) return { volume: 0, why: "the size works out to nothing" };
  const step = spec.stepVolume > 0 ? spec.stepVolume : 1;
  let volume = Math.floor((units * 100) / step + 1e-9) * step;
  if (spec.maxVolume > 0 && volume > spec.maxVolume) volume = Math.floor(spec.maxVolume / step) * step;
  if (volume < spec.minVolume) {
    const lots = spec.lotSize > 0 ? spec.minVolume / spec.lotSize : 0;
    return { volume: 0, why: `the size is below the broker's smallest order (${+lots.toFixed(4)} lot)` };
  }
  return { volume, why: "" };
}

// A distance in price, on the symbol's digits, in 1/100000 of a price unit.
// (The product is cut to 6 decimals first: 3683.96 - 3668.385 is 15.574999…
// in floating point, and is 15.575 on the chart.)
export function relative(distance: number, digits: number): number {
  const d = Math.round(Number((Math.abs(distance) * 10 ** digits).toFixed(6))) / 10 ** digits;
  return Math.round(d * 100000);
}

const roundTo = (x: number, digits: number) => Math.round(Number((x * 10 ** digits).toFixed(6))) / 10 ** digits;

interface PaperStop { id: number; stop: number; takeProfit: number }

// The paper account's open positions (lib/bot.ts keeps the account under "account").
async function paperPositions(): Promise<PaperStop[]> {
  const blob = await getJson<{ account?: { positions?: { id?: unknown; stop?: unknown; take_profit?: unknown }[] } } | null>("account", null);
  return (blob?.account?.positions ?? []).map((p) => ({ id: Number(p.id), stop: Number(p.stop) || 0, takeProfit: Number(p.take_profit) || 0 }));
}

export interface SyncDeps extends Deps { keys?: AppKeys | null; logTo?: (kind: string, text: string) => Promise<void> }

const accountName = (s: CtraderState) => {
  const a = s.accounts.find((x) => x.id === s.accountId);
  return a ? `cTrader ${a.login || a.id}${a.broker ? ` (${a.broker}, ${a.isLive ? "live" : "demo"})` : ""}` : "cTrader";
};

// Opens a session on the chosen account (its tokens refreshed and kept when cTrader asks).
export async function openSession(s: CtraderState, keys: AppKeys, deps: Deps = {}): Promise<AccountSession> {
  const tokens = unseal(s.tokens, keys.clientSecret);
  if (!tokens) throw new Error("The cTrader sign-in is not readable any more: connect cTrader again on the Broker page.");
  const account = s.accounts.find((a) => a.id === s.accountId);
  if (!account) throw new Error("Choose a cTrader account on the Broker page.");
  return AccountSession.open(keys, account, tokens, async (t) => {
    s.tokens = seal(t, keys.clientSecret);
    await saveState(s);
  }, deps);
}

// After a run of the bot: copy what is new. Null when another copier is running.
export async function ctraderSync(deps: SyncDeps = {}): Promise<{ handled: number } | null> {
  const keys = deps.keys === undefined ? appKeys() : deps.keys;
  if (!keys) return { handled: 0 };
  return withLock("ctrader", 45_000, () => syncNow(keys, deps));
}

async function syncNow(keys: AppKeys, deps: SyncDeps): Promise<{ handled: number }> {
  const s = await loadState();
  if (!s.copy || !s.accountId || !s.tokens) return { handled: 0 };
  const now = deps.now ?? Date.now();
  const say = deps.logTo ?? log;
  const { list } = await alertBox();
  const fresh = list.filter((a) => a.id > s.cursor);
  const paper = await paperPositions();
  const moved = s.open.filter((c) => {
    const p = paper.find((x) => x.id === c.ref);
    return p && p.stop > 0 && Math.abs(p.stop - c.paperSl) > 1e-9;
  });
  if (!fresh.length && !moved.length) return { handled: 0 };

  let session: AccountSession;
  try {
    session = await openSession(s, keys, deps);
  } catch (e) {
    // Nothing was sent: the alerts wait for the next run (an open only while it is fresh).
    const text = `${accountName(s)}: ${(e as Error).message}`;
    if (s.activity.at(-1)?.text !== text) {
      note(s, "error", text, now);
      await say("error", text);
    }
    s.lastSync = now;
    await saveState(s);
    return { handled: 0 };
  }
  let handled = 0;
  try {
    let symbols: LightSymbol[] | null = null;
    let trader: Awaited<ReturnType<AccountSession["trader"]>> | null = null;
    for (const a of fresh) {
      s.cursor = a.id;
      await saveState(s); // handled before anything is sent: never twice
      handled++;
      if (a.type === "open") {
        if (now - a.time > LATE_OPEN_MS) {
          const text = `${accountName(s)}: not copied, the ${a.side} ${displayName(a.symbol)} of ${new Date(a.time).toISOString().slice(11, 16)} UTC came too late to copy at its price.`;
          note(s, "info", text, now);
          continue;
        }
        symbols ??= await session.symbols();
        trader ??= await session.trader();
        await copyOpen(session, s, a, symbols, trader, now, say);
      } else if (a.type === "close") {
        await copyClose(session, s, a, now, say);
      } // a "stop": the copies' stops follow the website's below
    }
    for (const c of s.open) {
      const p = paper.find((x) => x.id === c.ref);
      if (!p || !(p.stop > 0) || Math.abs(p.stop - c.paperSl) <= 1e-9) continue;
      const sl = roundTo(p.stop, c.digits);
      c.paperSl = p.stop;
      try {
        await session.amend(c.positionId, sl, c.tp);
        c.sl = sl;
        note(s, "trade", `${accountName(s)}: the stop of the ${c.side} ${displayName(c.symbol)} moved to ${sl} with the website's.`, now);
      } catch (e) {
        const text = `${accountName(s)}: the stop of the ${c.side} ${displayName(c.symbol)} could not be moved to ${sl}: ${(e as Error).message}`;
        note(s, "error", text, now);
        await say("error", text);
      }
    }
  } catch (e) {
    const text = `${accountName(s)}: ${(e as Error).message}`;
    note(s, "error", text, now);
    await say("error", text);
  } finally {
    session.close();
    s.lastSync = now;
    await saveState(s);
  }
  return { handled };
}

async function copyOpen(session: AccountSession, s: CtraderState, a: Alert, symbols: LightSymbol[], trader: { balance: number; depositAssetId: number },
                        now: number, say: (kind: string, text: string) => Promise<void>): Promise<void> {
  const where = accountName(s);
  const what = `${a.side.toUpperCase()} ${displayName(a.symbol)} (${a.model}, ${a.interval})`;
  const skip = async (why: string) => {
    const text = `${where}: ${what} not copied: ${why}.`;
    note(s, "error", text, now);
    await say("error", text);
  };
  const sym = matchSymbol(a.symbol, symbols, s.symbols[a.symbol] ?? "");
  if (!sym) return skip(`this broker has no ${a.symbol} symbol (set its name on the Broker page)`);
  const [spec] = await session.specs([sym.id]);
  if (!spec) return skip(`cTrader sent no details for ${sym.name}`);
  const distance = Math.abs(a.entry - a.sl);
  if (!(distance > 0)) return skip("the trade has no stop");
  let units: number;
  if (s.sizing === "same") {
    units = a.units;
  } else {
    const rate = await session.rate(sym.quoteAssetId, trader.depositAssetId, now);
    const share = (trader.balance * a.riskPct) / 100;
    const money = a.riskFixed ? Math.min(a.riskFixed, (trader.balance * MOST_RISK_PCT) / 100) : share;
    units = money / (distance * rate);
  }
  const { volume, why } = volumeFor(units, spec);
  if (!volume) return skip(why);
  const relSl = relative(distance, spec.digits);
  const relTp = a.tp > 0 ? relative(a.tp - a.entry, spec.digits) : 0;
  if (!(relSl > 0)) return skip("the stop is closer than the broker's price step");
  try {
    const filled = await session.marketOrder({ symbolId: sym.id, side: a.side, volume, relSl, relTp, label: LABEL, comment: `AFB ${a.ref}` });
    const lots = spec.lotSize > 0 ? filled.volume / spec.lotSize : 0;
    const sl = roundTo(a.side === "buy" ? filled.price - relSl / 100000 : filled.price + relSl / 100000, spec.digits);
    const tp = relTp > 0 ? roundTo(a.side === "buy" ? filled.price + relTp / 100000 : filled.price - relTp / 100000, spec.digits) : 0;
    const copy: Copy = {
      ref: a.ref, positionId: filled.positionId, symbol: a.symbol, brokerSymbol: sym.name, symbolId: sym.id, side: a.side,
      volume: filled.volume, lots, entry: filled.price, sl, tp, paperSl: a.sl, digits: spec.digits, openedAt: now,
    };
    s.open.push(copy);
    const text = `${where}: copied ${what}, ${+lots.toFixed(2)} lot ${sym.name} at ${filled.price}, stop ${sl}${tp ? `, target ${tp}` : ""}.`;
    note(s, "trade", text, now);
    await say("trade", text);
  } catch (e) {
    await skip(e instanceof CtraderError ? `cTrader refused it (${e.message})` : (e as Error).message);
  }
}

async function copyClose(session: AccountSession, s: CtraderState, a: Alert, now: number, say: (kind: string, text: string) => Promise<void>): Promise<void> {
  const at = s.open.findIndex((c) => c.ref === a.ref);
  if (at < 0) return; // never copied (or closed by the broker already)
  const c = s.open[at];
  const where = accountName(s);
  try {
    const price = await session.closePosition(c.positionId, c.volume);
    const text = `${where}: closed the ${c.side} ${displayName(c.symbol)} copy${price ? ` at ${price}` : ""} with the website's (${a.reason ?? "closed"}).`;
    note(s, "trade", text, now);
    await say("trade", text);
  } catch (e) {
    // Its stop or target on the broker closed it first, or it was closed by hand.
    const gone = e instanceof CtraderError && /POSITION_NOT_FOUND|NOT_FOUND|ALREADY_CLOSED|POSITION_NOT_OPEN/i.test(e.code);
    const text = gone
      ? `${where}: the ${c.side} ${displayName(c.symbol)} copy was already closed on the broker.`
      : `${where}: the ${c.side} ${displayName(c.symbol)} copy could not be closed: ${(e as Error).message}. Close it in cTrader.`;
    note(s, gone ? "info" : "error", text, now);
    if (!gone) await say("error", text);
  }
  s.open.splice(at, 1);
}

// For the Broker page: the account's balance and currency, and which of the
// website's markets this broker has (by what name).
export async function ctraderCheck(markets: string[], deps: SyncDeps = {}): Promise<{ error: string; matches: Record<string, string> }> {
  const keys = deps.keys === undefined ? appKeys() : deps.keys;
  if (!keys) return { error: "The site has no cTrader application set up (CTRADER_CLIENT_ID and CTRADER_CLIENT_SECRET on the server).", matches: {} };
  const s = await loadState();
  const now = deps.now ?? Date.now();
  let session: AccountSession;
  try {
    session = await openSession(s, keys, deps);
  } catch (e) {
    return { error: (e as Error).message, matches: {} };
  }
  try {
    const [trader, assets, symbols] = await Promise.all([session.trader(), session.assets(), session.symbols()]);
    const account = s.accounts.find((a) => a.id === s.accountId);
    s.info = {
      balance: trader.balance, currency: assets.get(trader.depositAssetId) ?? "", broker: trader.broker || account?.broker || "",
      login: trader.login || account?.login || 0, isLive: account?.isLive ?? false, leverage: trader.leverage, checkedAt: now,
    };
    const matches: Record<string, string> = {};
    for (const m of markets) matches[m] = matchSymbol(m, symbols, s.symbols[m] ?? "")?.name ?? "";
    await saveState(s);
    return { error: "", matches };
  } catch (e) {
    return { error: (e as Error).message, matches: {} };
  } finally {
    session.close();
  }
}

export type { Connect };
