// SPDX-License-Identifier: GPL-3.0-or-later
// The full story of one paper trade (open or closed).
import { NextResponse } from "next/server";
import { loadAccount } from "@/lib/bot";
import { displayName } from "@/lib/market";
import { storyOf } from "@/lib/report";
import { atmify } from "@/lib/brand";
import { loadSettings } from "@/lib/settings";
import { withUser } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleGET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const id = Number((await ctx.params).id);
  const { account } = await loadAccount(await loadSettings());
  const open = account.positions().find((p) => p.id === id);
  if (open) return NextResponse.json(atmify(storyOf(open, displayName(open.symbol), true)));
  const closed = account.trades().find((t) => t.id === id);
  if (closed) return NextResponse.json(atmify(storyOf(closed, displayName(closed.symbol), false)));
  return NextResponse.json({ error: "No such trade." }, { status: 404 });
}

// As the signed-in account (lib/session.ts).
export const GET = withUser(handleGET);
