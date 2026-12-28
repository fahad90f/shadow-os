// SPDX-License-Identifier: GPL-3.0-or-later
//
// Add to an account's history a closed trade another account of the site made
// today and this one did not (lib/addtrade.ts): the same entry, exit and times,
// this account's own size, marked as added by hand. Prints why the bot had not
// taken it. Without --commit it changes nothing (a dry run). A trade the
// account's daily loss limit refuses is added only with --over-daily-limit, on
// its owner's word.
//
// --today instead of --trade: every closed trade the other account opened today
// (UTC), one after the other as they closed. The ones this account cannot have
// (it was in a trade on that market and timeframe, its risk rules) are said and
// left out, and so are the ones still open. A dry run weighs each by itself, on
// the account as it is now. --at-stop: a trade that was closed past its stop is
// added at the stop, so that it loses this account's risk per trade and no more.
//
// Run it ON THE SERVER (as `apexforex take-missed` is run).
//
//   npx tsx scripts/add-trade.ts --user account120 --from fahad --trade 142
//   npx tsx scripts/add-trade.ts --user account120 --from fahad --trade 142 --commit
//   npx tsx scripts/add-trade.ts --user account120 --from fahad --today
import { asUser } from "../lib/db";
import { accountExists } from "../lib/accounts";
import { addTrade, openedToday, pastStop } from "../lib/addtrade";
import { loadAccount } from "../lib/bot";
import { displayName } from "../lib/market";
import { loadSettings } from "../lib/settings";
import type { Trade } from "../lib/core";

function arg(name: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : "";
}
const utc = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;
const money = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(2)} USD`;
const num = (x: number) => String(+x.toPrecision(8));

async function main() {
  const user = arg("user").toLowerCase(), from = arg("from").toLowerCase(), id = Number(arg("trade"));
  const has = (name: string) => process.argv.includes(`--${name}`);
  const commit = has("commit"), today = has("today");
  if (!user || !from || today === id > 0) throw new Error("say --user <account> --from <account>, and --trade <its trade's number> or --today");
  for (const u of [user, from]) if (!(await accountExists(u))) throw new Error(`there is no account "${u}"`);
  if (user === from) throw new Error("--user and --from are the same account");
  const theirs = await asUser(from, async () => (await loadAccount(await loadSettings())).account);

  const add = (t: Trade) => asUser(user, async () => {
    const past = pastStop(t);
    if (past > 0) console.log(`  (${from}'s trade ${t.id} closed at ${num(t.exit)}, past its stop ${num(t.stop)}: it lost ${past.toFixed(2)} times its risk${has("at-stop") ? "; added at the stop" : ""})`);
    for (let tries = 0; ; tries++) {
      const { error, added: a } = await addTrade(past > 0 && has("at-stop") ? { ...t, exit: t.stop } : t, from, commit, has("over-daily-limit"));
      if (a) {
        console.log(`${a.committed ? "ADDED" : "DRY RUN (nothing written)"}  ${user}: ${a.model} ${a.side} on ${displayName(a.symbol)} ${a.interval}, trade ${a.tradeId}`);
        console.log(`  entry:    ${num(a.entry)} at ${utc(a.openedAt)}, ${a.lots}, ${a.riskAmount.toFixed(2)} USD at risk`);
        console.log(`  exit:     ${num(a.exit)} at ${utc(a.closedAt)} (${a.reason}): ${money(a.pnl)}`);
        console.log(`  balance:  ${a.balanceBefore.toFixed(2)} -> ${a.balanceAfter.toFixed(2)}`);
        if (a.overLimit) console.log(`  over the account's own rule: ${a.overLimit}`);
        console.log(`  the bot had not taken it: ${a.why || "no reason on record"}`);
        return "";
      }
      if (!/busy/.test(error) || tries >= 90) return error;
      await new Promise((done) => setTimeout(done, 1000));
    }
  });

  if (!today) {
    const t = theirs.trades().find((x) => x.id === id);
    if (!t) throw new Error(`${from} has no closed trade ${id}`);
    const error = await add(t);
    if (error) throw new Error(error);
    return;
  }
  const { closed, open } = openedToday(theirs, Date.now());
  console.log(`${from}: ${closed.length} closed and ${open.length} open trade${closed.length + open.length === 1 ? "" : "s"} opened today (UTC)`);
  let added = 0;
  for (const t of closed) {
    const error = await add(t);
    if (error) console.log(`NOT ADDED  ${from}'s trade ${t.id}, ${t.isLong ? "BUY" : "SELL"} on ${displayName(t.symbol)} ${t.interval}, ${utc(t.openedAt)} to ${utc(t.closedAt)} (${t.reason}): ${error}`);
    else added++;
  }
  for (const p of open) console.log(`STILL OPEN  ${from}'s position ${p.id}, ${p.isLong ? "BUY" : "SELL"} on ${displayName(p.symbol)} ${p.interval}, ${num(p.entry)} at ${utc(p.openedAt)}: only a closed trade can be added.`);
  console.log(`${commit ? "Added" : "Would be added"}: ${added} of ${closed.length}`);
}

main().then(() => process.exit(0), (e) => { console.error(`\nNot added: ${(e as Error).message}`); process.exit(1); });
