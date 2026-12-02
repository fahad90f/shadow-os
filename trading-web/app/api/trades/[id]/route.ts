// SPDX-License-Identifier: GPL-3.0-or-later
// The full story of one paper trade (open or closed).
import { NextResponse } from "next/server";
import { loadAccount } from "@/lib/bot";
import { displayName } from "@/lib/market";
import { storyOf } from "@/lib/report";
import { loadSettings } from "@/lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const id = Number((await ctx.params).id);
  const { account } = await loadAccount(await loadSettings());
  const open = account.positions().find((p) => p.id === id);
  if (open) return NextResponse.json(storyOf(open, displayName(open.symbol), true));
  const closed = account.trades().find((t) => t.id === id);
  if (closed) return NextResponse.json(storyOf(closed, displayName(closed.symbol), false));
  return NextResponse.json({ error: "No such trade." }, { status: 404 });
}
