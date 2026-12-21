// SPDX-License-Identifier: GPL-3.0-or-later
// Sign in (POST) with an account's username, password and, once it is set up,
// a code from its authenticator app (or one of its recovery codes); sign out
// (DELETE). There is no sign-up: the admin creates the accounts.
//   1. too many wrong tries for this name or from this address: refused for a
//      while, before anything is checked (lib/authstore.ts);
//   2. Cloudflare Turnstile when it is set up (lib/turnstile.ts);
//   3. the password; then the code when the account has its second step. An
//      account without one gets a session that can only set it up (/mfa-setup)
//      while the server requires it.
import { NextResponse } from "next/server";
import { checkLogin } from "@/lib/accounts";
import { cookieOf } from "@/lib/admin";
import { SESSION_COOKIE, sessionClaim, sessionCookieOptions, sessionCookieValue, SESSION_DAYS, SESSION_REMEMBER_DAYS, signInRequired } from "@/lib/auth";
import {
  checkMfa, createSession, endSession, lockedFor, mfaEnabled, mfaRequired, minutes, noteFailure, noteSuccess, recoveryLeft, requestInfo,
} from "@/lib/authstore";
import { asUser, log } from "@/lib/db";
import { turnstileEnabled, verifyTurnstile } from "@/lib/turnstile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const slow = () => new Promise((r) => setTimeout(r, 400 + Math.random() * 400)); // slows down guessing
const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req: Request) {
  if (!signInRequired()) return answer({ ok: true, user: "" });
  const body = (await req.json().catch(() => ({}))) as { username?: unknown; password?: unknown; code?: unknown; turnstile?: unknown; remember?: unknown };
  const info = requestInfo(req.headers);
  const name = typeof body.username === "string" ? body.username.trim().toLowerCase().slice(0, 64) : "";
  const keys = [{ kind: "name" as const, id: name || "-" }, { kind: "ip" as const, id: info.ip }];

  const wait = await lockedFor(keys);
  if (wait > 0) return answer({ error: `Too many wrong tries. Try again in ${minutes(wait)} minute${minutes(wait) === 1 ? "" : "s"}.` }, 429);

  // Cloudflare Turnstile, before the password is checked.
  if (turnstileEnabled() && !body.code && !(await verifyTurnstile(body.turnstile, "login", info.ip)))
    return answer({ error: "The bot check did not pass; wait for it to finish and try again." }, 403);

  const user = await checkLogin(body.username, body.password);
  if (!user) {
    await noteFailure(keys);
    await slow();
    return answer({ error: "Wrong username or password." }, 401);
  }

  let verified: "code" | "recovery" | "none" = "none";
  if (await mfaEnabled("user", user)) {
    if (body.code === undefined || body.code === "") return answer({ mfa: "code" }); // the password is right: now the code
    const got = await checkMfa("user", user, body.code);
    if (!got) {
      await noteFailure(keys);
      await slow();
      return answer({ mfa: "code", error: "That code is not right (or was used already)." }, 401);
    }
    verified = got;
  }
  await noteSuccess(keys);

  const setup = verified === "none" && mfaRequired();
  // "Remember me" (a 30-day session) applies only to a finished sign-in, never
  // to the half-done "set up your authenticator" step.
  const remember = body.remember === true && !setup;
  const sid = await createSession(user, info, setup ? "setup" : "ok", remember);
  await asUser(user, () => log("info", `Signed in from ${info.country || "?"} (${info.ip})${verified === "recovery" ? " with a recovery code" : ""}${remember ? ", kept for 30 days" : ""}.`)).catch(() => undefined);
  const left = verified === "recovery" ? await recoveryLeft("user", user) : undefined;
  const res = answer({ ok: true, user, mfaSetup: setup || undefined, recoveryLeft: left });
  res.cookies.set(SESSION_COOKIE, await sessionCookieValue(user, sid), sessionCookieOptions((remember ? SESSION_REMEMBER_DAYS : SESSION_DAYS) * 86_400));
  return res;
}

export async function DELETE(req: Request) {
  const claim = await sessionClaim(cookieOf(req, SESSION_COOKIE));
  if (claim) await endSession(claim.username, claim.sid).catch(() => undefined);
  const res = answer({ ok: true });
  res.cookies.set(SESSION_COOKIE, "", sessionCookieOptions(0));
  return res;
}
