// SPDX-License-Identifier: GPL-3.0-or-later
// The MT5 history of one account (?user=…), only with the admin cookie.
import { denied, whose } from "@/lib/adminapi";
import { historyAnswer } from "@/lib/mt5historyapi";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return (await denied(req)) ?? historyAnswer(req, await whose(req));
}
