// SPDX-License-Identifier: GPL-3.0-or-later
// For the MT5 Expert Advisor (public/mt5/ApexForexBridge.mq5): the account's
// alerts after the one it has, as plain text (lib/alerts.ts mt5Text). No
// sign-in: the account's bridge key, made on the Alerts page, says whose.
//   GET /api/mt5?key=<key>&after=<id>[&acct=<login>&server=<name>&ver=<v>]
// after=-1 (the EA's first call): no alerts, only the newest id, so that a new
// EA never places old trades.
import { accountExists } from "@/lib/accounts";
import { asUser } from "@/lib/db";
import { alertBox, mt5Text, noteBridge, userOfBridgeKey } from "@/lib/alerts";
import { tradedOnVps } from "@/lib/mt5host";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const text = (body: string, status = 200) =>
  new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

export async function GET(req: Request) {
  const url = new URL(req.url);
  const keyUser = await userOfBridgeKey(url.searchParams.get("key") ?? "");
  const user = keyUser && (await accountExists(keyUser)) ? keyUser : null;
  if (!user) return text("ERR|This key is not one of this site's: make one on the Alerts page and paste it into the EA's AlertKey.\n", 401);
  if (await tradedOnVps((url.searchParams.get("acct") ?? "").trim()))
    return text("ERR|This MT5 account is traded from the Windows VPS now (admin dashboard, MT5 server): take this EA off its chart.\n", 409);
  return asUser(user, async () => {
    const now = Date.now();
    const after = Math.floor(Number(url.searchParams.get("after") ?? "-1"));
    const { next, list } = await alertBox();
    const fresh = Number.isFinite(after) && after >= 0 ? list.filter((a) => a.id > after).slice(0, 50) : [];
    const clip = (k: string) => (url.searchParams.get(k) ?? "").slice(0, 60);
    await noteBridge({ lastSeen: now, account: clip("acct"), server: clip("server"), version: clip("ver") }).catch(() => {});
    return text(mt5Text(fresh, next - 1, now));
  });
}
