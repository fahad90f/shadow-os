// SPDX-License-Identifier: GPL-3.0-or-later
// What the user does: place the current entry by hand, close a position,
// reset the paper account, resume after a halt. (Taking a closed trade off
// the history is on the admin dashboard, behind ADMIN_PASSWORD.)
import { NextResponse } from "next/server";
import { closeByHand, placeByHand, resetAccount, resumeTrading } from "@/lib/bot";
import { databaseStatus, saveNow } from "@/lib/db";
import { chartOfRequest } from "@/lib/chart";
import { sendDiscord } from "@/lib/discord";
import { buildState } from "@/lib/state";
import { withUser } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function handlePOST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { action?: string; id?: number };
  let error = "";
  const chart = chartOfRequest(req); // this browser's chart
  switch (body.action) {
    case "place": error = await placeByHand(chart.symbol, chart.strategy); break;
    case "close": error = await closeByHand(Number(body.id)); break;
    case "reset": error = await resetAccount(); break;
    case "resume": error = await resumeTrading(); break;
    case "save": break; // just save (below)
    default: return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  }
  // What the user did is kept at once, and said in the Discord channel (not waited for).
  await saveNow();
  void sendDiscord();
  if (body.action === "save") error = databaseStatus().error; // never "Saved." when it was not
  return NextResponse.json({ error, state: await buildState(chart) }, { status: error ? 409 : 200 });
}

// As the signed-in account (lib/session.ts).
export const POST = withUser(handlePOST);
