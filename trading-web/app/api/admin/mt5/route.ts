// SPDX-License-Identifier: GPL-3.0-or-later
// The Windows VPS with MetaTrader 5 (only with the admin cookie): how it and
// each account stand (GET), and POST { action: "key" | "revoke" }, or for one
// account { action: "login", user, login, server, password, installer }
// | { action: "change", user, name, value } | { action: "remove", user }. An
// MT5 password is taken in and never given out; the VPS's key is shown once.
import { NextResponse } from "next/server";
import { denied } from "@/lib/adminapi";
import { saveNow } from "@/lib/db";
import { changeMt5, forgetMt5, mt5View, newHostKey, revokeHostKey, setLogin } from "@/lib/mt5host";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const answer = async (error = "", more: Record<string, unknown> = {}) =>
  NextResponse.json({ error, now: Date.now(), mt5: await mt5View(), ...more }, { status: error ? 400 : 200, headers: { "Cache-Control": "no-store" } });

export async function GET(req: Request) {
  return (await denied(req)) ?? answer();
}

export async function POST(req: Request) {
  const no = await denied(req);
  if (no) return no;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const user = String(body.user ?? "").trim().toLowerCase();
  let error = "";
  const more: Record<string, unknown> = {};
  if (body.action === "key") more.key = await newHostKey();
  else if (body.action === "revoke") await revokeHostKey();
  else if (body.action === "login") error = await setLogin(user, body);
  else if (body.action === "change") error = await changeMt5(user, String(body.name ?? ""), body.value);
  else if (body.action === "remove") await forgetMt5(user);
  else error = "Unknown action.";
  await saveNow();
  return answer(error, more);
}
