// SPDX-License-Identifier: GPL-3.0-or-later
// The answer with one account's MT5 history: for its own MT5 page and for the
// admin dashboard. ?days=30&market=XAUUSD&by=bot|hand&tz=300&limit=100, and
// &csv=1 for its closed trades as a file.
import { NextResponse } from "next/server";
import { atmText } from "./brand";
import { filterOf } from "./mt5history";
import { mt5History, mt5HistoryCsv } from "./mt5host";

const HEADERS = { "Cache-Control": "no-store" };

export async function historyAnswer(req: Request, user: string): Promise<Response> {
  const now = Date.now(), { filter, limit, csv } = filterOf(req.url, now);
  if (!csv) return NextResponse.json({ now, history: await mt5History(user, filter, limit, now) }, { headers: HEADERS });
  const file = await mt5HistoryCsv(user, filter, now);
  if (!file) return NextResponse.json({ error: "No MT5 account is connected." }, { status: 404, headers: HEADERS });
  const day = new Date(now + filter.tz * 60_000).toISOString().slice(0, 10);
  return new Response(atmText(file.csv), { headers: { ...HEADERS, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="mt5-${file.login}-${day}.csv"` } });
}
