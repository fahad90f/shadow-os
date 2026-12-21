// SPDX-License-Identifier: GPL-3.0-or-later
// Everything the pages show. Runs the bot first when it is due: while a page
// is open, the bot runs every few seconds.
import { NextResponse } from "next/server";
import { forDevice, noteDevice, tick } from "@/lib/bot";
import { chartOfRequest } from "@/lib/chart";
import { buildState } from "@/lib/state";
import { atmify } from "@/lib/brand";
import { loadSettings } from "@/lib/settings";
import { noteLooking } from "@/lib/db";
import { withUser } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function handleGET(req?: Request) {
  try {
    const browser = req ? chartOfRequest(req) : {};
    noteLooking(); // a page is open: the database is saved as often as with one
    // The bot on this browser's own strategy timeframe; a scheduler runs every
    // browser's (noteDevice).
    await noteDevice(browser.device, forDevice(await loadSettings(), browser.strategy).interval);
    await tick(false, browser.strategy);
    return NextResponse.json(atmify(await buildState(browser)));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

// As the signed-in account (lib/session.ts).
export const GET = withUser(handleGET);
