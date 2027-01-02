// SPDX-License-Identifier: GPL-3.0-or-later
// The site's accounts. There is no sign-up: the admin (the admin dashboard,
// ADMIN_PASSWORD) creates every account with a username and a password, and
// each account has its own data (lib/db.ts). Passwords are kept as scrypt
// hashes with a salt (2^15 rounds of memory-hard work; an older, lighter hash
// is made again at the next right sign-in), never as they are typed.
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { forgetBridgeKeysOf } from "./alerts";
import { accountCreate, accountDelete, accountGet, accountList, accountUpdate, asUser, DEFAULT_USER, type AccountRow } from "./db";
import { loadSettings, PAPER_RANGES, RISK_RANGES, saveSettings, type Settings } from "./settings";
import { TIMEFRAMES } from "./market";

const scrypt = promisify(scryptCb) as (password: string, salt: Buffer, keylen: number, options: { N: number; r: number; p: number; maxmem: number }) => Promise<Buffer>;
const N = 32768, R = 8, P = 1, LEN = 32;
const MAXMEM = 128 * 1024 * 1024;

export const USERNAME_RULE = "2 to 32 small letters, digits, - or _";
const USERNAME = /^[a-z0-9_-]{2,32}$/;
export const PASSWORD_MIN = 12;

// The username as it is kept: lower case, trimmed; "" when it is not a valid one.
export function cleanUsername(name: unknown): string {
  const n = String(name ?? "").trim().toLowerCase();
  return USERNAME.test(n) ? n : "";
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, LEN, { N, r: R, p: P, maxmem: MAXMEM });
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export async function passwordMatches(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [n, r, p] = parts.slice(1, 4).map(Number);
  const salt = Buffer.from(parts[4], "base64");
  const want = Buffer.from(parts[5], "base64");
  if (!(n > 1 && n <= 1 << 20 && r > 0 && r <= 32 && p > 0 && p <= 16) || !want.length) return false;
  const got = await scrypt(password, salt, want.length, { N: n, r, p, maxmem: MAXMEM });
  return got.length === want.length && timingSafeEqual(got, want);
}

export interface AccountView { username: string; createdAt: number; lastLogin: number }

const view = (a: AccountRow): AccountView => ({ username: a.username, createdAt: a.createdAt, lastLogin: a.lastLogin });

export async function listAccounts(): Promise<AccountView[]> {
  return (await accountList()).map(view);
}

// Once made "fahad" from the site's old password (APP_PASSWORD) when there
// was no account. Not any more: an empty accounts table must not let anybody
// in with an old password. The admin makes every account.
export async function ensureFirstAccount(): Promise<void> {}

// The account when the username and password are right (and its sign-in
// time noted); null otherwise, in about the same time either way.
export async function checkLogin(username: unknown, password: unknown): Promise<string | null> {
  const name = cleanUsername(username);
  const given = String(password ?? "").slice(0, 1024);
  const a = name ? await accountGet(name) : null;
  const ok = await passwordMatches(given, a?.passwordHash ?? `scrypt$${N}$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=`);
  if (!a || !ok) return null;
  // A hash made with fewer rounds is made again with today's.
  const rounds = Number(a.passwordHash.split("$")[1]);
  await accountUpdate(name, { lastLogin: Date.now(), ...(rounds < N ? { passwordHash: await hashPassword(given) } : {}) });
  return name;
}

// "" when made; otherwise why not.
// How a new account is configured. Left empty (the old two-argument call), the
// account is made with the default settings and does not trade until it is set
// up. The admin dashboard passes copyFrom (another account whose settings —
// markets, price service, strategy rules, hours, news — are copied) with
// autoTrade on and any of the risk/paper overrides, so the new account trades
// at once like the one it was copied from.
export interface NewAccountOptions {
  copyFrom?: string; // the account to copy every setting from (e.g. "fahad")
  timeframes?: string[]; // the timeframes it trades (default: the copied ones, or its interval)
  startingBalance?: number;
  riskPerTradePct?: number;
  maxDailyLossPct?: number;
  maxDrawdownPct?: number;
  autoTrade?: boolean;
}

// A number within its [min, max, whole] range, or a message saying why not.
function checkRange(label: string, value: number | undefined, range: [number, number, boolean]): string {
  if (value === undefined) return "";
  const [min, max, whole] = range;
  if (!Number.isFinite(value) || value < min || value > max || (whole && !Number.isInteger(value)))
    return `${label} must be ${whole ? "a whole number " : ""}between ${min} and ${max}.`;
  return "";
}

// Validate the overrides before anything is created (so a bad value never
// leaves a half-made account).
function checkOptions(o: NewAccountOptions): string {
  return checkRange("The starting balance", o.startingBalance, PAPER_RANGES.starting_balance)
    || checkRange("The risk per trade", o.riskPerTradePct, RISK_RANGES.risk_per_trade_pct)
    || checkRange("The daily loss limit", o.maxDailyLossPct, RISK_RANGES.max_daily_loss_pct)
    || checkRange("The max drawdown", o.maxDrawdownPct, RISK_RANGES.max_drawdown_pct)
    || ((o.timeframes ?? []).every((t) => (TIMEFRAMES as readonly string[]).includes(t)) ? "" : `Timeframes must be one of ${TIMEFRAMES.join(", ")}.`);
}

// Apply the overrides to a settings object copied from another account. The
// timeframes are always made concrete (never empty) so the account's bot runs
// on a schedule without a browser having to pick a timeframe.
function applyOptions(s: Settings, o: NewAccountOptions): Settings {
  const tf = o.timeframes?.length ? o.timeframes : s.timeframes.length ? s.timeframes : [s.interval];
  s.timeframes = tf;
  s.interval = tf[0];
  if (o.startingBalance !== undefined) s.paper.starting_balance = o.startingBalance;
  if (o.riskPerTradePct !== undefined) {
    s.risk.risk_per_trade_pct = o.riskPerTradePct;
    s.risk.risk_per_trade_usd = 0; // not the fixed amount of the account it is copied from
  }
  if (o.maxDailyLossPct !== undefined) s.risk.max_daily_loss_pct = o.maxDailyLossPct;
  if (o.maxDrawdownPct !== undefined) s.risk.max_drawdown_pct = o.maxDrawdownPct;
  if (o.autoTrade !== undefined) s.autoTrade = o.autoTrade;
  return s;
}

export async function createAccount(username: unknown, password: unknown, opts: NewAccountOptions = {}): Promise<string> {
  const name = cleanUsername(username);
  if (!name) return `A username is ${USERNAME_RULE}.`;
  const pw = String(password ?? "");
  if (pw.length < PASSWORD_MIN) return `A password has at least ${PASSWORD_MIN} characters.`;
  const optionsError = checkOptions(opts);
  if (optionsError) return optionsError;
  const configure = opts.copyFrom !== undefined || opts.timeframes !== undefined || opts.autoTrade !== undefined
    || opts.startingBalance !== undefined || opts.riskPerTradePct !== undefined
    || opts.maxDailyLossPct !== undefined || opts.maxDrawdownPct !== undefined;

  const made = await accountCreate({ username: name, passwordHash: await hashPassword(pw), createdAt: Date.now(), lastLogin: 0 });
  if (!made) return `The username ${name} is taken.`;

  if (configure) {
    // Copy the source account's settings (its own are untouched), apply the
    // overrides, and save them on the new account.
    const from = opts.copyFrom && (await accountGet(opts.copyFrom)) ? opts.copyFrom : "";
    const base = from ? await asUser(from, () => loadSettings()) : await asUser(name, () => loadSettings());
    await asUser(name, () => saveSettings(applyOptions(base, opts)));
  }
  return "";
}

export async function setPassword(username: unknown, password: unknown): Promise<string> {
  const name = cleanUsername(username);
  if (!name || !(await accountGet(name))) return "There is no such account.";
  const pw = String(password ?? "");
  if (pw.length < PASSWORD_MIN) return `A password has at least ${PASSWORD_MIN} characters.`;
  await accountUpdate(name, { passwordHash: await hashPassword(pw) });
  return "";
}

// The account and all its data (settings, paper account, trades, log).
export async function deleteAccount(username: unknown): Promise<string> {
  const name = cleanUsername(username);
  if (!name || !(await accountGet(name))) return "There is no such account.";
  await forgetBridgeKeysOf(name); // an MT5 EA with its key must not follow a new account of the same name
  await (await import("./mt5host")).forgetMt5(name); // nor its MT5 on the Windows VPS (which imports this file)
  await accountDelete(name);
  return "";
}

export async function accountExists(username: string): Promise<boolean> {
  return !!(await accountGet(username));
}

// BOT_ACCOUNTS in the server's environment (usernames, comma-separated): the
// only accounts the bot runs; the others keep their data, untouched. Unset:
// every account.
export function botOnly(): string[] | null {
  const list = (process.env.BOT_ACCOUNTS ?? "").split(",").map((u) => u.trim().toLowerCase()).filter(Boolean);
  return list.length ? list : null;
}

// The accounts the scheduler runs the bot for: every account (or those of
// BOT_ACCOUNTS); the default one while the site has none.
export async function botAccounts(): Promise<string[]> {
  const all = (await accountList()).map((a) => a.username);
  if (!all.length) return [DEFAULT_USER];
  const only = botOnly();
  return only ? all.filter((u) => only.includes(u.toLowerCase())) : all;
}
