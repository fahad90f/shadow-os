// SPDX-License-Identifier: GPL-3.0-or-later
// The Windows VPS that runs MetaTrader 5 for the accounts of this site. A small
// program on it (public/mt5/vps.ps1) asks this site every few seconds what to
// run (app/api/mt5host): for every account whose MT5 login is entered on the
// admin dashboard it keeps an MT5 of its own, with the Expert Advisor
// (public/mt5/ApexForexBridge.mq5) made for that account: its settings built in
// (hostedSource), compiled and started there. The VPS puts the account's alerts
// into a file the EA reads, and brings back what the EA says of the account.
//
// The VPS has one key, made on the dashboard and shown once: only its SHA-256
// is kept. The MT5 passwords are kept sealed (lib/secretbox.ts); they are given
// out only to the VPS, when it starts that account's MT5, and never to a page.
// Nothing is traded until an account's "New trades" is switched on.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { botAccounts } from "./accounts";
import { alertBox, bridgeSeen, mt5Text } from "./alerts";
import { scanList } from "./bot";
import { atmText } from "./brand";
import { asUser, getJson, setJson, withLock } from "./db";
import { brokerOfLink, brokerOfServer } from "./mt5brokers";
import { dropLimits, limitLine, limitsView, resumeMt5, watchMt5, type Mt5Limits } from "./mt5limits";
import { dropHistory, historyAsk, historyCsv, historyView, takeHistory, type Mt5HistoryView } from "./mt5history";
import type { Mt5Filter } from "./mt5trades";
import { open, seal, secretboxReady } from "./secretbox";
import { loadSettings } from "./settings";
import { commandRound, type CommandTold } from "./vpscommands";
import { noteLoad, type Machine } from "./vpsload";

const HOST = "mt5:host"; // the key (its hash) and the VPS as last seen
const ACCOUNTS = "mt5:accounts"; // { username: Kept }
const STATUS = "mt5:status"; // { username: Mt5Status }
const PURPOSE = "mt5-login";

export const VPS_VERSION = "1.4"; // of public/mt5/vps.ps1 ($Version there)
export const POLL_SECONDS = 2;
const LOST_MS = 45_000; // a VPS (or an EA) silent for this long is not running

// ---- an account's settings -----------------------------------------------------------

export interface Mt5Settings {
  sizeBy: "risk" | "money" | "fixed" | "site";
  riskPct: number; // % of the MT5 account's equity lost at the stop
  riskMoney: number; // with "money": this much, in the account's currency, lost at the stop (at most 10 % of its equity)
  fixedLots: number;
  multiplier: number; // with "site": times the website's size
  closeWithSite: boolean;
  manageStops: boolean; // break-even, the 1:1 lock and the trailing stop
  followStops: boolean; // a stop changed by hand on the website
  trailR: number; // 0: the website's setting
  maxAge: number; // seconds; an older alert is not traded
  slippage: number; // points
  suffix: string;
  names: string; // NAS100=USTEC,US30=DJ30
}

export const MT5_DEFAULTS: Mt5Settings = {
  sizeBy: "risk", riskPct: 1, riskMoney: 10, fixedLots: 0.01, multiplier: 1, closeWithSite: true, manageStops: true, followStops: true,
  trailR: 0, maxAge: 120, slippage: 50, suffix: "", names: "",
};

const RANGES: Partial<Record<keyof Mt5Settings, [string, number, number, boolean]>> = {
  riskPct: ["The risk per trade", 0.01, 10, false],
  riskMoney: ["The fixed risk per trade", 0.01, 100000, false],
  fixedLots: ["The lots", 0.01, 100, false],
  multiplier: ["The multiplier", 0.01, 100, false],
  trailR: ["The trailing distance", 0, 10, false],
  maxAge: ["The oldest alert", 10, 600, true],
  slippage: ["The slippage", 0, 1000, true],
};

// What a changed setting becomes, or why it is refused.
function setting(name: string, value: unknown): { value: Mt5Settings[keyof Mt5Settings] } | { error: string } {
  if (name === "sizeBy") return value === "risk" || value === "money" || value === "fixed" || value === "site" ? { value } : { error: "Choose how the size is worked out." };
  if (name === "closeWithSite" || name === "manageStops" || name === "followStops") return { value: value === true };
  if (name === "suffix") {
    const text = String(value ?? "").trim();
    return /^[A-Za-z0-9._#+-]{0,10}$/.test(text) ? { value: text } : { error: "A broker's ending is at most 10 letters, digits or . _ # + -" };
  }
  if (name === "names") {
    const text = String(value ?? "").replace(/\s+/g, "");
    return !text || (text.length <= 400 && /^[A-Za-z0-9]{2,12}=[A-Za-z0-9._#+&-]{1,24}(,[A-Za-z0-9]{2,12}=[A-Za-z0-9._#+&-]{1,24})*$/.test(text))
      ? { value: text } : { error: "Write names as NAS100=USTEC,US30=DJ30." };
  }
  const range = RANGES[name as keyof Mt5Settings];
  if (!range) return { error: "Unknown setting." };
  const [label, min, max, whole] = range;
  const n = typeof value === "number" ? value : Number(String(value ?? "").trim() || NaN);
  if (!Number.isFinite(n) || n < min || n > max || (whole && !Number.isInteger(n))) return { error: `${label} must be ${whole ? "a whole number " : ""}between ${min} and ${max}.` };
  return { value: n };
}

// ---- what is kept --------------------------------------------------------------------

interface Kept {
  login: string;
  server: string;
  password: string; // sealed
  installer: string; // the broker's own MT5, when the plain one does not know its server
  trading: boolean; // new trades are placed
  restarts: number;
  since: number;
  settings: Mt5Settings;
  byAdmin?: boolean; // entered on the admin dashboard
}
// What one account's MetaTrader 5 takes of the VPS; null: not known (a program older than 1.3 does not say it).
export interface Mt5Usage { ramMb: number | null; cpuPct: number | null; since: number | null; screen: boolean | null }
// The program on the VPS: since when it runs, its memory, how long this site took to answer it, and how far the VPS's clock is ahead.
// 'commands': whether it runs the dashboard's commands, and the folder the next one starts in; null: it is too old to know them.
export interface Mt5Agent { since: number | null; ramMb: number | null; answerMs: number | null; aheadMs: number | null; commands: { on: boolean; folder: string } | null }
interface Said { lastSeen?: number; version?: string; problem?: string; machine?: Machine; agent?: Mt5Agent; usage?: Record<string, Mt5Usage> }
interface Host extends Said { hash?: string; hint?: string; since?: number }

// 'bot': placed by the EA (the others by hand, or by another program); 'atStop': what it makes if its stop is hit (null: not known, or no stop).
export interface Mt5Position { ticket: string; ref: number; symbol: string; side: "buy" | "sell"; lots: number; open: number; sl: number; tp: number; price: number; profit: number; bot: boolean; atStop: number | null }
export interface Mt5Said { time: number; text: string }
// How an account stands, as the VPS (state, error, note) and its EA (the rest) last said.
export interface Mt5Status {
  seen: number; // when the VPS last spoke of it
  state: string; // installing, compiling, starting, running, stopped, failed
  error: string;
  note: string; // the terminal's own words about a failed sign-in
  rev: string; // of the EA that runs
  at: number; // when the EA last wrote (0: not yet)
  version: string;
  login: string;
  server: string;
  company: string;
  kind: string; // demo, real, contest
  currency: string;
  balance: number;
  equity: number;
  freeMargin: number;
  stop: string; // why it cannot trade: offline, login, readonly, broker, algo; "": it can
  last: number; // the newest alert handled; -1: none yet
  hedging: boolean;
  chart: string; // a market the broker has
  ping: number | null; // to the broker's server, in ms; null: not known
  build: number; // of the MetaTrader 5; 0: not known
  positions: Mt5Position[];
  said: Mt5Said[]; // the newest last
}

const kept = () => getJson<Record<string, Kept>>(ACCOUNTS, {});
const host = async (): Promise<Host> => (await getJson<Host | null>(HOST, null)) ?? {};

// One change at a time: two at once would lose one of them.
async function changing<T>(work: () => Promise<T>): Promise<T> {
  for (let i = 0; i < 40; i++) {
    const done = await withLock("mt5host", 10_000, async () => ({ value: await work() }));
    if (done) return done.value;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("Another change is being saved; try again.");
}

// The statuses change every few seconds: they live in this server's memory, and
// are written down once a minute (and when something is said).
const SAVE_MS = 60_000;
const STATUS_CHARS = 60_000; // of what an EA writes: its figures, open trades, messages and up to 100 deals
interface Memory { statuses: Record<string, Mt5Status> | null; saved: number; host: Said | null; hostSaved: number; markets: Map<string, { at: number; list: string[] }>; made: Map<string, { of: string; template: string; out: { source: string; rev: string } }> }
const memory: Memory = ((globalThis as { __mt5host?: Memory }).__mt5host ??= { statuses: null, saved: 0, host: null, hostSaved: 0, markets: new Map(), made: new Map() });

async function statuses(): Promise<Record<string, Mt5Status>> {
  return (memory.statuses ??= await getJson<Record<string, Mt5Status>>(STATUS, {}));
}

// Only for the tests: as after a restart of the server.
export function forgetMemory(): void {
  Object.assign(memory, { statuses: null, saved: 0, host: null, hostSaved: 0, markets: new Map(), made: new Map() });
}

async function dropStatus(user: string): Promise<void> {
  await dropHistory(user);
  await dropLimits(user);
  const all = await statuses();
  if (!(user in all)) return;
  delete all[user];
  await setJson(STATUS, all);
}

// ---- the VPS's key ---------------------------------------------------------------------

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

export async function newHostKey(now = Date.now()): Promise<string> {
  const key = randomBytes(32).toString("base64url");
  await changing(async () => setJson(HOST, { hash: sha256(key), hint: key.slice(-4), since: now } satisfies Host));
  memory.host = null;
  return key;
}

export async function revokeHostKey(): Promise<void> {
  await changing(async () => setJson(HOST, null));
  memory.host = null;
}

export async function isHost(authorization: string | null): Promise<boolean> {
  const key = /^Bearer ([A-Za-z0-9_-]{40,60})$/.exec(authorization ?? "")?.[1];
  const hash = (await host()).hash;
  if (!key || !hash) return false;
  const a = Buffer.from(sha256(key)), b = Buffer.from(hash);
  return a.length === b.length && timingSafeEqual(a, b);
}

// ---- the accounts' MT5 logins ------------------------------------------------------------

const INSTALLER = /^https:\/\/download\.mql5\.com\/cdn\/web\/[a-z0-9._-]+\/mt5\/[a-z0-9._-]+\.exe$/i;

// The broker's own MT5: the link kept with the login, or that of a broker known here (mt5brokers.ts).
export const installerOf = (k: Pick<Kept, "server" | "installer">): string => k.installer || (brokerOfServer(k.server)?.link ?? "");

// Connected: from then on the account itself can neither change the login nor take it
// off, only the admin dashboard can. Until its MT5 has signed in once it may correct
// what it typed, unless the admin entered it.
export const LOCKED = "Your MT5 account is connected: only the site's admin can change or disconnect it.";
const isLocked = (k: Kept | undefined, s: Mt5Status | undefined) => !!k && (k.byAdmin === true || !!s?.currency);

// "" when saved. A login kept already is changed with an empty password: the old one stays.
// 'own': asked for by the account itself, which is not told about the other accounts.
export async function setLogin(user: string, given: { login?: unknown; server?: unknown; password?: unknown; installer?: unknown }, now = Date.now(), own = false): Promise<string> {
  if (!secretboxReady()) return "SESSION_SECRET is not set on the server: MT5 passwords cannot be kept safely.";
  if (!(await botAccounts()).includes(user)) return "There is no such account.";
  const login = String(given.login ?? "").trim(), server = String(given.server ?? "").trim(), installer = String(given.installer ?? "").trim();
  const password = String(given.password ?? "");
  if (!/^\d{3,20}$/.test(login)) return "The MT5 login is a number.";
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._&():-]{1,63}$/.test(server)) return "Write the server as MT5 shows it, for example Exness-MT5Trial7.";
  if (password.length > 64 || /[\u0000-\u001f\u007f]/.test(password)) return "This password cannot be used.";
  if (installer && !INSTALLER.test(installer)) return "The broker's MT5 link starts with https://download.mql5.com/cdn/web/ and ends with .exe.";
  const chosen = brokerOfLink(installer), real = brokerOfServer(server);
  if (chosen && real && chosen !== real) return `${server} is a server of ${real.name}, not of ${chosen.name}: choose ${real.name}.`;
  return changing(async () => {
    const all = await kept();
    const twin = Object.entries(all).find(([u, k]) => u !== user && k.login === login && k.server.toLowerCase() === server.toLowerCase());
    if (twin) return `This MT5 account is already used by ${own ? "another account of this site" : twin[0]}: each account needs an MT5 account of its own.`;
    const old = all[user];
    if (own && isLocked(old, (await statuses())[user])) return LOCKED;
    if (!password && !old) return "Enter the MT5 password.";
    const same = old && old.login === login && old.server === server;
    if (!password && !same) return "Another MT5 account needs its own password.";
    all[user] = {
      login, server, installer, password: password ? seal(password, PURPOSE) : old.password,
      trading: same ? old.trading : false, restarts: old?.restarts ?? 0, since: old?.since ?? now, settings: { ...MT5_DEFAULTS, ...old?.settings },
      ...(own ? {} : { byAdmin: true }),
    };
    await setJson(ACCOUNTS, all);
    if (!same) await dropStatus(user);
    return "";
  });
}

// The account's MT5 is closed and removed from the VPS. Its open trades stay at the broker.
// "" when done; 'own' as for setLogin().
export async function forgetMt5(user: string, own = false): Promise<string> {
  return changing(async () => {
    const all = await kept();
    if (!(user in all)) return "";
    if (own && isLocked(all[user], (await statuses())[user])) return LOCKED;
    delete all[user];
    await setJson(ACCOUNTS, all);
    await dropStatus(user);
    return "";
  });
}

// The MT5 login the EA of another computer reports, when it is one of ours: two EAs on
// one MT5 account would place every trade twice.
async function elsewhere(login: string, now: number): Promise<string> {
  for (const user of await botAccounts()) {
    const seen = await asUser(user, bridgeSeen);
    if (seen && seen.account === login && now - seen.lastSeen < 10 * 60_000) return user;
  }
  return "";
}

// A netting account joins two trades of one market into one: the stop and the close of
// the one would be the other's too. The bot may have one trade a timeframe: not placed there.
const nets = (s: Mt5Status | undefined) => !!s?.currency && !s.hedging;
const NETTING = "This is a netting account: it joins two trades of one market into one. Open a hedging account at the broker and enter that login";

// "" when changed: 'trading', 'restart', 'resume' (after a drawdown halt), or one of the settings.
export async function changeMt5(user: string, name: string, value: unknown, now = Date.now()): Promise<string> {
  const mine = (await kept())[user];
  if (!mine) return "Enter this account's MT5 login first.";
  if (name === "trading" && value === true && (await elsewhere(mine.login, now)))
    return `The EA on another computer is trading MT5 account ${mine.login} now. Take it off its chart there first, or every trade is placed twice; then try again in 10 minutes.`;
  if (name === "trading" && value === true && nets((await statuses())[user])) return NETTING;
  if (name === "resume") {
    const s = (await statuses())[user];
    if (!s?.currency) return "This MT5 has not told its figures yet; try again in a minute.";
    await resumeMt5(user, mine.login, mine.server, s.equity, now);
    return "";
  }
  const next = name === "trading" || name === "restart" ? null : setting(name, value);
  if (next && "error" in next) return next.error;
  return changing(async () => {
    const all = await kept();
    const k = all[user];
    if (!k) return "Enter this account's MT5 login first.";
    if (name === "trading") k.trading = value === true;
    else if (name === "restart") k.restarts++;
    else k.settings = { ...MT5_DEFAULTS, ...k.settings, [name]: (next as { value: never }).value };
    await setJson(ACCOUNTS, all);
    return "";
  });
}

// For /api/mt5 (the EA on another computer): is this MT5 account traded from the VPS?
export async function tradedOnVps(login: string): Promise<boolean> {
  if (!login) return false;
  return Object.values(await kept()).some((k) => k.login === login && k.trading);
}

// ---- the program made for an account --------------------------------------------------------

let templateRead: { mtimeMs: number; text: string } | null = null;

export function eaTemplate(): string {
  const file = path.join(process.cwd(), "public", "mt5", "ApexForexBridge.mq5");
  const mtimeMs = fs.statSync(/*turbopackIgnore: true*/ file).mtimeMs;
  if (templateRead?.mtimeMs !== mtimeMs) templateRead = { mtimeMs, text: fs.readFileSync(/*turbopackIgnore: true*/ file, "utf8") };
  return templateRead.text;
}

const LOTS = { risk: "APX_LOTS_RISK", money: "APX_LOTS_MONEY", fixed: "APX_LOTS_FIXED", site: "APX_LOTS_SITE" } as const;

// The EA of one account: the source everyone gets, with what is asked in its
// settings window replaced by the account's own values. 'rev' names this very
// program: anything different, and the VPS makes it anew.
type Made = Pick<Kept, "login" | "server" | "password" | "installer" | "restarts" | "settings">;
export function hostedSource(user: string, k: Made, template = eaTemplate()): { source: string; rev: string } {
  const of = JSON.stringify([k.login, k.server, k.password, installerOf(k), k.restarts, k.settings]);
  const had = memory.made.get(user);
  if (had && had.of === of && had.template === template) return had.out;
  const out = makeSource(user, k, template);
  memory.made.set(user, { of, template, out });
  return out;
}

function makeSource(user: string, k: Made, template: string): { source: string; rev: string } {
  const s = { ...MT5_DEFAULTS, ...k.settings };
  const built: Record<string, string> = {
    SiteUrl: '""', AlertKey: '""', PollSeconds: "1", SizeBy: LOTS[s.sizeBy], RiskPercent: String(s.riskPct), RiskMoney: String(s.riskMoney), LotMultiplier: String(s.multiplier), FixedLots: String(s.fixedLots),
    CloseWithSite: String(s.closeWithSite), ManageBreakEven: String(s.manageStops), FollowSiteStops: String(s.followStops), TrailROverride: String(s.trailR),
    MaxAlertAgeSec: String(s.maxAge), MaxSlippagePoints: String(s.slippage), SymbolSuffix: JSON.stringify(s.suffix), SymbolMap: JSON.stringify(s.names),
  };
  const missing = new Set(Object.keys(built));
  const body = template.replace(/\r\n/g, "\n").replace(/^input\s+(\w+)\s+(\w+)(\s*)=\s*([^;]+);/gm, (_all, type: string, name: string, gap: string, was: string) => {
    missing.delete(name);
    return `const ${type} ${name}${gap}= ${built[name] ?? was.trim()};`;
  });
  if (missing.size || !/^\/\/@APX-HOSTED@.*$/m.test(body)) throw new Error("public/mt5/ApexForexBridge.mq5 does not have the settings this site knows.");
  const rev = sha256([body, user, k.login, k.server, k.password, installerOf(k), k.restarts].join("\n")).slice(0, 12);
  return { source: body.replace(/^\/\/@APX-HOSTED@.*$/m, `// Made for the account "${user}".\n#define APX_HOSTED\n#define APX_LOGIN ${k.login}\n#define APX_REV "${rev}"`), rev };
}

// ---- what the VPS says and is told -----------------------------------------------------------

const clip = (v: unknown, n: number) => String(v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, n);
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

// What the EA wrote (Report in the .mq5). 'ahead': how far the VPS's clock is ahead of ours.
// Null: not a status, or of another MT5 account than 'login'.
export function readStatus(text: string, login: string, ahead = 0): Omit<Mt5Status, "seen" | "state" | "error" | "note"> | null {
  const lines = text.split(/\r?\n/);
  const f = lines[0].split("|");
  if (f[0] !== "S" || f.length < 18 || f[4] !== login) return null;
  const positions: Mt5Position[] = [], said: Mt5Said[] = [];
  for (const line of lines.slice(1)) {
    const p = line.split("|");
    if (p[0] === "P" && p.length >= 11 && positions.length < 50)
      positions.push({ ticket: clip(p[1], 24), ref: num(p[2]), symbol: clip(p[3], 32), side: p[4] === "sell" ? "sell" : "buy", lots: num(p[5]), open: num(p[6]), sl: num(p[7]), tp: num(p[8]), price: num(p[9]), profit: num(p[10]), bot: p[11] !== "0", atStop: p[12] ? num(p[12]) : null });
    if (p[0] === "L" && p.length >= 3 && said.length < 30) said.push({ time: num(p[1]) * 1000 - ahead, text: atmText(clip(p.slice(2).join("|"), 300)) });
  }
  return {
    rev: clip(f[1], 20), version: clip(f[2], 12), at: num(f[3]) * 1000 - ahead, login: f[4], server: clip(f[5], 64), company: clip(f[6], 80), kind: clip(f[7], 10), currency: clip(f[8], 8),
    balance: num(f[9]), equity: num(f[10]), freeMargin: num(f[11]), stop: clip(f[12], 12), last: Math.trunc(Number(f[14]) || 0), hedging: f[16] === "1", chart: clip(f[17], 32),
    ping: num(f[18]) > 0 ? Math.round(num(f[18]) / 100) / 10 : null, build: Math.trunc(num(f[19])), positions, said,
  };
}

async function marketsOf(user: string, now: number): Promise<string[]> {
  const had = memory.markets.get(user);
  if (had && now - had.at < 60_000) return had.list;
  const list = await asUser(user, async () => scanList(await loadSettings()));
  memory.markets.set(user, { at: now, list });
  return list;
}

export interface Wanted { id: string; rev: string; head: string; lines: string; full: boolean }
interface Report { now?: unknown; version?: unknown; problem?: unknown; machine?: Record<string, unknown>; agent?: Record<string, unknown>; command?: Record<string, unknown> | null; accounts?: Record<string, { state?: unknown; error?: unknown; note?: unknown; status?: unknown; usage?: Record<string, unknown> }> }

const known = (v: unknown) => (v === undefined || v === null || v === "" || !Number.isFinite(Number(v)) || Number(v) < 0 ? null : Number(v));
const yesNo = (v: unknown) => (typeof v === "boolean" ? v : null);
// The VPS's times are by its own clock ('ahead' of ours).
const when = (v: unknown, ahead: number) => { const t = known(v); return t ? Math.round(t - ahead) : null; };
const machineOf = (m: Record<string, unknown>, ahead: number): Machine => ({
  name: clip(m.name, 40), os: clip(m.os, 80), cpus: num(m.cpus), cpuName: clip(m.cpuName, 80), cpuPct: num(m.cpuPct), ramMb: num(m.ramMb), freeRamMb: num(m.freeRamMb),
  swapMb: known(m.swapMb), freeSwapMb: known(m.freeSwapMb), diskGb: known(m.diskGb), freeDiskGb: num(m.freeDiskGb), bootAt: when(m.bootAt, ahead),
  inBps: known(m.inBps), outBps: known(m.outBps), inBytes: known(m.inBytes), outBytes: known(m.outBytes), processes: known(m.processes), restartNeeded: yesNo(m.restartNeeded),
});
const usageOf = (u: Record<string, unknown>, ahead: number): Mt5Usage => ({ ramMb: known(u.ramMb), cpuPct: known(u.cpuPct), since: when(u.since, ahead), screen: yesNo(u.screen) });

// One call of the VPS: how its accounts stand; the answer: what it is to run, each account's alerts, and the admin's command.
export async function hear(body: Report, now = Date.now()): Promise<{ now: number; every: number; latest: string; accounts: Wanted[] } & CommandTold> {
  const all = await kept();
  const have = await statuses();
  const ahead = Math.abs(num(body.now) - now) < 86_400_000 * 400 && num(body.now) > 0 ? num(body.now) - now : 0;
  const machine = machineOf(body.machine ?? {}, ahead), takes = body.agent?.commands as { on?: unknown; folder?: unknown } | undefined;
  memory.host = {
    lastSeen: now, version: clip(body.version, 12), problem: clip(body.problem, 300), machine,
    agent: { since: when(body.agent?.since, ahead), ramMb: known(body.agent?.ramMb), answerMs: known(body.agent?.answerMs), aheadMs: num(body.now) > 0 ? Math.round(ahead) : null, commands: takes ? { on: takes.on === true, folder: clip(takes.folder, 260) } : null },
    usage: Object.fromEntries(Object.entries(body.accounts ?? {}).filter(([id, a]) => Object.hasOwn(all, id) && a?.usage).map(([id, a]) => [id, usageOf(a.usage!, ahead)])),
  };
  await noteLoad("mt5", machine, now);
  let news = false;
  const accounts: Wanted[] = [];
  const live = new Set(await botAccounts());
  for (const [user, k] of Object.entries(all)) {
    if (!live.has(user)) continue;
    const said = body.accounts?.[user];
    const old = have[user];
    if (said) {
      const read = typeof said.status === "string" ? readStatus(said.status.slice(0, STATUS_CHARS), k.login, ahead) : null;
      const base: Mt5Status = old ?? { seen: 0, state: "", error: "", note: "", rev: "", at: 0, version: "", login: k.login, server: "", company: "", kind: "", currency: "", balance: 0, equity: 0, freeMargin: 0, stop: "", last: -1, hedging: false, chart: "", ping: null, build: 0, positions: [], said: [] };
      // A terminal that has only just started and is not connected yet knows nothing of the account: what it had stays.
      const blank = !!read && read.stop === "offline" && !read.balance && !read.equity && !!base.currency;
      const figures = blank ? { company: base.company, kind: base.kind, currency: base.currency, balance: base.balance, equity: base.equity, freeMargin: base.freeMargin, hedging: base.hedging, chart: base.chart, positions: base.positions } : null;
      const next: Mt5Status = { ...base, ...read, ...figures, seen: now, state: clip(said.state, 20), error: clip(said.error, 400), note: clip(said.note, 300) };
      if (read && !read.said.length) next.said = base.said; // sent only when they change
      news ||= next.state !== base.state || next.error !== base.error || next.last !== base.last || next.said.at(-1)?.time !== base.said.at(-1)?.time;
      have[user] = next;
      if (read) {
        await takeHistory(user, k.login, k.server, String(said.status).slice(0, STATUS_CHARS), read.balance, now);
        if (read.stop !== "offline" && read.stop !== "login" && read.currency) await watchMt5(user, k.login, k.server, read, now);
      }
    }
    const last = have[user]?.last ?? -1;
    const { next, list } = await asUser(user, alertBox);
    const text = mt5Text(last >= 0 ? list.filter((a) => a.id > last).slice(0, 50) : [], next - 1, now);
    const cut = text.indexOf("\n"), past = await historyAsk(user, k.login, k.server);
    accounts.push({
      id: user, rev: hostedSource(user, k).rev,
      head: `${text.slice(0, cut)}|${k.trading && !nets(have[user]) ? 1 : 0}|${(await marketsOf(user, now)).join(",")}`, lines: text.slice(cut + 1) + (await limitLine(user, k.login, k.server)) + past.line,
      full: !have[user]?.said.length || past.more, // (its history comes in parts: the next one at once)
    });
  }
  if (news || now - memory.saved > SAVE_MS) {
    memory.saved = now;
    await setJson(STATUS, have);
  }
  if (now - memory.hostSaved > SAVE_MS) {
    memory.hostSaved = now;
    await changing(async () => {
      const h = await host();
      if (h.hash) await setJson(HOST, { ...h, ...memory.host });
    });
  }
  return { now, every: POLL_SECONDS, latest: VPS_VERSION, accounts, ...(await commandRound(body.command, takes?.on === true, now, ahead)) };
}

// What the VPS needs to make and start one account's MT5: the only place the password is given out.
export async function starting(user: string): Promise<{ id: string; rev: string; source: string; login: string; server: string; password: string; installer: string; chart: string; suffix: string } | null> {
  const k = (await kept())[user];
  if (!k || !(await botAccounts()).includes(user)) return null;
  const password = open(k.password, PURPOSE);
  if (password === null) return null;
  const { source, rev } = hostedSource(user, k);
  return { id: user, rev, source, login: k.login, server: k.server, password, installer: installerOf(k), chart: (await statuses())[user]?.chart ?? "", suffix: k.settings?.suffix ?? "" };
}

// ---- what the dashboard shows ----------------------------------------------------------------

export interface Mt5Account {
  user: string;
  login: string; // "": no MT5 login yet
  server: string;
  installer: string;
  trading: boolean;
  settings: Mt5Settings;
  health: "none" | "waiting" | "working" | "running" | "problem";
  text: string; // how it stands, in words
  status: Mt5Status | null;
  locked: boolean; // only the admin changes or removes the login
  limits: Mt5Limits | null; // the account's limits on this MT5; null: it has not told its figures yet
}
export interface Mt5View {
  ready: boolean; // passwords can be kept
  host: { set: boolean; hint: string; since: number; online: boolean; lastSeen: number; version: string; latest: string; problem: string; machine: Machine | null; agent: Mt5Agent | null; usage: Record<string, Mt5Usage> };
  accounts: Mt5Account[];
}

const STOPPED: Record<string, string> = {
  offline: "Not connected to the broker: check the server name and the password",
  login: "Not signed in: check the login, the password and the server",
  readonly: "Signed in, but this account may not trade: use the main password, not the investor one",
  broker: "The broker does not let Expert Advisors trade on this account",
  algo: "Algo Trading is off in this MT5",
};
const WORKING: Record<string, string> = { new: "Next in line on the VPS", installing: "Installing MetaTrader 5", compiling: "Making its program", starting: "Starting MetaTrader 5", stopped: "Restarting" };

// Why no new trade goes there though they are switched on.
const LIMITED: Record<Mt5Limits["why"], string> = {
  "": "", halt: "no new trades: past its drawdown limit, until resumed", day: "no more new trades today: the daily loss limit is reached", open: "no new trade now: as many are open as allowed",
};

function health(k: Kept | undefined, s: Mt5Status | undefined, limits: Mt5Limits | null, online: boolean, rev: string, now: number): Pick<Mt5Account, "health" | "text"> {
  if (!k) return { health: "none", text: "No MT5 login yet" };
  if (!online) return { health: "waiting", text: "Waiting for the VPS" };
  if (!s || !s.state) return { health: "working", text: WORKING.new };
  if (s.state === "failed") return { health: "problem", text: s.error || "It could not be started" };
  if (s.state in WORKING) return { health: "working", text: WORKING[s.state] };
  if (!s.at || now - s.at > LOST_MS) return s.at ? { health: "problem", text: "The EA stopped answering; the VPS restarts it" } : { health: "working", text: "Starting MetaTrader 5" };
  if (s.stop) {
    // What it says of a chart it could not open has nothing to do with the sign-in.
    const note = /^open chart /i.test(s.note ?? "") ? "" : s.note;
    if (s.stop === "offline" && !note && !installerOf(k) && !/^MetaQuotes-/i.test(k.server)) return { health: "problem", text: `This MT5 does not know the server ${k.server}: check its name, and choose its broker (or add the broker's MT5 download link) in Login` };
    return { health: "problem", text: `${STOPPED[s.stop] ?? "It cannot trade now"}${note ? ` (${note})` : ""}` };
  }
  if (nets(s)) return { health: "problem", text: NETTING };
  if (s.rev !== rev) return { health: "working", text: "Taking its new settings" };
  return { health: "running", text: !k.trading ? "Connected, new trades off" : limits?.why ? `Connected, ${LIMITED[limits.why]}` : "Connected, new trades on" };
}

async function accountView(user: string, k: Kept | undefined, s: Mt5Status | undefined, online: boolean, now: number): Promise<Mt5Account> {
  const limits = k && s?.currency ? await limitsView(user, k.login, k.server, s, now) : null;
  return {
    user, login: k?.login ?? "", server: k?.server ?? "", installer: k?.installer ?? "", trading: k?.trading ?? false, settings: { ...MT5_DEFAULTS, ...k?.settings },
    ...health(k, s, limits, online, k ? hostedSource(user, k).rev : "", now), status: k && s ? s : null, locked: isLocked(k, s), limits,
  };
}

const answers = (h: Host, now: number) => !!h.hash && now - (h.lastSeen ?? 0) < LOST_MS;

// Why the VPS cannot take a command now; "": it can.
export async function commandsRefused(now = Date.now()): Promise<string> {
  const h: Host = { ...(await host()), ...memory.host };
  if (!h.hash) return "No VPS is connected.";
  if (!answers(h, now)) return "The VPS does not answer now.";
  if (!h.agent?.commands) return "The program on the VPS is too old for commands: update it first.";
  return h.agent.commands.on ? "" : "Commands are switched off on the VPS itself.";
}

export async function mt5View(now = Date.now()): Promise<Mt5View> {
  const [h, all, have, users] = [{ ...(await host()), ...memory.host }, await kept(), await statuses(), await botAccounts()];
  const online = answers(h, now);
  return {
    ready: secretboxReady(),
    host: { set: !!h.hash, hint: h.hint ?? "", since: h.since ?? 0, online, lastSeen: h.lastSeen ?? 0, version: h.version ?? "", latest: VPS_VERSION, problem: h.problem ?? "", machine: h.machine?.name ? h.machine : null, agent: h.agent ?? null, usage: h.usage ?? {} },
    accounts: await Promise.all(users.map((user) => accountView(user, all[user], have[user], online, now))),
  };
}

// The history of an account's MT5; null without an MT5 login.
export async function mt5History(user: string, filter: Mt5Filter, limit?: number, now = Date.now()): Promise<Mt5HistoryView | null> {
  const k = (await kept())[user];
  return k ? historyView(user, k.login, k.server, filter, limit, now) : null;
}
export async function mt5HistoryCsv(user: string, filter: Mt5Filter, now = Date.now()): Promise<{ login: string; csv: string } | null> {
  const k = (await kept())[user];
  return k ? { login: k.login, csv: await historyCsv(user, k.login, k.server, filter, now) } : null;
}

// What one account sees of its own MT5 (the MT5 page): nothing of the VPS, nothing of the others.
export interface OwnMt5 { ready: boolean; online: boolean; account: Mt5Account }
export async function ownMt5(user: string, now = Date.now()): Promise<OwnMt5> {
  const h = { ...(await host()), ...memory.host }, online = answers(h, now);
  return { ready: secretboxReady() && !!h.hash && (await botAccounts()).includes(user), online, account: await accountView(user, (await kept())[user], (await statuses())[user], online, now) };
}
