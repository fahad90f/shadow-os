// SPDX-License-Identifier: GPL-3.0-or-later
// Sign in to the admin dashboard (POST) with ADMIN_PASSWORD and the admin's
// authenticator code; sign out (DELETE).
//   - wrong tries from one address lock it out for 15 minutes, then longer
//     (lib/authstore.ts);
//   - the first sign-in after the second step is required sets it up: the
//     answer carries a QR code, and the next POST brings its first code
//     ({password, setupCode}); the recovery codes come back once;
//   - then every sign-in needs a code (or a recovery code): {password, code}.
// With a {username} it is a manager's sign-in (lib/managers.ts): the same steps,
// with the manager's own password and authenticator.
import { NextResponse } from "next/server";
import QRCode from "qrcode";
import { cleanUsername } from "@/lib/accounts";
import { ADMIN_COOKIE, ADMIN_HOURS, ADMIN_UNSET, adminPassword, cookieOf } from "@/lib/admin";
import { adminTries, unproven } from "@/lib/adminapi";
import { createAdminSession, endAdminSession, finishMfa, mfaEnabled, mfaRequired, noteFailure, noteSuccess, requestInfo, startMfa } from "@/lib/authstore";
import { SITE_NAME } from "@/lib/brand";
import { createManagerSession, endManagerSession } from "@/lib/managers";
import { otpauthUri } from "@/lib/totp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const cookieOptions = (maxAge: number) => ({
  httpOnly: true, sameSite: "strict" as const, secure: process.env.NODE_ENV === "production", path: "/", maxAge,
});
const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req: Request) {
  const password = adminPassword();
  if (!password) return answer({ error: ADMIN_UNSET }, 503);
  const body = (await req.json().catch(() => ({}))) as { username?: unknown; password?: unknown; code?: unknown; setupCode?: unknown };
  const manager = body.username === undefined ? undefined : cleanUsername(body.username);
  const no = await unproven(req, body, manager);
  if (no) return no;
  const keys = adminTries(req, manager);
  const [scope, name] = manager === undefined ? ["admin", "admin"] as const : ["manager", manager] as const;

  let recoveryCodes: string[] | undefined;
  if (mfaRequired() && !(await mfaEnabled(scope, name))) {
    if (body.setupCode === undefined || body.setupCode === "") {
      // First sign-in with the second step required: set it up now.
      const secret = await startMfa(scope, name);
      const svg = await QRCode.toString(otpauthUri(secret, name, `${SITE_NAME} (admin)`), { type: "svg", margin: 1, errorCorrectionLevel: "M" });
      return answer({ mfaSetup: true, secret, qr: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}` });
    } else {
      const codes = await finishMfa(scope, name, body.setupCode);
      if (!codes) {
        await noteFailure(keys);
        return answer({ mfaSetup: true, error: "That code does not match (or the setup took more than 10 minutes: sign in again)." }, 401);
      }
      recoveryCodes = codes;
    }
  }
  await noteSuccess(keys);
  const res = answer({ ok: true, recoveryCodes });
  const info = requestInfo(req.headers);
  res.cookies.set(ADMIN_COOKIE, await (manager === undefined ? createAdminSession(info, password) : createManagerSession(manager, info)), cookieOptions(ADMIN_HOURS * 3600));
  return res;
}

export async function DELETE(req: Request) {
  const sid = cookieOf(req, ADMIN_COOKIE);
  await Promise.all([endAdminSession(sid), endManagerSession(sid)]).catch(() => undefined);
  const res = answer({ ok: true });
  res.cookies.set(ADMIN_COOKIE, "", cookieOptions(0));
  return res;
}
