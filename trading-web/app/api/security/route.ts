// SPDX-License-Identifier: GPL-3.0-or-later
// The signed-in account's sign-in security (Settings, and /mfa-setup right
// after the first sign-in): the second step (authenticator app), its recovery
// codes, and the devices signed in.
//   GET   the state;
//   POST  {action: "start"}                     a new secret and its QR code;
//         {action: "enable", code}              on, when the code matches (recovery codes back, once);
//         {action: "recovery", code}            new recovery codes (a current code first);
//         {action: "disable", password, code}   off (only when the server does not require it);
//         {action: "signout-others"}            every other device signed out.
import { NextResponse } from "next/server";
import QRCode from "qrcode";
import { passwordMatches } from "@/lib/accounts";
import {
  checkMfa, endAllSessions, finishMfa, listSessions, lockedFor, markSessionVerified, mfaAvailable, mfaEnabled, mfaRequired, minutes,
  newRecovery, noteFailure, noteSuccess, recoveryLeft, removeMfa, sessionIdHash, startMfa,
} from "@/lib/authstore";
import { accountGet, asUser, log } from "@/lib/db";
import { sessionOfRequest } from "@/lib/session";
import { otpauthUri } from "@/lib/totp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(req: Request) {
  const s = await sessionOfRequest(req);
  if (!s) return answer({ error: "Sign in first." }, 401);
  const me = sessionIdHash(s.sid);
  const sessions = await listSessions(s.username);
  return answer({
    user: s.username,
    setupNeeded: s.session.mfa !== "ok" && mfaRequired(),
    mfa: { available: mfaAvailable(), required: mfaRequired(), enabled: await mfaEnabled("user", s.username), recoveryLeft: await recoveryLeft("user", s.username) },
    sessions: sessions.map((x) => ({ current: x.id === me, created: x.created, lastSeen: x.lastSeen, ip: x.ip, country: x.country, agent: x.agent })),
  });
}

export async function POST(req: Request) {
  const s = await sessionOfRequest(req);
  if (!s) return answer({ error: "Sign in first." }, 401);
  const body = (await req.json().catch(() => ({}))) as { action?: unknown; code?: unknown; password?: unknown };
  const user = s.username;
  const full = s.session.mfa === "ok" || !mfaRequired();
  const keys = [{ kind: "name" as const, id: user }];
  const wrong = async (message: string) => {
    await noteFailure(keys);
    return answer({ error: message }, 401);
  };
  const wait = await lockedFor(keys);
  if (wait > 0) return answer({ error: `Too many wrong codes. Try again in ${minutes(wait)} minutes.` }, 429);

  switch (body.action) {
    case "start": {
      if (!mfaAvailable()) return answer({ error: "Two-step sign-in needs SESSION_SECRET on the server (sudo apexforex update)." }, 503);
      if (await mfaEnabled("user", user)) return answer({ error: "Two-step sign-in is on already." }, 409);
      const secret = await startMfa("user", user);
      const uri = otpauthUri(secret, user);
      const svg = await QRCode.toString(uri, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
      return answer({ secret, qr: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}` });
    }
    case "enable": {
      if (await mfaEnabled("user", user)) return answer({ error: "Two-step sign-in is on already." }, 409);
      const codes = await finishMfa("user", user, body.code);
      if (!codes) return wrong("That code does not match (or the setup took more than 10 minutes: start again).");
      await noteSuccess(keys);
      await markSessionVerified(user, s.sid);
      await endAllSessions(user, s.sid); // other devices sign in again, with the code
      await asUser(user, () => log("info", "Two-step sign-in turned on.")).catch(() => undefined);
      return answer({ ok: true, recoveryCodes: codes });
    }
    case "recovery": {
      if (!full) return answer({ error: "Set up two-step sign-in first." }, 403);
      if (!(await checkMfa("user", user, body.code))) return wrong("That code is not right.");
      await noteSuccess(keys);
      const codes = await newRecovery("user", user);
      await asUser(user, () => log("info", "New recovery codes made (the old ones no longer work).")).catch(() => undefined);
      return answer({ ok: true, recoveryCodes: codes });
    }
    case "disable": {
      if (!full) return answer({ error: "Set up two-step sign-in first." }, 403);
      if (mfaRequired()) return answer({ error: "The server requires two-step sign-in for every account; the admin can reset it." }, 403);
      const account = await accountGet(user);
      if (!account || typeof body.password !== "string" || !(await passwordMatches(body.password, account.passwordHash))) return wrong("Wrong password.");
      if (!(await checkMfa("user", user, body.code))) return wrong("That code is not right.");
      await noteSuccess(keys);
      await removeMfa("user", user);
      await endAllSessions(user, s.sid);
      await asUser(user, () => log("info", "Two-step sign-in turned off.")).catch(() => undefined);
      return answer({ ok: true });
    }
    case "signout-others": {
      if (!full) return answer({ error: "Set up two-step sign-in first." }, 403);
      const n = await endAllSessions(user, s.sid);
      return answer({ ok: true, ended: n });
    }
    default:
      return answer({ error: "Unknown action." }, 400);
  }
}
