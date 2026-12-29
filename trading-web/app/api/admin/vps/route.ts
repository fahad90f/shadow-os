// SPDX-License-Identifier: GPL-3.0-or-later
// How both servers stand (lib/vps.ts), for the admin dashboard; only with the
// admin cookie. It reads and changes nothing.
import { NextResponse } from "next/server";
import { denied } from "@/lib/adminapi";
import { vpsView } from "@/lib/vps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const no = await denied(req);
  if (no) return no;
  return NextResponse.json({ error: "", vps: await vpsView() }, { headers: { "Cache-Control": "no-store" } });
}
