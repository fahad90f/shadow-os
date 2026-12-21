// SPDX-License-Identifier: GPL-3.0-or-later
// The Alerts page: the account's alerts, its MT5 bridge key (made here, shown
// once) and when the MT5 Expert Advisor last read them (lib/alerts.ts).
import { NextResponse } from "next/server";
import { alertBox, bridgeSeen, keyInfo, newBridgeKey, revokeBridgeKey } from "@/lib/alerts";
import { atmify } from "@/lib/brand";
import { currentUser } from "@/lib/db";
import { withUser } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleGET() {
  const [{ list }, key, bridge] = await Promise.all([alertBox(), keyInfo(), bridgeSeen()]);
  // The alert feed is shown as "ATM" like the rest of the interface; the stored
  // alerts and the MT5 bridge protocol keep "SBT Model " unchanged.
  return NextResponse.json({ alerts: atmify(list.slice(-150).reverse()), key, bridge, now: Date.now() }, { headers: { "Cache-Control": "no-store" } });
}

async function handlePOST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { action?: string };
  if (body.action === "new-key") return NextResponse.json({ error: "", key: await newBridgeKey(currentUser()), info: await keyInfo() });
  if (body.action === "revoke") {
    await revokeBridgeKey();
    return NextResponse.json({ error: "", info: await keyInfo() });
  }
  return NextResponse.json({ error: "Unknown action." }, { status: 400 });
}

export const GET = withUser(handleGET);
export const POST = withUser(handlePOST);
