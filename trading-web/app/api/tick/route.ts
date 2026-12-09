// SPDX-License-Identifier: GPL-3.0-or-later
// For a timer (cron-job.org, Vercel's scheduler …): runs the bot with no page
// open, on every timeframe the browsers chose. Who may call it, and with
// what: lib/timer.ts.
import { NextResponse } from "next/server";
import { tickScheduled } from "@/lib/bot";
import { noteTimerCall, timerCaller } from "@/lib/timer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function handle(req: Request) {
  const caller = timerCaller(req);
  if (!caller.allowed) return answer({ error: caller.why }, 401);
  const now = Date.now();
  await noteTimerCall(now);
  // Every strategy timeframe the browsers chose (each browser sets its own).
  const result = await tickScheduled();
  return answer({ ok: !result.error, ran: result.ran, error: result.error, intervals: result.intervals, accounts: result.accounts.length, time: now });
}

export const GET = handle;
export const POST = handle;
