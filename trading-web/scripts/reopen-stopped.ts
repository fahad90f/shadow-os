// SPDX-License-Identifier: GPL-3.0-or-later
//
// Open a trade again that the bot closed at its stop, with its stop where it
// should have been (lib/bot.ts reopenStopped()).
//
// The close is undone on the paper account: the trade comes off the history,
// the balance gets back what the stop took, and the trade goes on from its own
// entry, the same size, with the new stop. It is followed on the real
// one-minute prices since the entry, as the bot follows every position: open
// again when the price reached neither the new stop nor the target, or closed
// where it reached its target (or the trailing stop) first. It is refused when
// the price reached the new stop too (that would only be a larger loss), when
// the account is in a trade on that market and timeframe, or has traded it
// again since. Marked in the trade's story, the log and the setup's record. Its
// alert carries the entry's time, so the MT5 bridge and the cTrader copier do
// not place it late: a copy that was closed at a broker stays closed.
//
// Run it ON THE SERVER (as `apexforex take-missed` is run).
//
//   npx tsx scripts/reopen-stopped.ts --all --market EURUSD --interval 5m --model 3 --side buy --stop 1.06703
//   npx tsx scripts/reopen-stopped.ts --all --market EURUSD --interval 5m --model 3 --side buy --stop 1.06703 --commit
//   npx tsx scripts/reopen-stopped.ts --user fahad --market EURUSD --interval 5m --stop 1.06703 --trade 41 --commit
//
// --user <name> or --all (every account that trades that timeframe).
// --hours <n>: only a stop of the last n hours (24 by default): never an old trade by mistake.
// --entry <price>: only the trade entered at that price.  --trade <number>: that trade.
// Without --commit it changes nothing and prints what it would do (a dry run).

import { accountList, asUser } from "../lib/db";
import { accountExists } from "../lib/accounts";
import { loadSettings } from "../lib/settings";
import { reopenStopped, strategyIntervals, type Reopened } from "../lib/bot";
import { displayName } from "../lib/market";

function arg(name: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : "";
}
const flag = (name: string) => process.argv.includes(`--${name}`);
const utc = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;
const num = (x: number) => String(+x.toPrecision(8));
const money = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(2)} USD`;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

function report(user: string, r: Reopened): void {
  console.log(`${r.committed ? "OPENED AGAIN" : "DRY RUN (nothing written)"}  ${user}: ${r.model} ${r.side} on ${displayName(r.symbol)} ${r.interval}, trade ${r.tradeId}`);
  console.log(`  entry:     ${num(r.entry)} at ${utc(r.entryTime)}, ${r.lots}`);
  console.log(`  was:       stopped at ${num(r.oldExit)} (its stop ${num(r.oldStop)}) at ${utc(r.oldClosedAt)}: ${money(r.oldPnl)}`);
  console.log(`  new stop:  ${num(r.newStop)} (${r.riskAmount.toFixed(2)} USD at risk there); target ${num(r.target)}`);
  console.log(`  since:     lowest ${num(r.lowest)}, highest ${num(r.highest)}, last ${num(r.last)} (to the minute of ${utc(r.followedTo)})`);
  console.log(r.result === "open"
    ? `  result:    OPEN again, standing at ${money(r.pnl)} at the last price${r.stopNow !== r.newStop ? `; its stop has moved to ${num(r.stopNow)}` : ""}`
    : `  result:    CLOSED since, ${r.result}, at ${num(r.exit)} in the minute to ${utc(r.closedAt)}: ${money(r.pnl)}`);
}

async function one(user: string, market: string, interval: string, stop: number, commit: boolean, quietIfNone: boolean): Promise<"done" | "none" | "refused"> {
  return asUser(user, async () => {
    const frames = await strategyIntervals(await loadSettings());
    if (interval && !frames.includes(interval)) {
      if (!quietIfNone) console.log(`-- ${user}: does not trade the ${interval} timeframe (it trades ${frames.join(", ")})`);
      return "none" as const;
    }
    const frame = interval || (frames.length === 1 ? frames[0] : "");
    if (!frame) { console.log(`-- ${user}: trades ${frames.join(", ")}: say which with --interval`); return "refused" as const; }
    const hours = Number(arg("hours")) > 0 ? Number(arg("hours")) : 24;
    const side = arg("side").toLowerCase();
    const opts = {
      tradeId: Number(arg("trade")) || undefined, model: arg("model") || undefined, side: side === "buy" || side === "sell" ? (side as "buy" | "sell") : undefined,
      entry: Number(arg("entry")) || undefined, closedAfter: Date.now() - hours * 3_600_000,
    };
    // The bot's own run holds the lock for a few seconds at a time: wait for it.
    for (let tries = 0; ; tries++) {
      const r = await reopenStopped(market, frame, stop, opts, commit);
      if (r.reopened) { report(user, r.reopened); return "done" as const; }
      if (/busy/.test(r.error) && tries < 90) { await sleep(1000); continue; }
      if (/^No .*trade closed at its stop is on record/.test(r.error)) {
        if (!quietIfNone) console.log(`-- ${user}: ${r.error}`);
        return "none" as const;
      }
      console.log(`!! ${user}: NOT opened again. ${r.error}`);
      return "refused" as const;
    }
  });
}

async function main() {
  const market = arg("market").toUpperCase();
  const stop = Number(arg("stop"));
  if (!market) throw new Error("say which market: --market EURUSD");
  if (!(stop > 0)) throw new Error("say the new stop: --stop 1.06703");
  const interval = arg("interval");
  const commit = flag("commit");
  const users = flag("all") ? (await accountList()).map((a) => a.username) : [arg("user").toLowerCase()].filter(Boolean);
  if (!users.length) throw new Error("say which account: --user <name>, or --all");
  if (!flag("all") && !(await accountExists(users[0]))) throw new Error(`there is no account "${users[0]}"`);
  const tally = { done: 0, none: 0, refused: 0 };
  for (const user of users) tally[await one(user, market, interval, stop, commit, flag("all"))]++;
  console.log(`\n${commit ? "Opened again" : "Would be opened again"} on ${tally.done} account${tally.done === 1 ? "" : "s"}; refused on ${tally.refused}; no such trade on ${tally.none}.`);
  if (!commit && tally.done) console.log("Nothing was written. Add --commit to do it.");
}

main().then(() => process.exit(0), (e) => { console.error(`\nNot done: ${(e as Error).message}`); process.exit(1); });
