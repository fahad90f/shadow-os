// SPDX-License-Identifier: GPL-3.0-or-later
//
// Take an entry the bot recorded as missed, afterwards.
//
// The bot never buys late: an entry whose candle closed before it looked again
// is written down as "Missed" and left alone. This places such an entry on the
// account's paper account afterwards, as the trade the bot would have made had
// it looked in time, NOT as a trade at the price now (lib/bot.ts takeMissed()):
//   - at the setup's own entry price and time, with its own stop and target,
//     sized by the account's risk rules;
//   - only when nothing would have held it back at its entry (news, the trading
//     hours, a QML against it, its Level 2 broken) and the account was free on
//     that market and timeframe;
//   - followed from its entry on the real one-minute prices since: closed where
//     the price reached its stop or its target first, at the minute it did, or
//     left open for the bot to follow from here;
//   - marked: the trade's story, the log and the setup say it was taken
//     afterwards. Its alert carries the entry's time, so the MT5 bridge and the
//     cTrader copier do not place it late.
// It runs under the account's own run lock, so it never crosses a run of the bot.
//
// Run it ON THE SERVER, where DATABASE_URL and the price service's token are in
// the environment (as `apexforex accounts` and the backtest are run).
//
//   npx tsx scripts/take-missed.ts --user 5waves --list
//   npx tsx scripts/take-missed.ts --user 5waves --market XAUUSD
//   npx tsx scripts/take-missed.ts --user 5waves --market XAUUSD --commit
//
// --interval <5m>: the timeframe, on an account that trades more than one.
// --setup <id>: which entry, when several are on record as missed on the market.
// Without --commit it changes nothing and only prints what it would do (a dry run).

import { asUser } from "../lib/db";
import { accountExists } from "../lib/accounts";
import { loadSettings } from "../lib/settings";
import { missedEntries, scanList, strategyIntervals, takeMissed, type MissedEntry, type TakenAfterwards } from "../lib/bot";
import { displayName } from "../lib/market";

function arg(name: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : "";
}
const flag = (name: string) => process.argv.includes(`--${name}`);
const utc = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;
const num = (x: number) => String(+x.toPrecision(8));
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

function line(m: MissedEntry): string {
  return `${displayName(m.symbol)} ${m.interval}  ${m.model} ${m.side}  entry ${num(m.entry)} at ${utc(m.entryTime)}  stop ${num(m.stop)}  target ${num(m.target)}  now: ${m.status}\n      id: ${m.id}`;
}

function report(t: TakenAfterwards): void {
  console.log(`${t.committed ? "TAKEN" : "DRY RUN (nothing written)"}: ${t.model} ${t.side} on ${displayName(t.symbol)} ${t.interval}`);
  console.log(`  setup:     ${t.id} (now: ${t.status})`);
  console.log(`  entry:     ${num(t.entry)} at ${utc(t.entryTime)}`);
  console.log(`  stop:      ${num(t.stop)}${t.stopNow !== t.stop ? `  (moved to ${num(t.stopNow)} by the trailing stop)` : ""}`);
  console.log(`  target:    ${num(t.target)}`);
  console.log(`  size:      ${t.lots}, ${t.riskAmount.toFixed(2)} USD at risk at the stop`);
  console.log(`  followed:  to the minute of ${utc(t.followedTo)}, last price ${num(t.last)}`);
  console.log(t.result === "open"
    ? `  result:    OPEN (position ${t.positionId}), standing at ${t.pnl >= 0 ? "+" : ""}${t.pnl.toFixed(2)} USD at the last price`
    : `  result:    CLOSED, ${t.result}, at ${num(t.exit)} in the minute to ${utc(t.closedAt)}: ${t.pnl >= 0 ? "+" : ""}${t.pnl.toFixed(2)} USD`);
  console.log("  the log:");
  for (const text of t.log) console.log(`    ${text}`);
}

async function main() {
  const user = arg("user").toLowerCase();
  if (!user) throw new Error("say which account: --user <name>");
  if (!(await accountExists(user))) throw new Error(`there is no account "${user}"`);
  const market = arg("market").toUpperCase();
  const interval = arg("interval");
  const commit = flag("commit");

  await asUser(user, async () => {
    const settings = await loadSettings();
    const frames = await strategyIntervals(settings);
    if (flag("list") || !market) {
      let found = 0;
      for (const frame of interval ? [interval] : frames)
        for (const symbol of scanList(settings))
          for (const m of await missedEntries(symbol, frame)) {
            found++;
            console.log(line(m));
          }
      console.log(found ? `\n${found} on record as missed on ${user}'s charts. Take one with --market <symbol>${frames.length > 1 ? " --interval <timeframe>" : ""} (add --commit to write it).`
        : `No entry is on record as missed on ${user}'s charts.`);
      return;
    }
    if (interval && !frames.includes(interval)) throw new Error(`${user} does not trade the ${interval} timeframe (it trades ${frames.join(", ")})`);
    const frame = interval || (frames.length === 1 ? frames[0] : "");
    if (!frame) throw new Error(`${user} trades ${frames.join(", ")}: say which with --interval`);
    // The bot's own run holds the lock for a few seconds at a time: wait for it.
    for (let tries = 0; ; tries++) {
      const r = await takeMissed(market, frame, arg("setup"), commit);
      if (r.taken) {
        report(r.taken);
        return;
      }
      if (!/busy/.test(r.error) || tries >= 90) throw new Error(r.error);
      await sleep(1000);
    }
  });
}

main().then(() => process.exit(0), (e) => { console.error(`\nNot taken: ${(e as Error).message}`); process.exit(1); });
