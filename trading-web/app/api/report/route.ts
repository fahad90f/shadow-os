// SPDX-License-Identifier: GPL-3.0-or-later
// Every paper trade as a CSV file (made on live prices; no history).
import { loadAccount } from "@/lib/bot";
import { displayName } from "@/lib/market";
import { reportCsv, storyOf } from "@/lib/report";
import { atmText } from "@/lib/brand";
import { loadSettings } from "@/lib/settings";
import { withUser } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleGET(req: Request) {
  const tz = Number(new URL(req.url).searchParams.get("tz")) || 0; // minutes east of UTC
  const { account } = await loadAccount(await loadSettings());
  const stories = [
    ...account.trades().map((t) => storyOf(t, displayName(t.symbol), false)),
    ...account.positions().map((p) => storyOf(p, displayName(p.symbol), true)),
  ];
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "").replace(/^(\d{8})(\d{6})$/, "$1-$2");
  return new Response(atmText(reportCsv(stories, tz)), {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="trades-${stamp}.csv"`, "Cache-Control": "no-store" },
  });
}

// As the signed-in account (lib/session.ts).
export const GET = withUser(handleGET);
