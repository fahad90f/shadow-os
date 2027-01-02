// SPDX-License-Identifier: GPL-3.0-or-later
// Managers: people the admin lets into the admin dashboard to do a few things
// there (lib/powers.ts) and nothing else. The admin makes each one with a
// username and a password (kept as a scrypt hash); a manager has an own
// authenticator and never knows the admin password. A manager's sessions are
// kept apart from the admin's ("auth:manager-session:"), so that nothing which
// asks for the admin can take one for the admin's. What the manager may do is
// read again at every call: a tick taken away, a new password or a removed
// manager counts at once. What managers do is written down for the admin.
//
// A manager can also be made a co-admin (isAdmin below): then the tick list no
// longer matters, this sign-in may do everything the admin password may,
// under its own username, password and authenticator. What it does is still
// written down here by its own name, unlike the one true admin sign-in, which
// is not a manager row at all and is never named in this log.
import { cleanUsername, hashPassword, PASSWORD_MIN, passwordMatches, USERNAME_RULE } from "./accounts";
import { ADMIN_SESSION_MS, mfaEnabled, newSessionId, removeMfa, sessionIdHash, type RequestInfo } from "./authstore";
import { activity, asUser, deleteKey, getJson, listJson, log, setJson } from "./db";
import { POWERS, type Power, type Staff } from "./powers";

interface Manager {
  username: string;
  passwordHash: string;
  can: Power[];
  isAdmin: boolean; // a co-admin: every power, and the admin-only actions too
  createdAt: number;
  since: number; // sessions made before this have ended (a new password, a reset second step)
}
interface ManagerSession { manager: string; created: number; expires: number; ip: string }

export interface ManagerView { username: string; can: Power[]; isAdmin: boolean; createdAt: number; lastLogin: number; mfa: boolean }

const shared = <T>(work: () => Promise<T>) => asUser("", work);
const rowKey = (name: string) => `auth:manager:${name}`;
const seenKey = (name: string) => `auth:manager-seen:${name}`; // the last sign-in, on its own: it never writes over a tick just taken away
const sessionKey = (sid: string) => `auth:manager-session:${sessionIdHash(sid)}`;
const rowOf = (name: string) => shared(() => getJson<Manager | null>(rowKey(name), null));
const keep = (m: Manager) => shared(() => setJson(rowKey(m.username), m));

const powersOf = (given: unknown): Power[] => POWERS.filter((p) => Array.isArray(given) && given.includes(p));
const NOBODY = "There is no such manager.";
const passwordError = (pw: string) => (pw.length < PASSWORD_MIN ? `A password has at least ${PASSWORD_MIN} characters.` : "");

export async function listManagers(): Promise<ManagerView[]> {
  const all = await shared(() => listJson<Manager>("auth:manager:"));
  return Promise.all(all.sort((a, b) => a.username.localeCompare(b.username)).map(async (m) => ({
    username: m.username, can: powersOf(m.can), isAdmin: m.isAdmin === true, createdAt: m.createdAt,
    lastLogin: await shared(() => getJson<number>(seenKey(m.username), 0)), mfa: await mfaEnabled("manager", m.username) })));
}

// Each of these: "" when done, otherwise why not.
export async function createManager(username: unknown, password: unknown, can: unknown): Promise<string> {
  const name = cleanUsername(username), pw = String(password ?? ""), powers = powersOf(can);
  if (!name) return `A username is ${USERNAME_RULE}.`;
  if (name === "admin") return "That name is the one true admin's; choose another for a manager or co-admin.";
  if (passwordError(pw)) return passwordError(pw);
  if (!powers.length) return "Tick at least one thing the manager may do.";
  if (await rowOf(name)) return `There is a manager named ${name} already.`;
  const now = Date.now();
  await removeMfa("manager", name); // nothing of an earlier one of that name
  await keep({ username: name, passwordHash: await hashPassword(pw), can: powers, isAdmin: false, createdAt: now, since: now });
  return "";
}

export async function setManagerPowers(username: unknown, can: unknown): Promise<string> {
  const m = await rowOf(cleanUsername(username)), powers = powersOf(can);
  if (!m) return NOBODY;
  if (!powers.length) return "Tick at least one thing the manager may do.";
  await keep({ ...m, can: powers });
  return "";
}

// A co-admin may do everything the admin password may (lib/adminapi.ts:
// staffOf), under its own username, password and authenticator; it counts at
// once, also where the manager is signed in now (like every other change
// here). Taking it away only narrows the manager to its ticked powers again:
// nothing it did is undone.
//
// Whatever a ticked power already writes down (settings, MT5, a trade opened
// or closed by hand, a new account) is written down by a co-admin's name the
// same way. A few things were never written down for anybody, even the one
// true admin (deleting an account, managing other managers, a VPS command):
// those stay that way for a co-admin too.
export async function setManagerAdmin(username: unknown, isAdmin: boolean): Promise<string> {
  const m = await rowOf(cleanUsername(username));
  if (!m) return NOBODY;
  await keep({ ...m, isAdmin });
  return "";
}

export async function setManagerPassword(username: unknown, password: unknown): Promise<string> {
  const m = await rowOf(cleanUsername(username)), pw = String(password ?? "");
  if (!m) return NOBODY;
  if (passwordError(pw)) return passwordError(pw);
  await keep({ ...m, passwordHash: await hashPassword(pw), since: Date.now() });
  return "";
}

export async function resetManagerMfa(username: unknown): Promise<string> {
  const m = await rowOf(cleanUsername(username));
  if (!m) return NOBODY;
  await removeMfa("manager", m.username);
  await keep({ ...m, since: Date.now() });
  return "";
}

export async function removeManager(username: unknown): Promise<string> {
  const m = await rowOf(cleanUsername(username));
  if (!m) return NOBODY;
  await shared(async () => { await deleteKey(rowKey(m.username)); await deleteKey(seenKey(m.username)); });
  await removeMfa("manager", m.username);
  return "";
}

// ---- signing in --------------------------------------------------------------------------

// No password has this hash; it takes as long to compare as a real one.
const NO_HASH = `scrypt$32768$8$1$${Buffer.alloc(16).toString("base64")}$${Buffer.alloc(32).toString("base64")}`;

/** Whether a manager's password is right, in about the same time when there is no such manager. */
export async function isManagerPassword(name: string, given: string): Promise<boolean> {
  const m = name ? await rowOf(name) : null;
  return (await passwordMatches(given.slice(0, 1024), m?.passwordHash ?? NO_HASH)) && m !== null;
}

export async function createManagerSession(name: string, info: RequestInfo, now = Date.now()): Promise<string> {
  const sid = newSessionId();
  await shared(async () => {
    await setJson(sessionKey(sid), { manager: name, created: now, expires: now + ADMIN_SESSION_MS, ip: info.ip } satisfies ManagerSession);
    await setJson(seenKey(name), now);
  });
  await noteManager(name, `signed in from ${info.country || "?"} (${info.ip})`);
  return sid;
}

/** The manager a request's cookie is a live session of; null for anything else (the admin's too). */
export async function managerOf(sid: string | undefined, now = Date.now()): Promise<Staff | null> {
  if (!sid || sid.length < 30 || sid.length > 100) return null;
  const s = await shared(() => getJson<ManagerSession | null>(sessionKey(sid), null));
  if (!s) return null;
  const m = await rowOf(s.manager);
  if (m && now < s.expires && s.created > m.since) return { admin: m.isAdmin === true, name: m.username, can: powersOf(m.can) };
  await endManagerSession(sid);
  return null;
}

export async function endManagerSession(sid: string | undefined): Promise<void> {
  if (sid) await shared(() => deleteKey(sessionKey(sid)));
}

// ---- what they did -----------------------------------------------------------------------

export interface ManagerAct { time: number; text: string }
export async function noteManager(name: string, text: string): Promise<void> {
  await shared(() => log("manager", `${name} ${text}`));
}
export async function managerActs(limit = 100): Promise<ManagerAct[]> {
  return (await shared(() => activity(500))).filter((a) => a.kind === "manager").slice(0, limit).map((a) => ({ time: a.time, text: a.text }));
}
