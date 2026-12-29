// SPDX-License-Identifier: GPL-3.0-or-later
// For a timer (cron-job.org, Vercel's scheduler …): runs the bot with no page
// open, on every timeframe the browsers chose. Who may call it, and with
// what: lib/timer.ts.
import { NextResponse } from "next/server";
import { tickOne, tickPlan, tickScheduled } from "@/lib/bot";
import { noteSite } from "@/lib/siteserver";
import { noteTimerCall, timerCaller } from "@/lib/timer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

// The outside calls (fetch) a run makes: a Worker on Cloudflare's Free plan
// may make 50 per request.
async function counted<T>(work: () => Promise<T>): Promise<{ result: T; calls: number }> {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = ((...args: Parameters<typeof fetch>) => {
    calls++;
    return original(...args);
  }) as typeof fetch;
  try {
    return { result: await work(), calls };
  } finally {
    globalThis.fetch = original;
  }
}

async function handle(req: Request) {
  const caller = timerCaller(req);
  if (!caller.allowed) return answer({ error: caller.why }, 401);
  const now = Date.now();
  const url = new URL(req.url);
  // In pieces (a timer on Cloudflare's Free plan): ?plan=1 says which account
  // runs which timeframes on which markets; ?user=…&interval=…[&market=…]
  // runs one of them.
  if (url.searchParams.get("plan")) {
    await noteTimerCall(now);
    return answer({ ok: true, plan: await tickPlan(), time: now });
  }
  const user = url.searchParams.get("user") ?? "";
  const interval = url.searchParams.get("interval") ?? "";
  const market = url.searchParams.get("market") ?? "";
  if (user && interval) {
    try {
      const { result, calls } = await counted(() => tickOne(user, interval, market));
      return answer({ ok: !result.error, ran: result.ran, error: result.error, user, interval, market, subrequests: calls, time: now });
    } catch (e) {
      // Said in the answer (the timer logs it), not only in the server's log.
      const err = e as Error;
      console.error(`tick ${user}/${interval}:`, err);
      return answer({ ok: false, ran: false, error: `${err.name}: ${err.message}`, user, interval, time: now }, 500);
    }
  }
  await noteTimerCall(now);
  await noteSite(now); // how busy this server is, for the admin dashboard
  // Every strategy timeframe the browsers chose (each browser sets its own).
  const result = await tickScheduled();
  return answer({ ok: !result.error, ran: result.ran, error: result.error, intervals: result.intervals, accounts: result.accounts.length, time: now });
}

export const GET = handle;
export const POST = handle;
