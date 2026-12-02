// SPDX-License-Identifier: GPL-3.0-or-later
// What the user does: place the current entry by hand, close a position,
// reset the paper account, resume after a halt.
import { NextResponse } from "next/server";
import { closeByHand, placeByHand, resetAccount, resumeTrading } from "@/lib/bot";
import { buildState } from "@/lib/state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { action?: string; id?: number };
  let error = "";
  switch (body.action) {
    case "place": error = await placeByHand(); break;
    case "close": error = await closeByHand(Number(body.id)); break;
    case "reset": error = await resetAccount(); break;
    case "resume": error = await resumeTrading(); break;
    default: return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  }
  return NextResponse.json({ error, state: await buildState() }, { status: error ? 409 : 200 });
}
