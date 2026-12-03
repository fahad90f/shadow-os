// SPDX-License-Identifier: GPL-3.0-or-later
// For a scheduler (Vercel Cron, cron-job.org …): runs the bot without a page
// open. With CRON_SECRET set, the call needs "Authorization: Bearer <secret>"
// (what Vercel Cron sends) or ?secret=<secret>.
import { NextResponse } from "next/server";
import { tickScheduled } from "@/lib/bot";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function handle(req: Request) {
  const secret = (process.env.CRON_SECRET ?? "").trim();
  if (secret) {
    const url = new URL(req.url);
    const given = req.headers.get("authorization") === `Bearer ${secret}` || url.searchParams.get("secret") === secret;
    if (!given) return NextResponse.json({ error: "Not allowed." }, { status: 401 });
  } else if (process.env.APP_PASSWORD) {
    return NextResponse.json({ error: "Set CRON_SECRET to call the bot from a scheduler." }, { status: 401 });
  }
  // Every strategy timeframe the browsers chose (each browser sets its own).
  const result = await tickScheduled();
  return NextResponse.json({ ok: !result.error, ran: result.ran, error: result.error, intervals: result.intervals, time: Date.now() });
}

export const GET = handle;
export const POST = handle;
