// SPDX-License-Identifier: GPL-3.0-or-later
//
// Show every bot account and why it is or isn't trading: whether the scheduler
// runs it (BOT_ACCOUNTS), which timeframes it trades, auto-trade, its open
// positions and closed trades, whether it is halted, when the bot last ran it,
// and its newest activity line. Read-only; it changes nothing.
//
// Run it ON THE SERVER (see `apexforex accounts`); it needs DATABASE_URL, and
// it reads BOT_ACCOUNTS to show which accounts the scheduler actually runs.
//
//   npx tsx scripts/accounts-status.ts

import { accountList, activity, asUser, getJson } from "../lib/db";
import { botAccounts, botOnly } from "../lib/accounts";
import { loadSettings } from "../lib/settings";
import { loadAccount, scanList, strategyIntervals } from "../lib/bot";

function ago(ms: number): string {
  if (!(ms > 0)) return "never";
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 90) return `${s}s ago`;
  if (s < 5400) return `${Math.round(s / 60)}m ago`;
  if (s < 129600) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

async function main() {
  const run = new Set(await botAccounts());
  const only = botOnly();
  const rows = await accountList();

  console.log(`Scheduler runs: ${only ? `BOT_ACCOUNTS = ${only.join(", ")}` : "every account (BOT_ACCOUNTS not set)"}`);
  console.log("");

  for (const a of rows) {
    const name = a.username;
    await asUser(name, async () => {
      const s = await loadSettings();
      const acc = await loadAccount(s);
      const intervals = await strategyIntervals(s);
      let lastRun = 0;
      for (const iv of intervals) lastRun = Math.max(lastRun, await getJson<number>(`bot:lastRun:${iv}`, 0));
      const last = (await activity(1))[0];
      const scheduled = run.has(name);
      console.log(`${scheduled ? "●" : "○"} ${name}`);
      console.log(`    scheduler:  ${scheduled ? "YES — the bot runs this account" : "NO — skipped (not in BOT_ACCOUNTS)"}`);
      console.log(`    timeframes: ${intervals.join(", ") || "(none)"}    auto-trade: ${s.autoTrade ? "on" : "OFF"}    source: ${s.source}`);
      console.log(`    markets:    ${scanList(s).join(", ")}`);
      console.log(`    positions:  ${acc.account.positionCount()} open, ${acc.account.tradeCount()} closed${acc.halted ? "    HALTED (drawdown limit)" : ""}`);
      console.log(`    last run:   ${ago(lastRun)}${last ? `    last log (${ago(last.time)}): ${last.text.slice(0, 90)}` : "    no activity yet"}`);
      console.log("");
    });
  }

  const problems = rows.filter((a) => run.has(a.username)).length;
  console.log(`${rows.length} accounts, ${problems} run by the scheduler.`);
}

main().catch((e) => { console.error(`\nFailed: ${(e as Error).message}`); process.exit(1); });
