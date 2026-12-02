// SPDX-License-Identifier: GPL-3.0-or-later
// Everything the pages show. Runs the bot first when it is due: while a page
// is open, the bot runs every few seconds.
import { NextResponse } from "next/server";
import { tick } from "@/lib/bot";
import { buildState } from "@/lib/state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET() {
  try {
    await tick(false);
    return NextResponse.json(await buildState());
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
