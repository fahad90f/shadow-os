// SPDX-License-Identifier: GPL-3.0-or-later
// Where the site's prices come from (only with the admin cookie): how Capital.com
// stands (GET), and POST { action: "connect", login, key, password } |
// { action: "check" } | { action: "switch", on } | { action: "disconnect" }.
// The login is taken in and never given out.
import { NextResponse } from "next/server";
import { denied } from "@/lib/adminapi";
import { capitalView, checkCapital, connectCapital, disconnectCapital, switchCapital } from "@/lib/capital";
import { saveNow } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const answer = async (error = "") => NextResponse.json({ error, prices: await capitalView() }, { status: error ? 400 : 200, headers: { "Cache-Control": "no-store" } });

export async function GET(req: Request) {
  return (await denied(req)) ?? answer();
}

export async function POST(req: Request) {
  const no = await denied(req);
  if (no) return no;
  const body = (await req.json().catch(() => ({}))) as { action?: unknown; login?: unknown; key?: unknown; password?: unknown; on?: unknown };
  let error = "";
  if (body.action === "connect") error = await connectCapital(body);
  else if (body.action === "check") error = await checkCapital();
  else if (body.action === "switch" && typeof body.on === "boolean") error = await switchCapital(body.on);
  else if (body.action === "disconnect") error = await disconnectCapital();
  else error = "Unknown action.";
  await saveNow();
  return answer(error);
}
