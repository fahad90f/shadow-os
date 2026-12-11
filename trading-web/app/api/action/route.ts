// SPDX-License-Identifier: GPL-3.0-or-later
// What the user does: place the current entry by hand, close a position,
// place or cancel a limit order, reset the paper account, resume after a halt. (Taking a closed trade off
// the history is on the admin dashboard, behind ADMIN_PASSWORD.)
import { NextResponse } from "next/server";
import { addPending, cancelPending, closeByHand, placeByHand, resetAccount, resumeTrading } from "@/lib/bot";
import { databaseStatus, saveNow } from "@/lib/db";
import { chartOfRequest } from "@/lib/chart";
import { buildState } from "@/lib/state";
import { withUser } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function handlePOST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as {
    action?: string; id?: number; symbol?: string; side?: string; entry?: number; stop?: number; takeProfit?: number; interval?: string; note?: string;
  };
  let error = "";
  const chart = chartOfRequest(req); // this browser's chart
  switch (body.action) {
    case "place": error = await placeByHand(chart.symbol, chart.strategy); break;
    case "close": error = await closeByHand(Number(body.id)); break;
    case "order":
      error = body.side !== "buy" && body.side !== "sell" ? "Choose buy or sell."
        : await addPending({ symbol: String(body.symbol ?? chart.symbol ?? ""), long: body.side === "buy", entry: Number(body.entry), stop: Number(body.stop),
                             takeProfit: Number(body.takeProfit), interval: body.interval ?? chart.strategy, note: body.note });
      break;
    case "cancel-order": error = await cancelPending(Number(body.id)); break;
    case "reset": error = await resetAccount(); break;
    case "resume": error = await resumeTrading(); break;
    case "save": break; // just save (below)
    default: return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  }
  // What the user did is kept at once.
  await saveNow();
  if (body.action === "save") error = databaseStatus().error; // never "Saved." when it was not
  return NextResponse.json({ error, state: await buildState(chart) }, { status: error ? 409 : 200 });
}

// As the signed-in account (lib/session.ts).
export const POST = withUser(handlePOST);
