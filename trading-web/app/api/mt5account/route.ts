// SPDX-License-Identifier: GPL-3.0-or-later
// The MT5 page: the signed-in account's own MetaTrader 5 on the Windows VPS
// (lib/mt5host.ts). GET: how it stands; POST { action: "login", login, server,
// password, installer } | { action: "change", name, value } | { action:
// "remove" }. Whose MT5 it is comes from the session only: nothing a call says
// can reach another account's. The password is taken in and never given out.
// Once it is connected, its login is the admin's to change or remove.
import { NextResponse } from "next/server";
import { minutes } from "@/lib/authstore";
import { currentUser, log, saveNow } from "@/lib/db";
import { hourly } from "@/lib/limits";
import { changeMt5, forgetMt5, ownMt5, setLogin } from "@/lib/mt5host";
import { withUser } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LOGINS = 8, CHANGES = 60; // an hour: each one starts an MT5 again, or signs in at a broker

const answer = async (error = "", status = error ? 400 : 200) =>
  NextResponse.json({ error, now: Date.now(), mt5: await ownMt5(currentUser()) }, { status, headers: { "Cache-Control": "no-store" } });

async function handlePOST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const user = currentUser(), action = body.action;
  if (action !== "login" && action !== "change" && action !== "remove") return answer("Unknown action.");
  if (!(await ownMt5(user)).ready) return answer("MetaTrader 5 cannot be connected here yet: the site's owner has to set up its server first.");
  // Switching new trades off, removing an MT5 that is not connected yet and going on after a drawdown halt are always possible.
  const always = action === "remove" || (action === "change" && ((body.name === "trading" && body.value === false) || body.name === "resume"));
  const turn = always ? null : action === "login" ? hourly("mt5login", user, LOGINS) : hourly("mt5change", user, CHANGES);
  if (turn?.wait) return answer(`Too many changes in an hour. Try again in ${minutes(turn.wait)} minutes.`, 429);
  const before = (await ownMt5(user)).account;
  let error = "";
  if (action === "login") error = await setLogin(user, body, Date.now(), true);
  else if (action === "change") error = await changeMt5(user, String(body.name ?? ""), body.value);
  else error = await forgetMt5(user, true);
  if (error) turn?.undo();
  else {
    const { account } = await ownMt5(user);
    if (account.login !== before.login || account.server !== before.server) await log("info", account.login ? `MT5: account ${account.login} at ${account.server} connected.` : `MT5: account ${before.login} disconnected.`);
    else if (account.trading !== before.trading) await log("info", `MT5: new trades on account ${account.login} switched ${account.trading ? "on" : "off"}.`);
  }
  await saveNow();
  return answer(error);
}

export const GET = withUser(async () => answer());
export const POST = withUser(handlePOST);
