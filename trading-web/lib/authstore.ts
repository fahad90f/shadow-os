// SPDX-License-Identifier: GPL-3.0-or-later
// What sign-in keeps in the database (lib/db.ts key/value rows):
//  - sessions, one row each ("auth:session:<hash of its id>" in the account's
//    rows): when made, when it ends (7 days at most), when last used (it ends
//    after 24 hours unused), from where, and whether the second step is done.
//    The browser holds only the random id, signed (lib/auth.ts). Signing out,
//    a new password or a reset second step removes them;
//  - the account's second step ("auth:mfa"): the authenticator secret,
//    encrypted (lib/secretbox.ts), the last code's step (a code works once),
//    and the recovery codes, hashed, each good once;
//  - failed sign-ins ("auth:limit:..." in the shared rows): 5 wrong tries in a
//    row lock the account name for 15 minutes, then 30, 60 ... up to 24 hours;
//    30 wrong tries from one address in an hour block the address for an hour.
//    The lock does not tell whether the name exists;
//  - the admin dashboard's sessions and second step, in the shared rows (its
//    managers': lib/managers.ts).
import { randomBytes } from "node:crypto";
import { asUser, deleteKey, deleteKeys, getJson, listJson, setJson } from "./db";
import { keyedHash, open, seal, secretboxReady } from "./secretbox";
import { newRecoveryCodes, newSecret, normalizeRecoveryCode, verifyCode } from "./totp";

export const SESSION_MAX_MS = 7 * 86_400_000;
export const SESSION_IDLE_MS = 24 * 3_600_000;
// "Remember me": the session lasts 30 days whether or not it is used, then
// ends. (A normal session ends after 7 days, or 24 hours unused.)
export const SESSION_REMEMBER_MS = 30 * 86_400_000;
export const ADMIN_SESSION_MS = 12 * 3_600_000;
const TOUCH_EVERY_MS = 5 * 60_000;
const PENDING_MS = 10 * 60_000;

const SHARED = "";

// ---- where a request comes from --------------------------------------------------------

// The visitor's address: Cloudflare's header (the server answers Cloudflare
// only, so it cannot be made up), else the proxy's.
export function clientAddress(headers: Headers): string {
  const cf = headers.get("cf-connecting-ip")?.trim();
  if (cf) return cf.slice(0, 64);
  const fwd = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return (fwd || "unknown").slice(0, 64);
}

export interface RequestInfo { ip: string; country: string; agent: string }

export function requestInfo(headers: Headers): RequestInfo {
  return {
    ip: clientAddress(headers),
    country: (headers.get("cf-ipcountry") ?? "").slice(0, 2).toUpperCase(),
    agent: (headers.get("user-agent") ?? "").slice(0, 160),
  };
}

// ---- sessions --------------------------------------------------------------------------

export interface SessionRecord {
  id: string; // the keyed hash of the browser's id (not the id itself)
  created: number;
  expires: number;
  lastSeen: number;
  ip: string;
  country: string;
  agent: string;
  mfa: "ok" | "setup"; // "setup": the password is right, the authenticator is not set up yet
  remember?: boolean; // "remember me": lasts 30 days, never ends from being unused
}

const sessionKey = (hash: string) => `auth:session:${hash}`;
const hashSid = (sid: string) => keyedHash(sid, "session").slice(0, 48);

export function newSessionId(): string {
  return randomBytes(32).toString("base64url");
}

export async function createSession(username: string, info: RequestInfo, mfa: SessionRecord["mfa"], remember = false, now = Date.now()): Promise<string> {
  const sid = newSessionId();
  const id = hashSid(sid);
  const rec: SessionRecord = { id, created: now, expires: now + (remember ? SESSION_REMEMBER_MS : SESSION_MAX_MS), lastSeen: now, ...info, mfa, remember };
  await asUser(username, () => setJson(sessionKey(id), rec));
  return sid;
}

// How long a session may sit unused before it ends: a "remember me" session
// never ends from being unused (only at its 30-day limit).
const idleLimit = (rec: Pick<SessionRecord, "remember">) => (rec.remember ? SESSION_REMEMBER_MS : SESSION_IDLE_MS);

// The live session of an id (null when unknown, ended or unused too long);
// its last use is written at most every 5 minutes.
export async function getSession(username: string, sid: string, now = Date.now()): Promise<SessionRecord | null> {
  if (!sid) return null;
  const id = hashSid(sid);
  return asUser(username, async () => {
    const rec = await getJson<SessionRecord | null>(sessionKey(id), null);
    if (!rec) return null;
    if (now >= rec.expires || now - rec.lastSeen >= idleLimit(rec)) {
      await deleteKey(sessionKey(id));
      return null;
    }
    if (now - rec.lastSeen >= TOUCH_EVERY_MS) await setJson(sessionKey(id), { ...rec, lastSeen: now });
    return rec;
  });
}

export async function markSessionVerified(username: string, sid: string): Promise<void> {
  const id = hashSid(sid);
  await asUser(username, async () => {
    const rec = await getJson<SessionRecord | null>(sessionKey(id), null);
    if (rec) await setJson(sessionKey(id), { ...rec, mfa: "ok" });
  });
}

export async function endSession(username: string, sid: string): Promise<void> {
  await asUser(username, () => deleteKey(sessionKey(hashSid(sid))));
}

export async function listSessions(username: string, now = Date.now()): Promise<SessionRecord[]> {
  const all = await asUser(username, () => listJson<SessionRecord>("auth:session:"));
  return all.filter((s) => s && now < s.expires && now - s.lastSeen < idleLimit(s)).sort((a, b) => b.lastSeen - a.lastSeen);
}

// Every session of the account, but 'keepSid' when given.
export async function endAllSessions(username: string, keepSid = ""): Promise<number> {
  const keep = keepSid ? hashSid(keepSid) : "";
  const all = await asUser(username, () => listJson<SessionRecord>("auth:session:"));
  if (!keep) {
    await asUser(username, () => deleteKeys("auth:session:"));
    return all.length;
  }
  let n = 0;
  for (const s of all) if (s?.id && s.id !== keep) { await asUser(username, () => deleteKey(sessionKey(s.id))); n++; }
  return n;
}

export const sessionIdHash = hashSid;

// ---- the second step (authenticator app) ---------------------------------------------------

interface MfaRecord { secret: string; lastStep: number; recovery: string[]; enabled: number }
interface PendingMfa { secret: string; until: number }

export const mfaAvailable = secretboxReady;

// Required for every account (and the admin) once the server can keep the
// secrets (SESSION_SECRET); MFA_REQUIRED=0 makes it optional.
export function mfaRequired(): boolean {
  return mfaAvailable() && (process.env.MFA_REQUIRED ?? "1").trim() !== "0";
}

// Whose second step: an account's, the admin's, or a manager's on the admin dashboard (lib/managers.ts).
export type MfaScope = "user" | "admin" | "manager";

function mfaKeys(scope: MfaScope, username: string) {
  switch (scope) {
    case "admin": return { record: "auth:admin-mfa", pending: "auth:admin-mfa-pending", purpose: "mfa:admin" };
    case "manager": return { record: `auth:manager-mfa:${username}`, pending: `auth:manager-mfa-pending:${username}`, purpose: "mfa:manager" };
    default: return { record: "auth:mfa", pending: "auth:mfa-pending", purpose: "mfa" };
  }
}

const ownerFor = (scope: MfaScope, username: string) => (scope === "user" ? username : SHARED);

async function readMfa(scope: MfaScope, username: string): Promise<MfaRecord | null> {
  const k = mfaKeys(scope, username);
  return asUser(ownerFor(scope, username), () => getJson<MfaRecord | null>(k.record, null));
}

export async function mfaEnabled(scope: MfaScope, username: string): Promise<boolean> {
  return !!(await readMfa(scope, username))?.secret;
}

// A new secret to scan, kept for 10 minutes until a code from it is entered.
export async function startMfa(scope: MfaScope, username: string, now = Date.now()): Promise<string> {
  const k = mfaKeys(scope, username);
  const secret = newSecret();
  await asUser(ownerFor(scope, username), () => setJson(k.pending, { secret: seal(secret, `${k.purpose}:${username}`), until: now + PENDING_MS } satisfies PendingMfa));
  return secret;
}

// Turns the second step on when the code matches the secret being set up;
// the recovery codes (shown once) or null.
export async function finishMfa(scope: MfaScope, username: string, code: unknown, now = Date.now()): Promise<string[] | null> {
  const k = mfaKeys(scope, username);
  return asUser(ownerFor(scope, username), async () => {
    const p = await getJson<PendingMfa | null>(k.pending, null);
    if (!p || now > p.until) return null;
    const secret = open(p.secret, `${k.purpose}:${username}`);
    if (!secret) return null;
    const step = verifyCode(secret, code, -1, now);
    if (step === null) return null;
    const codes = newRecoveryCodes();
    await setJson(k.record, {
      secret: p.secret, lastStep: step, enabled: now,
      recovery: codes.map((c) => keyedHash(normalizeRecoveryCode(c), `recovery:${username}`)),
    } satisfies MfaRecord);
    await deleteKey(k.pending);
    return codes;
  });
}

// Whether a code (6 digits) or an unused recovery code is right; a code or
// recovery code is used up by a right answer.
export async function checkMfa(scope: MfaScope, username: string, given: unknown, now = Date.now()): Promise<"code" | "recovery" | null> {
  const k = mfaKeys(scope, username);
  return asUser(ownerFor(scope, username), async () => {
    const rec = await getJson<MfaRecord | null>(k.record, null);
    if (!rec) return null;
    const secret = open(rec.secret, `${k.purpose}:${username}`);
    if (secret) {
      const step = verifyCode(secret, given, rec.lastStep, now);
      if (step !== null) {
        await setJson(k.record, { ...rec, lastStep: step });
        return "code";
      }
    }
    const norm = normalizeRecoveryCode(given);
    if (norm.length === 10) {
      const h = keyedHash(norm, `recovery:${username}`);
      const i = rec.recovery.indexOf(h);
      if (i >= 0) {
        await setJson(k.record, { ...rec, recovery: rec.recovery.filter((_, j) => j !== i) });
        return "recovery";
      }
    }
    return null;
  });
}

export async function recoveryLeft(scope: MfaScope, username: string): Promise<number> {
  return (await readMfa(scope, username))?.recovery.length ?? 0;
}

export async function newRecovery(scope: MfaScope, username: string): Promise<string[] | null> {
  const k = mfaKeys(scope, username);
  return asUser(ownerFor(scope, username), async () => {
    const rec = await getJson<MfaRecord | null>(k.record, null);
    if (!rec) return null;
    const codes = newRecoveryCodes();
    await setJson(k.record, { ...rec, recovery: codes.map((c) => keyedHash(normalizeRecoveryCode(c), `recovery:${username}`)) });
    return codes;
  });
}

export async function removeMfa(scope: MfaScope, username: string): Promise<void> {
  const k = mfaKeys(scope, username);
  await asUser(ownerFor(scope, username), async () => {
    await deleteKey(k.record);
    await deleteKey(k.pending);
  });
}

// ---- wrong tries ----------------------------------------------------------------------------

interface LimitRecord { fails: number; last: number; lockedUntil: number }

const ACCOUNT_FAILS = 5;
const ACCOUNT_LOCK_MS = 15 * 60_000;
const ACCOUNT_LOCK_MAX_MS = 24 * 3_600_000;
const ADDRESS_FAILS = 30;
const ADDRESS_WINDOW_MS = 3_600_000;
const FORGET_MS = 24 * 3_600_000;

const limitKey = (kind: "name" | "ip" | "admin", id: string) => `auth:limit:${kind}:${keyedHash(id.toLowerCase(), "limit").slice(0, 32)}`;

async function readLimit(kind: "name" | "ip" | "admin", id: string): Promise<LimitRecord> {
  return asUser(SHARED, () => getJson<LimitRecord>(limitKey(kind, id), { fails: 0, last: 0, lockedUntil: 0 }));
}

// Milliseconds until a name or an address may try again (0: now).
export async function lockedFor(names: { kind: "name" | "ip" | "admin"; id: string }[], now = Date.now()): Promise<number> {
  let wait = 0;
  for (const n of names) {
    const r = await readLimit(n.kind, n.id);
    if (r.lockedUntil > now) wait = Math.max(wait, r.lockedUntil - now);
  }
  return wait;
}

export async function noteFailure(names: { kind: "name" | "ip" | "admin"; id: string }[], now = Date.now()): Promise<void> {
  for (const n of names) {
    const r = await readLimit(n.kind, n.id);
    const stale = now - r.last > (n.kind === "ip" ? ADDRESS_WINDOW_MS : FORGET_MS);
    const fails = (stale ? 0 : r.fails) + 1;
    let lockedUntil = r.lockedUntil;
    if (n.kind === "ip") {
      if (fails >= ADDRESS_FAILS) lockedUntil = now + ADDRESS_WINDOW_MS;
    } else if (fails % ACCOUNT_FAILS === 0) {
      lockedUntil = now + Math.min(ACCOUNT_LOCK_MAX_MS, ACCOUNT_LOCK_MS * 2 ** (fails / ACCOUNT_FAILS - 1));
    }
    await asUser(SHARED, () => setJson(limitKey(n.kind, n.id), { fails, last: now, lockedUntil } satisfies LimitRecord));
  }
}

export async function noteSuccess(names: { kind: "name" | "ip" | "admin"; id: string }[]): Promise<void> {
  for (const n of names) if (n.kind !== "ip") await asUser(SHARED, () => deleteKey(limitKey(n.kind, n.id)));
}

export const minutes = (ms: number) => Math.max(1, Math.ceil(ms / 60_000));

// ---- admin sessions -------------------------------------------------------------------------

// 'password': a keyed hash of the admin password it was made with, so that a
// new ADMIN_PASSWORD ends every admin session.
// 'console': until when it may run commands on the VPS (the password was typed once more).
interface AdminSession { created: number; expires: number; ip: string; password: string; console?: number }
const passwordTag = (password: string) => keyedHash(password, "admin-password").slice(0, 24);
const adminKey = (sid: string) => `auth:admin:${keyedHash(sid, "admin-session").slice(0, 48)}`;

export async function createAdminSession(info: RequestInfo, password: string, now = Date.now()): Promise<string> {
  const sid = newSessionId();
  await asUser(SHARED, () => setJson(adminKey(sid), { created: now, expires: now + ADMIN_SESSION_MS, ip: info.ip, password: passwordTag(password) } satisfies AdminSession));
  return sid;
}

export async function adminSessionValid(sid: string | undefined, password: string, now = Date.now()): Promise<boolean> {
  if (!sid || sid.length < 30 || sid.length > 100 || !password) return false;
  return asUser(SHARED, async () => {
    const s = await getJson<AdminSession | null>(adminKey(sid), null);
    if (!s) return false;
    if (now >= s.expires || s.password !== passwordTag(password)) {
      await deleteKey(adminKey(sid));
      return false;
    }
    return true;
  });
}

// Commands on the Windows VPS need more than a signed-in admin: the password typed again, for this
// session and a quarter of an hour after the last command.
const CONSOLE_MS = 15 * 60_000;
export async function consoleUntil(sid: string | undefined, now = Date.now()): Promise<number> {
  const s = sid ? await asUser(SHARED, () => getJson<AdminSession | null>(adminKey(sid), null)) : null;
  return s && now < s.expires && now < (s.console ?? 0) ? Math.min(s.console!, s.expires) : 0;
}
export async function openConsole(sid: string | undefined, open: boolean, now = Date.now()): Promise<void> {
  if (!sid) return;
  await asUser(SHARED, async () => {
    const s = await getJson<AdminSession | null>(adminKey(sid), null);
    if (s) await setJson(adminKey(sid), { ...s, console: open ? now + CONSOLE_MS : 0 } satisfies AdminSession);
  });
}

export async function endAdminSession(sid: string | undefined): Promise<void> {
  if (sid) await asUser(SHARED, () => deleteKey(adminKey(sid)));
}

export async function endAllAdminSessions(): Promise<void> {
  await asUser(SHARED, () => deleteKeys("auth:admin:"));
}
