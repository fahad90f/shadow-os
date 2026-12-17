// SPDX-License-Identifier: GPL-3.0-or-later
// The site's accounts. There is no sign-up: the admin (the admin dashboard,
// ADMIN_PASSWORD) creates every account with a username and a password, and
// each account has its own data (lib/db.ts). The first account, "fahad", is
// made from the site's old password (APP_PASSWORD) and has the data the site
// kept before accounts. Passwords are kept as scrypt hashes with a salt,
// never as they are typed.
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { accountCreate, accountDelete, accountGet, accountList, accountUpdate, DEFAULT_USER, type AccountRow } from "./db";

const scrypt = promisify(scryptCb) as (password: string, salt: Buffer, keylen: number, options: { N: number; r: number; p: number }) => Promise<Buffer>;
const N = 16384, R = 8, P = 1, LEN = 32;

export const USERNAME_RULE = "2 to 32 small letters, digits, - or _";
const USERNAME = /^[a-z0-9_-]{2,32}$/;
export const PASSWORD_MIN = 6;

// The username as it is kept: lower case, trimmed; "" when it is not a valid one.
export function cleanUsername(name: unknown): string {
  const n = String(name ?? "").trim().toLowerCase();
  return USERNAME.test(n) ? n : "";
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, LEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export async function passwordMatches(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [n, r, p] = parts.slice(1, 4).map(Number);
  const salt = Buffer.from(parts[4], "base64");
  const want = Buffer.from(parts[5], "base64");
  if (!(n > 1 && r > 0 && p > 0) || !want.length) return false;
  const got = await scrypt(password, salt, want.length, { N: n, r, p });
  return got.length === want.length && timingSafeEqual(got, want);
}

export interface AccountView { username: string; createdAt: number; lastLogin: number }

const view = (a: AccountRow): AccountView => ({ username: a.username, createdAt: a.createdAt, lastLogin: a.lastLogin });

export async function listAccounts(): Promise<AccountView[]> {
  return (await accountList()).map(view);
}

// "fahad" with the site's old password (APP_PASSWORD), when the site has no
// account yet: the data kept before accounts is already his.
export async function ensureFirstAccount(): Promise<void> {
  const old = (process.env.APP_PASSWORD ?? "").trim();
  if (!old || (await accountList()).length) return;
  await accountCreate({ username: DEFAULT_USER, passwordHash: await hashPassword(old), createdAt: Date.now(), lastLogin: 0 });
}

// The account when the username and password are right (and its sign-in
// time noted); null otherwise, in about the same time either way.
export async function checkLogin(username: unknown, password: unknown): Promise<string | null> {
  await ensureFirstAccount();
  const name = cleanUsername(username);
  const given = String(password ?? "");
  const a = name ? await accountGet(name) : null;
  const ok = await passwordMatches(given, a?.passwordHash ?? "scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=");
  if (!a || !ok) return null;
  await accountUpdate(name, { lastLogin: Date.now() });
  return name;
}

// "" when made; otherwise why not.
export async function createAccount(username: unknown, password: unknown): Promise<string> {
  const name = cleanUsername(username);
  if (!name) return `A username is ${USERNAME_RULE}.`;
  const pw = String(password ?? "");
  if (pw.length < PASSWORD_MIN) return `A password has at least ${PASSWORD_MIN} characters.`;
  const made = await accountCreate({ username: name, passwordHash: await hashPassword(pw), createdAt: Date.now(), lastLogin: 0 });
  return made ? "" : `The username ${name} is taken.`;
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
