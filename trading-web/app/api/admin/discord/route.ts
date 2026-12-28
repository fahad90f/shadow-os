// SPDX-License-Identifier: GPL-3.0-or-later
// The Discord channel of the setup alerts (only with the admin cookie): how it
// stands (GET), and POST { action: "connect", url } | { action: "disconnect" }
// | { action: "test" } | { action: "change", name, value }. The webhook's
// address is taken in and never given out.
import { NextResponse } from "next/server";
import { denied } from "@/lib/adminapi";
import { strategyIntervals } from "@/lib/bot";
import { asUser, saveNow } from "@/lib/db";
import { changeDiscord, connectDiscord, disconnectDiscord, discordView, testDiscord } from "@/lib/discord";
import { loadSettings } from "@/lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// 'offered': the timeframes the followed account trades, to choose from.
const answer = async (error = "") => {
  const view = await discordView();
  const offered = await asUser(view.account, async () => strategyIntervals(await loadSettings()));
  return NextResponse.json({ error, discord: { ...view, offered } }, { status: error ? 400 : 200, headers: { "Cache-Control": "no-store" } });
};

export async function GET(req: Request) {
  return (await denied(req)) ?? answer();
}

export async function POST(req: Request) {
  const no = await denied(req);
  if (no) return no;
  const body = (await req.json().catch(() => ({}))) as { action?: unknown; url?: unknown; name?: unknown; value?: unknown };
  let error = "";
  if (body.action === "connect") error = await connectDiscord(String(body.url ?? ""));
  else if (body.action === "disconnect") await disconnectDiscord();
  else if (body.action === "test") error = await testDiscord();
  else if (body.action === "change") error = await changeDiscord(String(body.name ?? ""), body.value);
  else error = "Unknown action.";
  await saveNow();
  return answer(error);
}
