// SPDX-License-Identifier: GPL-3.0-or-later
// Sign in to the admin dashboard (POST) with ADMIN_PASSWORD and the admin's
// authenticator code; sign out (DELETE).
//   - wrong tries from one address lock it out for 15 minutes, then longer
//     (lib/authstore.ts);
//   - the first sign-in after the second step is required sets it up: the
//     answer carries a QR code, and the next POST brings its first code
//     ({password, setupCode}); the recovery codes come back once;
//   - then every sign-in needs a code (or a recovery code): {password, code}.
import { NextResponse } from "next/server";
import QRCode from "qrcode";
import { ADMIN_COOKIE, ADMIN_HOURS, ADMIN_UNSET, adminPassword, cookieOf, isAdminPassword } from "@/lib/admin";
import {
  checkMfa, createAdminSession, endAdminSession, finishMfa, lockedFor, mfaEnabled, mfaRequired, minutes, noteFailure, noteSuccess, requestInfo, startMfa,
} from "@/lib/authstore";
import { otpauthUri } from "@/lib/totp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const cookieOptions = (maxAge: number) => ({
  httpOnly: true, sameSite: "strict" as const, secure: process.env.NODE_ENV === "production", path: "/", maxAge,
});
const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
const slow = () => new Promise((r) => setTimeout(r, 400 + Math.random() * 400));

export async function POST(req: Request) {
  const password = adminPassword();
  if (!password) return answer({ error: ADMIN_UNSET }, 503);
  const body = (await req.json().catch(() => ({}))) as { password?: unknown; code?: unknown; setupCode?: unknown };
  const info = requestInfo(req.headers);
  const keys = [{ kind: "admin" as const, id: info.ip }, { kind: "ip" as const, id: info.ip }];
  const wait = await lockedFor(keys);
  if (wait > 0) return answer({ error: `Too many wrong tries. Try again in ${minutes(wait)} minutes.` }, 429);

  const given = typeof body.password === "string" ? body.password.trim() : "";
  if (!(await isAdminPassword(given))) {
    await noteFailure(keys);
    await slow();
    return answer({ error: "That is not the admin password." }, 401);
  }

  let recoveryCodes: string[] | undefined;
  if (mfaRequired()) {
    if (await mfaEnabled("admin", "admin")) {
      if (body.code === undefined || body.code === "") return answer({ mfa: "code" });
      if (!(await checkMfa("admin", "admin", body.code))) {
        await noteFailure(keys);
        await slow();
        return answer({ mfa: "code", error: "That code is not right (or was used already)." }, 401);
      }
    } else if (body.setupCode === undefined || body.setupCode === "") {
      // First admin sign-in with the second step required: set it up now.
      const secret = await startMfa("admin", "admin");
      const svg = await QRCode.toString(otpauthUri(secret, "admin", "Apex Forex Trading (admin)"), { type: "svg", margin: 1, errorCorrectionLevel: "M" });
      return answer({ mfaSetup: true, secret, qr: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}` });
    } else {
      const codes = await finishMfa("admin", "admin", body.setupCode);
      if (!codes) {
        await noteFailure(keys);
        return answer({ mfaSetup: true, error: "That code does not match (or the setup took more than 10 minutes: sign in again)." }, 401);
      }
      recoveryCodes = codes;
    }
  }
  await noteSuccess(keys);
  const res = answer({ ok: true, recoveryCodes });
  res.cookies.set(ADMIN_COOKIE, await createAdminSession(info, password), cookieOptions(ADMIN_HOURS * 3600));
  return res;
}

export async function DELETE(req: Request) {
  await endAdminSession(cookieOf(req, ADMIN_COOKIE)).catch(() => undefined);
  const res = answer({ ok: true });
  res.cookies.set(ADMIN_COOKIE, "", cookieOptions(0));
  return res;
}
