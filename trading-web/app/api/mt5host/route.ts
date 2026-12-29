// SPDX-License-Identifier: GPL-3.0-or-later
// For the Windows VPS that runs MetaTrader 5 (public/mt5/vps.ps1, lib/mt5host.ts).
//   GET                      the program to install there (nothing secret in it)
//   POST { ask: "work", … }  how its accounts stand; answers what it is to run
//   POST { ask: "start", id } what one account's MT5 is started with
// A POST needs the VPS's key (Authorization: Bearer …), made on the admin
// dashboard; never in the address, where a log would keep it.
import fs from "node:fs";
import path from "node:path";
import { BASE_PATH } from "@/lib/base";
import { hear, isHost, starting } from "@/lib/mt5host";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HEADERS = { "Cache-Control": "no-store" };
// (Windows PowerShell 5.1 reads JSON as Latin-1 unless the answer names its letters.)
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...HEADERS, "Content-Type": "application/json; charset=utf-8" } });

export async function GET(req: Request) {
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host") || new URL(req.url).host;
  const proto = /^(localhost|127\.0\.0\.1)(:|$)/.test(host) ? "http" : "https"; // the key and the MT5 logins never go in the clear
  // The address goes into a script: nothing but a host name and a port.
  if (!/^[a-z0-9.-]+(:\d{1,5})?$/i.test(host)) return json({ error: "Unknown address." }, 400);
  const script = fs.readFileSync(/*turbopackIgnore: true*/ path.join(process.cwd(), "public", "mt5", "vps.ps1"), "utf8")
    .replaceAll("https://trading.apexacademypk.com/trading", `${proto}://${host}${BASE_PATH}`);
  return new Response(script, { headers: { ...HEADERS, "Content-Type": "text/plain; charset=utf-8" } });
}

export async function POST(req: Request) {
  if (!(await isHost(req.headers.get("authorization")))) return json({ error: "This key is not this site's. Make a new one on the admin dashboard (MT5 server) and run the setup again." }, 401);
  const text = await req.text();
  if (text.length > 1_000_000) return json({ error: "Too long." }, 413);
  let body: { ask?: unknown; id?: unknown };
  try {
    body = JSON.parse(text) as typeof body;
  } catch {
    return json({ error: "Not JSON." }, 400);
  }
  if (body?.ask === "work") return json(await hear(body as Parameters<typeof hear>[0]));
  if (body?.ask === "start") {
    const start = await starting(String(body.id ?? ""));
    return start ? json(start) : json({ error: "This account is not run here (any more)." }, 404);
  }
  return json({ error: "Unknown question." }, 400);
}
