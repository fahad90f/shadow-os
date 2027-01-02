// SPDX-License-Identifier: GPL-3.0-or-later
// The managers of the admin dashboard (lib/managers.ts), only for the admin
// (or a co-admin, who may do this too: lib/adminapi.ts): who they are and
// what they did (GET), and POST { action: "create", username, password, can }
// | { action: "powers", username, can } | { action: "admin", username,
// admin } | { action: "password", username, password } | { action:
// "reset-mfa", username } | { action: "remove", username }.
import { NextResponse } from "next/server";
import { denied } from "@/lib/adminapi";
import { saveNow } from "@/lib/db";
import { createManager, listManagers, managerActs, removeManager, resetManagerMfa, setManagerAdmin, setManagerPassword, setManagerPowers } from "@/lib/managers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const answer = async (error = "") =>
  NextResponse.json({ error, managers: await listManagers(), acts: await managerActs() }, { status: error ? 400 : 200, headers: { "Cache-Control": "no-store" } });

export async function GET(req: Request) {
  return (await denied(req)) ?? answer();
}

export async function POST(req: Request) {
  const no = await denied(req);
  if (no) return no;
  const body = (await req.json().catch(() => ({}))) as { action?: unknown; username?: unknown; password?: unknown; can?: unknown; admin?: unknown };
  let error: string;
  switch (body.action) {
    case "create": error = await createManager(body.username, body.password, body.can); break;
    case "powers": error = await setManagerPowers(body.username, body.can); break;
    case "admin": error = await setManagerAdmin(body.username, body.admin === true); break;
    case "password": error = await setManagerPassword(body.username, body.password); break;
    case "reset-mfa": error = await resetManagerMfa(body.username); break;
    case "remove": error = await removeManager(body.username); break;
    default: error = "Unknown action.";
  }
  if (!error) await saveNow(); // kept at once
  return answer(error);
}
