// SPDX-License-Identifier: GPL-3.0-or-later
import { RULES, take } from "@/lib/limits";
import { currentUser } from "@/lib/db";
import { NextResponse } from "next/server";
import { tick } from "@/lib/bot";
import { changeSetting } from "@/lib/settings";
import { chartOfRequest } from "@/lib/chart";
import { buildState } from "@/lib/state";
import { withUser } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function handlePOST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { group?: string; name?: string; value?: unknown };
  // A pathological value (e.g. a deeply nested array) must not 500: a bad value is a 400.
  let error: string;
  try {
    error = await changeSetting(String(body.group ?? ""), String(body.name ?? ""), body.value);
  } catch {
    return NextResponse.json({ error: "That value is not accepted." }, { status: 400 });
  }
  if (error) return NextResponse.json({ error }, { status: 400 });
  // Another market, interval or rule: the strategy reads the market again now.
  // (On this browser's own strategy timeframe.)
  // At most a few forced runs a minute (lib/limits.ts); the timer runs it anyway.
  if ((body.group === "market" || body.group === "sbt") && take("forcedRun", currentUser(), RULES.forcedRun))
    await tick(true, chartOfRequest(req).strategy).catch(() => undefined);
  return NextResponse.json({ error: "", state: await buildState(chartOfRequest(req)) });
}

// As the signed-in account (lib/session.ts).
export const POST = withUser(handlePOST);
