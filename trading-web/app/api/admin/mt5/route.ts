// SPDX-License-Identifier: GPL-3.0-or-later
// The Windows VPS with MetaTrader 5 (only with the admin cookie, or that of a
// manager with the tick "MT5 server"): how it and each account stand (GET), and
// POST { action: "key" | "revoke" }, or for one account { action: "login",
// user, login, server, password, installer } | { action: "change", user, name,
// value } | { action: "remove", user }. An MT5 password is taken in and never
// given out; the VPS's key is shown once. Whoever has that key can read the
// MT5 logins, so making and ending it is the admin's alone, as is removing an
// MT5: a manager gets "login" and "change".
import { NextResponse } from "next/server";
import { denied, staffOf } from "@/lib/adminapi";
import { saveNow } from "@/lib/db";
import { noteManager } from "@/lib/managers";
import { changeMt5, forgetMt5, mt5View, newHostKey, revokeHostKey, setLogin } from "@/lib/mt5host";
import type { Staff } from "@/lib/powers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MANAGERS = ["login", "change"]; // what a manager may ask for

async function answer(who: Staff, error = "", more: Record<string, unknown> = {}) {
  const mt5 = await mt5View();
  // The key's last characters and the program's own figures are the admin's.
  if (!who.admin) mt5.host = { ...mt5.host, hint: "", agent: null, usage: {} };
  return NextResponse.json({ error, now: Date.now(), mt5, ...more }, { status: error ? 400 : 200, headers: { "Cache-Control": "no-store" } });
}

export async function GET(req: Request) {
  const who = await staffOf(req, "mt5");
  return who instanceof NextResponse ? who : answer(who);
}

// What the list of a manager's doings says of it.
function told(user: string, body: Record<string, unknown>): string {
  const name = String(body.name ?? "");
  if (body.action === "key") return "made a new VPS key (the old one stops working)";
  if (body.action === "revoke") return "took the VPS key away";
  if (body.action === "remove") return `took the MT5 off ${user}`;
  if (body.action === "login") return `put MT5 account ${String(body.login ?? "").trim()} at ${String(body.server ?? "").trim()} on ${user}`;
  if (name === "trading") return `switched new MT5 trades ${body.value === true ? "on" : "off"} for ${user}`;
  if (name === "restart") return `restarted the MT5 of ${user}`;
  if (name === "resume") return `let the MT5 of ${user} trade again after its drawdown limit`;
  return `set MT5 ${name} to ${String(body.value).slice(0, 40)} on ${user}`;
}

export async function POST(req: Request) {
  const who = await staffOf(req, "mt5");
  if (who instanceof NextResponse) return who;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const no = MANAGERS.includes(String(body.action)) ? null : await denied(req); // the admin's alone
  if (no) return no;
  const user = String(body.user ?? "").trim().toLowerCase();
  let error = "";
  const more: Record<string, unknown> = {};
  if (body.action === "key") more.key = await newHostKey();
  else if (body.action === "revoke") await revokeHostKey();
  else if (body.action === "login") error = await setLogin(user, body);
  else if (body.action === "change") error = await changeMt5(user, String(body.name ?? ""), body.value);
  else if (body.action === "remove") await forgetMt5(user);
  else error = "Unknown action.";
  if (!error && who.name !== "admin") await noteManager(who.name, told(user, body));
  await saveNow();
  return answer(who, error, more);
}
