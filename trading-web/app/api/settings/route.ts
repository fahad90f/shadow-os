// SPDX-License-Identifier: GPL-3.0-or-later
import { NextResponse } from "next/server";
import { tick } from "@/lib/bot";
import { changeSetting } from "@/lib/settings";
import { chartOfRequest } from "@/lib/chart";
import { buildState } from "@/lib/state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { group?: string; name?: string; value?: unknown };
  const error = await changeSetting(String(body.group ?? ""), String(body.name ?? ""), body.value);
  if (error) return NextResponse.json({ error }, { status: 400 });
  // Another market, interval or rule: the strategy reads the market again now.
  // (On this browser's own strategy timeframe.)
  if (body.group === "market" || body.group === "sbt") await tick(true, chartOfRequest(req).strategy).catch(() => undefined);
  return NextResponse.json({ error: "", state: await buildState(chartOfRequest(req)) });
}
