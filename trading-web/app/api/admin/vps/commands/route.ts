// SPDX-License-Identifier: GPL-3.0-or-later
// Commands on the Windows VPS, from the admin dashboard's VPS page
// (lib/vpscommands.ts). Being signed in is not enough: the admin password (and
// the authenticator's code) is typed once more, which opens the commands for
// this session until a quarter of an hour after the last one.
//   GET ?id=                      the commands so far, and what that one wrote
//   POST {action:"unlock", password, code}   {action:"lock"}
//   POST {action:"run", text}     {action:"stop"}     {action:"clear"}
import { NextResponse } from "next/server";
import { ADMIN_COOKIE, cookieOf } from "@/lib/admin";
import { adminTries, denied, unproven } from "@/lib/adminapi";
import { consoleUntil, noteSuccess, openConsole } from "@/lib/authstore";
import { saveNow } from "@/lib/db";
import { commandsRefused } from "@/lib/mt5host";
import { clearCommands, commandsView, runCommand, stopCommand } from "@/lib/vpscommands";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function view(req: Request, id = "", extra: Record<string, unknown> = {}) {
  const until = await consoleUntil(cookieOf(req, ADMIN_COOKIE));
  return answer({ error: "", until, refused: await commandsRefused(), commands: until ? await commandsView(id) : null, ...extra });
}

export async function GET(req: Request) {
  return (await denied(req)) ?? view(req, new URL(req.url).searchParams.get("id") ?? "");
}

export async function POST(req: Request) {
  const no = await denied(req);
  if (no) return no;
  const body = ((await req.json().catch(() => null)) ?? {}) as { action?: unknown; password?: unknown; code?: unknown; text?: unknown };
  const sid = cookieOf(req, ADMIN_COOKIE);
  if (body.action === "unlock") {
    // (403, not 401: the session itself is fine.)
    const wrong = await unproven(req, body);
    if (wrong) return wrong.status === 401 ? answer(await wrong.json(), 403) : wrong;
    await noteSuccess(adminTries(req));
    await openConsole(sid, true);
    return view(req);
  }
  if (body.action === "lock") {
    await openConsole(sid, false);
    return view(req);
  }
  if (!(await consoleUntil(sid))) return answer({ error: "The commands are locked: type the admin password again.", until: 0 }, 403);
  if (body.action === "run") {
    const refused = await commandsRefused();
    if (refused) return answer({ error: refused }, 409);
    const { error, id } = await runCommand(body.text);
    if (error) return answer({ error }, 400);
    await openConsole(sid, true);
    await saveNow();
    return view(req, id);
  }
  if (body.action === "stop") {
    const error = await stopCommand();
    return error ? answer({ error }, 400) : view(req);
  }
  if (body.action === "clear") {
    await clearCommands();
    await saveNow();
    return view(req);
  }
  return answer({ error: "Unknown action." }, 400);
}
