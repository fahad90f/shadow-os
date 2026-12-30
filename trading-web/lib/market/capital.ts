// SPDX-License-Identifier: GPL-3.0-or-later
// Capital.com's candles and prices, over its REST API: gold, silver, the
// dollar pairs, the US indices and US oil, as its own charts show them (Bid).
// The site only reads: it signs in and asks for prices, it never sends an order.
//
// A key is made on capital.com (Settings, API integrations) and has a password
// of its own; with the account's e-mail they are typed on the admin dashboard
// and kept sealed (lib/capitalrow.ts). This file knows them in memory only.
//
// What the API does, and what follows from it here:
//   - It lists a candle that has just ended before its last prices are in.
//     Measured on 78,000 candles (publicly, on twelve markets), the Bid prices
//     of a candle of up to 30 minutes were final 15 seconds after its end in
//     every case, and those of an hour and more after 60 seconds. Until then
//     (settleMs) the candle is given as one still forming, never as a closed
//     one: the strategy decides on closed candles, and must not read one that
//     is still about to change.
//   - A request gives at most 1,000 candles, and a user may make 10 a second.
//     So the candles are kept in this server's memory, for every account and
//     page together, and only the newest are asked for again.
//   - It has no 3-minute and no 2-hour candles: they are built here.
import { builtCandles, cleanCandles, intervalMs, MarketError, type Candle, type MarketSource, type Ticker } from "./types";

export interface CapitalLogin { login: string; key: string; password: string; account: "demo" | "live" }

const HOSTS = { live: "https://api-capital.backend-capital.com", demo: "https://demo-api-capital.backend-capital.com" };

// The site's markets by Capital.com's own names ("epics"). Which of them an
// account really has is looked up when it is connected (findMarkets()).
export const CAPITAL_EPICS: Record<string, string> = {
  XAUUSD: "GOLD", XAGUSD: "SILVER", EURUSD: "EURUSD", GBPUSD: "GBPUSD", AUDUSD: "AUDUSD", NZDUSD: "NZDUSD",
  USDJPY: "USDJPY", USDCHF: "USDCHF", USDCAD: "USDCAD", NAS100: "US100", US30: "US30", USOIL: "OIL_CRUDE",
};

const RESOLUTION: Record<string, string> = { "1m": "MINUTE", "5m": "MINUTE_5", "15m": "MINUTE_15", "30m": "MINUTE_30", "1h": "HOUR", "4h": "HOUR_4", "1d": "DAY" };
const BUILT: Record<string, { from: string; factor: number }> = { "3m": { from: "1m", factor: 3 }, "2h": { from: "1h", factor: 2 } };

const PAGE = 1000; // candles a request gives at most
const FRESH_MS = 4000; // the newest candles are asked for again after this long (or when one has become final)
const QUOTE_MS = 1500; // and the prices now
const MOST = 30_000; // candles kept of a market and timeframe
const MOST_ALL = 800_000; // and of all together (about 150 MB)
const REFUSED_MS = 10 * 60_000; // a wrong key or password is not tried again and again
const TIMEOUT_MS = 15_000;

/** How long after a candle's end its prices can still change. */
export function settleMs(interval: string): number {
  return intervalMs(interval) >= 3_600_000 ? 61_000 : 16_000;
}

interface Quote { bid: number; high: number; low: number; change: number; open: boolean; at: number }
interface Kept {
  epic: string; interval: string; step: number; settle: number;
  rows: Candle[]; // oldest first; 'closed' once its prices are final
  readAt: number; // when the newest were asked for
  more: boolean; // older ones may be had
  used: number;
  reading: Promise<void> | null;
  paging: Promise<void> | null;
}
interface World {
  on: boolean;
  login: CapitalLogin | null;
  why: string; // why there is no login although it is on
  epics: Record<string, string>;
  client: CapitalClient | null;
  kept: Map<string, Kept>;
  quotes: Map<string, Quote>; quotesAt: number; quoteError: Error | null; quoting: Promise<void> | null;
  turns: Map<string, number[]>;
  pace: number; // tests: 1 is real time
}
const nothing = (): World => ({ on: false, login: null, why: "", epics: {}, client: null, kept: new Map(), quotes: new Map(), quotesAt: 0, quoteError: null, quoting: null, turns: new Map(), pace: 1 });
// One for the whole server process (the pages and the scheduler can be separate bundles of it).
const world: World = ((globalThis as { __capital?: World }).__capital ??= nothing());

export const capitalOn = (): boolean => world.on;

/** What lib/capitalrow.ts read: whether the site takes its prices here, with which login, and the markets found. */
export function useCapital(next: { on: boolean; login: CapitalLogin | null; epics: Record<string, string>; why?: string }): void {
  const same = JSON.stringify(world.login) === JSON.stringify(next.login);
  world.on = next.on;
  world.why = next.why ?? "";
  world.epics = { ...next.epics };
  if (!same) {
    world.login = next.login;
    world.client = next.login ? capitalClient(next.login) : null;
  }
  if (!same || !next.on) {
    world.kept.clear();
    world.quotes = new Map();
    world.quotesAt = 0;
    world.quoteError = null;
  }
}

/** Tests: as a new server. 'pace' under 1 shortens the waits between requests. */
export function forgetCapital(pace = 1): void {
  Object.assign(world, nothing(), { pace });
}

// ---- asking Capital.com ----------------------------------------------------------

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms * world.pace));

// At most so many requests in so long: Capital.com allows a user 10 a second of
// each kind, and one sign-in a second.
const LIMIT: Record<string, [number, number]> = { session: [1, 1100] };
async function turn(kind: string): Promise<void> {
  const [many, per] = LIMIT[kind] ?? [9, 1100];
  const list = world.turns.get(kind) ?? [];
  const now = Date.now();
  const at = list.length < many ? now : Math.max(now, list[0] + per * world.pace);
  list.push(at);
  if (list.length > many) list.shift();
  world.turns.set(kind, list);
  if (at > now) await new Promise<void>((done) => setTimeout(done, at - now));
}

async function send(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw new MarketError(`Capital.com could not be reached: ${(e as Error).message}`, "network");
  }
}
const codeOf = async (reply: Response): Promise<string> => String(((await reply.json().catch(() => ({}))) as { errorCode?: unknown } | null)?.errorCode ?? "").slice(0, 80);

export interface CapitalClient {
  signIn(): Promise<void>;
  // 'began': when the request was sent; what it says about a candle is as of then.
  get(kind: string, path: string, query: Record<string, string>): Promise<{ body: unknown; began: number }>;
}

export function capitalClient(login: CapitalLogin): CapitalClient {
  const base = `${HOSTS[login.account]}/api/v1`;
  interface Session { cst: string; token: string }
  let session: Session | null = null;
  let signing: Promise<Session> | null = null;
  let refused: { until: number; error: MarketError } | null = null;

  async function enter(): Promise<Session> {
    if (refused && Date.now() < refused.until) throw refused.error;
    await turn("session");
    const reply = await send(`${base}/session`, {
      method: "POST", headers: { "X-CAP-API-KEY": login.key, "Content-Type": "application/json" },
      body: JSON.stringify({ identifier: login.login, password: login.password, encryptedPassword: false }),
    });
    const cst = reply.headers.get("cst"), token = reply.headers.get("x-security-token");
    if (reply.ok && cst && token) {
      reply.body?.cancel().catch(() => undefined); // (the account's figures: not needed, not kept)
      refused = null;
      return { cst, token };
    }
    const code = await codeOf(reply);
    const wrong = code === "error.invalid.api.key" ? "Capital.com does not know this API key. It may have been deleted, paused or expired: make a new one."
      : code === "error.invalid.details" ? "Capital.com did not accept the login e-mail or the key's custom password."
      : reply.status === 429 ? "Capital.com says there were too many sign-ins; try again in a minute."
      : `Capital.com refused the sign-in (error ${reply.status}${code ? `, ${code}` : ""}).`;
    const bad = reply.status === 400 || reply.status === 401 || reply.status === 403;
    const error = new MarketError(wrong, bad ? "token" : "service");
    refused = { until: Date.now() + (bad ? REFUSED_MS : reply.status === 429 ? 60_000 : 5000), error };
    throw error;
  }
  const entered = async (): Promise<Session> => session ?? (signing ??= enter().then((s) => (session = s)).finally(() => { signing = null; }));

  return {
    async signIn() { await entered(); },
    async get(kind, path, query) {
      let renewed = false;
      for (let tries = 0; ;) {
        const s = await entered();
        await turn(kind);
        const began = Date.now();
        const reply = await send(`${base}${path}?${new URLSearchParams(query)}`, { headers: { CST: s.cst, "X-SECURITY-TOKEN": s.token } });
        if (reply.ok) return { body: await reply.json().catch(() => null), began };
        const code = await codeOf(reply);
        // A session ends ten minutes after its last use: a new one, once.
        if (!renewed && (reply.status === 401 || /session|security/.test(code))) {
          renewed = true;
          if (session === s) session = null;
          continue;
        }
        if (reply.status === 429 && tries++ < 2) { await pause(1000 * tries); continue; }
        if (code === "error.prices.not-found") return { body: { prices: [] }, began }; // none in that time
        if (/not-found/.test(code)) throw new MarketError("Capital.com does not have this market.", "unlisted");
        throw new MarketError(`Capital.com answered with error ${reply.status}${code ? ` (${code})` : ""}.`, reply.status === 401 ? "token" : "service");
      }
    },
  };
}

// ---- reading its answers ------------------------------------------------------------

interface Side { bid?: number | null }
interface PriceRow { snapshotTimeUTC?: string; openPrice?: Side; highPrice?: Side; lowPrice?: Side; closePrice?: Side; lastTradedVolume?: number }

/** The candles of an answer by their Bid prices; closed: ended so long before 'began' that they are final. */
export function parseCapitalCandles(body: unknown, step: number, settle: number, began: number): Candle[] {
  const rows = (body as { prices?: PriceRow[] } | null)?.prices;
  if (!Array.isArray(rows)) throw new MarketError("Capital.com gave an answer the site does not understand.");
  const out: Candle[] = [];
  for (const r of rows) {
    const openTime = Date.parse(`${String(r.snapshotTimeUTC ?? "").replace(/Z$/, "")}Z`);
    const open = Number(r.openPrice?.bid ?? NaN), high = Number(r.highPrice?.bid ?? NaN), low = Number(r.lowPrice?.bid ?? NaN), close = Number(r.closePrice?.bid ?? NaN);
    if (![openTime, open, high, low, close].every(Number.isFinite)) continue; // a malformed row is left out
    out.push({ openTime, open, high, low, close, volume: Number(r.lastTradedVolume) || 0, closed: began >= openTime + step + settle });
  }
  return cleanCandles(out.sort((a, b) => a.openTime - b.openTime));
}

const stampOf = (ms: number) => new Date(ms).toISOString().slice(0, 19);

// Up to 'max' candles, the newest; with 'before', those that started before it.
// (Only an end is given: with a start as well, a window of 1,000 is refused.)
async function readCandles(client: CapitalClient, epic: string, interval: string, max: number, before = 0): Promise<{ rows: Candle[]; began: number }> {
  const query: Record<string, string> = { resolution: RESOLUTION[interval], max: String(Math.max(1, Math.min(PAGE, max))) };
  if (before) query.to = stampOf(before - 1000);
  const { body, began } = await client.get("prices", `/prices/${encodeURIComponent(epic)}`, query);
  const rows = parseCapitalCandles(body, intervalMs(interval), settleMs(interval), began);
  return { rows: before ? rows.filter((c) => c.openTime < before) : rows, began };
}

interface Detail { instrument?: { epic?: string; name?: string; symbol?: string; currency?: string }; snapshot?: { marketStatus?: string; bid?: number | null; high?: number | null; low?: number | null; percentageChange?: number | null } }
async function readDetails(client: CapitalClient, epics: string[]): Promise<{ list: Detail[]; began: number }> {
  const { body, began } = await client.get("markets", "/markets", { epics: epics.join(",") });
  const list = (body as { marketDetails?: Detail[] } | null)?.marketDetails;
  if (!Array.isArray(list)) throw new MarketError("Capital.com gave an answer the site does not understand.");
  return { list, began };
}

// ---- the candles kept ---------------------------------------------------------------

function keptOf(epic: string, interval: string): Kept {
  const id = `${epic}|${interval}`;
  let k = world.kept.get(id);
  if (!k) {
    let all = 0;
    for (const x of world.kept.values()) all += x.rows.length;
    for (const [key, x] of [...world.kept].sort((a, b) => a[1].used - b[1].used)) {
      if (all <= MOST_ALL) break;
      world.kept.delete(key);
      all -= x.rows.length;
    }
    world.kept.set(id, k = { epic, interval, step: intervalMs(interval), settle: settleMs(interval), rows: [], readAt: 0, more: true, used: 0, reading: null, paging: null });
  }
  k.used = Date.now();
  return k;
}

// Whether what was read last still stands: a moment ago, and no candle has become final since.
function fresh(k: Kept, now: number): boolean {
  if (!k.readAt || now < k.readAt || now - k.readAt >= FRESH_MS) return false;
  const final = Math.floor((now - k.settle) / k.step) * k.step + k.settle; // the newest moment a candle became final
  return k.readAt >= final;
}

// The newest candles joined to those kept: the later reading counts.
function join(k: Kept, got: Candle[], began: number): void {
  if (!got.length) return;
  const last = k.rows[k.rows.length - 1];
  if (!last || got[0].openTime > last.openTime) { // the first ones, or some are missing in between: from here on anew
    k.rows = got;
    k.more = true;
    return;
  }
  let i = k.rows.length;
  while (i > 0 && k.rows[i - 1].openTime >= got[0].openTime) i--;
  const listed = new Set(got.map((c) => c.openTime));
  // (One read before and not listed now, which happens for a moment: as it was read.)
  const lost = k.rows.splice(i).filter((c) => !listed.has(c.openTime)).map((c) => ({ ...c, closed: c.closed || began >= c.openTime + k.step + k.settle }));
  k.rows.push(...(lost.length ? [...got, ...lost].sort((a, b) => a.openTime - b.openTime) : got));
  if (k.rows.length > MOST + PAGE) {
    k.rows.splice(0, k.rows.length - MOST);
    k.more = true;
  }
}

async function readNewest(client: CapitalClient, k: Kept): Promise<void> {
  const now = Date.now();
  // Those that came since, the ones not final then, and one to join them by.
  const want = k.rows.length ? Math.ceil((now - k.readAt + k.settle) / k.step) + 2 : PAGE;
  let got = await readCandles(client, k.epic, k.interval, Math.min(PAGE, want));
  if (k.rows.length && got.rows.length && got.rows[0].openTime > k.rows[k.rows.length - 1].openTime && want < PAGE) got = await readCandles(client, k.epic, k.interval, PAGE);
  join(k, got.rows, got.began);
  k.readAt = got.began;
}

async function refresh(client: CapitalClient, k: Kept): Promise<void> {
  const asked = Date.now();
  while (!fresh(k, Date.now())) {
    await (k.reading ??= readNewest(client, k).finally(() => { k.reading = null; })); // one at a time: the others wait for its answer
    if (k.readAt >= asked) return;
  }
}

async function pageBack(client: CapitalClient, k: Kept): Promise<void> {
  const first = k.rows[0].openTime;
  const { rows } = await readCandles(client, k.epic, k.interval, PAGE, first);
  if (k.rows[0]?.openTime !== first) return; // begun anew meanwhile
  if (rows.length) k.rows = [...rows, ...k.rows]; else k.more = false;
}

// How many of the rows started before a time.
function countBefore(rows: Candle[], time: number): number {
  let low = 0, high = rows.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (rows[mid].openTime < time) low = mid + 1; else high = mid;
  }
  return low;
}

// ---- the price now --------------------------------------------------------------------

// Of all markets at once, for everybody who asks within a moment.
async function quotes(client: CapitalClient): Promise<Map<string, Quote>> {
  const now = Date.now();
  if (now < world.quotesAt || now - world.quotesAt >= QUOTE_MS) {
    await (world.quoting ??= (async () => {
      try {
        const { list, began } = await readDetails(client, Object.values(world.epics));
        const next = new Map<string, Quote>();
        for (const d of list) {
          const bid = Number(d.snapshot?.bid ?? NaN);
          if (d.instrument?.epic && bid > 0)
            next.set(d.instrument.epic, { bid, high: Number(d.snapshot?.high) || bid, low: Number(d.snapshot?.low) || bid, change: Number(d.snapshot?.percentageChange) || 0, open: d.snapshot?.marketStatus === "TRADEABLE", at: began });
        }
        world.quotes = next;
        world.quoteError = null;
      } catch (e) {
        world.quoteError = e as Error;
      }
      world.quotesAt = Date.now();
    })().finally(() => { world.quoting = null; }));
  }
  if (world.quoteError) throw world.quoteError;
  return world.quotes;
}

// The candles that are not final yet, at the price now. The strategy gets one of
// them, the oldest: the one that has just ended until it is final, then the
// next. A chart ('look') gets both.
function unsettled(k: Kept, q: Quote | undefined, now: number, look: boolean): { from: number; rows: Candle[] } {
  let from = k.rows.length;
  while (from > 0 && !k.rows[from - 1].closed) from--;
  let rows = k.rows.slice(from).map((c) => ({ ...c }));
  if (!q?.open) return { from, rows: look ? rows : rows.slice(0, 1) };
  const last = k.rows[k.rows.length - 1];
  const start = Math.floor(now / k.step) * k.step;
  // The candle forming now is not always listed at once: from the price now, then.
  if (last && last.openTime < start && last.openTime % k.step === 0 && q.at >= start) {
    const open = last.openTime + k.step === start ? last.close : q.bid;
    rows.push({ openTime: start, open, high: Math.max(open, q.bid), low: Math.min(open, q.bid), close: q.bid, volume: 0, closed: false });
  }
  if (!look) rows = rows.slice(0, 1);
  const newest = rows[rows.length - 1];
  if (newest && q.at >= newest.openTime) {
    newest.high = Math.max(newest.high, q.bid);
    newest.low = Math.min(newest.low, q.bid);
    newest.close = q.bid;
  }
  return { from, rows };
}

async function candlesOf(client: CapitalClient, epic: string, interval: string, count: number, before: number, look: boolean): Promise<Candle[]> {
  const k = keptOf(epic, interval);
  // Only what is final and kept: nothing to ask for but still older ones.
  const older = () => before > 0 && k.rows.length > 0 && before <= k.rows[k.rows.length - 1].openTime && k.rows[countBefore(k.rows, before) - 1]?.closed !== false;
  let q: Quote | undefined;
  if (!older()) [q] = await Promise.all([quotes(client).then((all) => all.get(epic), () => undefined), refresh(client, k)]);
  let end = 0;
  for (;;) {
    end = before > 0 ? countBefore(k.rows, before) : k.rows.length;
    const gap = before > 0 && k.rows.length ? Math.max(0, (k.rows[0].openTime - before) / k.step) : 0;
    if (end >= count || !k.more || !k.rows.length || k.rows.length + gap >= MOST) break;
    await (k.paging ??= pageBack(client, k).finally(() => { k.paging = null; }));
  }
  if (!older()) {
    const tail = unsettled(k, q, Date.now(), look);
    return [...k.rows.slice(Math.max(0, tail.from - count), tail.from), ...tail.rows].filter((c) => !before || c.openTime < before).slice(-count);
  }
  let out = k.rows.slice(Math.max(0, end - count), end);
  // Further back than is kept (a chart scrolled far, an old trade looked at): asked for each time.
  while (out.length < count && k.more) {
    const { rows } = await readCandles(client, epic, interval, count - out.length, out[0]?.openTime ?? before);
    if (!rows.length) break;
    out = [...rows, ...out];
  }
  return out;
}

// ---- the price service -------------------------------------------------------------------

export function capitalSource(): MarketSource {
  const client = (): CapitalClient => {
    if (!world.client) throw new MarketError(world.why || "Capital.com is not connected (admin dashboard, Settings, Prices).", "token");
    return world.client;
  };
  const epicOf = (symbol: string): string => {
    const epic = world.epics[symbol];
    if (!epic) throw new MarketError(`Capital.com does not offer ${symbol} here.`, "unlisted");
    return epic;
  };
  async function read(symbol: string, interval: string, count: number, beforeMs: number | undefined, look: boolean): Promise<Candle[]> {
    const c = client(), epic = epicOf(symbol), before = beforeMs && beforeMs > 0 ? beforeMs : 0;
    const built = BUILT[interval];
    // (A candle built of smaller ones is final when the last of those is.)
    if (built) return builtCandles(interval, count, before, (from, n, b) => candlesOf(c, epic, from, n, b ?? 0, look), Date.now() - settleMs(interval), built);
    if (!RESOLUTION[interval]) throw new MarketError(`No ${interval} candles on Capital.com.`, "unlisted");
    return candlesOf(c, epic, interval, Math.max(1, count), before, look);
  }
  return {
    name: "capital",
    label: "Capital.com",
    markets: () => Object.keys(world.epics),
    page: 5000,
    older: true,
    settle: settleMs,
    candles: (symbol, interval, count, beforeMs) => read(symbol, interval, count, beforeMs, false),
    chart: (symbol, interval, count, beforeMs) => read(symbol, interval, count, beforeMs, true),
    async ticker(symbol): Promise<Ticker> {
      const q = (await quotes(client())).get(epicOf(symbol));
      if (!q) throw new MarketError(`Capital.com has no price of ${symbol} now.`);
      return { symbol, price: q.bid, high: q.high, low: q.low, changePct: q.change };
    },
  };
}

// ---- a login tried ----------------------------------------------------------------------------

export interface FoundMarket { symbol: string; epic: string; price: number }

const plain = (s: unknown) => String(s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Which of the site's markets this login has: by the name expected, else one that is called exactly so. */
export async function findMarkets(client: CapitalClient, symbols: readonly string[]): Promise<FoundMarket[]> {
  const found = new Map<string, FoundMarket>();
  const take = (symbol: string, d: Detail) => {
    const price = Number(d.snapshot?.bid ?? NaN);
    if (d.instrument?.epic && price > 0) found.set(symbol, { symbol, epic: d.instrument.epic, price });
  };
  const known = symbols.filter((s) => CAPITAL_EPICS[s]);
  const by = async (list: string[]) => {
    const { list: details } = await readDetails(client, list.map((s) => CAPITAL_EPICS[s]));
    for (const d of details) for (const s of list) if (d.instrument?.epic === CAPITAL_EPICS[s]) take(s, d);
  };
  try {
    await by(known);
  } catch (e) {
    if (!(e instanceof MarketError) || e.code === "token" || e.code === "network") throw e;
    for (const s of known) await by([s]).catch(() => undefined); // one it does not know: each by itself
  }
  for (const symbol of symbols.filter((s) => !found.has(s))) {
    const { body } = await client.get("markets", "/markets", { searchTerm: symbol }).catch((e: MarketError) => { if (e.code === "unlisted") return { body: null }; throw e; });
    const rows = (body as { markets?: { epic?: string; instrumentName?: string; symbol?: string }[] } | null)?.markets ?? [];
    const row = rows.find((r) => r.epic && (plain(r.epic) === symbol || plain(r.instrumentName) === symbol || plain(r.symbol) === symbol));
    if (!row) continue;
    const { list } = await readDetails(client, [row.epic!]);
    if (list[0]) take(symbol, list[0]);
  }
  return symbols.flatMap((s) => found.get(s) ?? []);
}

/** Whether its candles can be read as the strategy needs them: a page, and the one before it. "" when so. */
export async function tryCandles(client: CapitalClient, epic: string): Promise<string> {
  const { rows } = await readCandles(client, epic, "5m", PAGE);
  if (rows.length < PAGE / 2) return `Capital.com gave only ${rows.length} candles of ${epic}.`;
  const { rows: older } = await readCandles(client, epic, "5m", PAGE, rows[0].openTime);
  if (older.length < PAGE / 2) return `Capital.com gave no older candles of ${epic}.`;
  return "";
}
