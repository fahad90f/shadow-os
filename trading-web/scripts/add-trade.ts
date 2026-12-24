// SPDX-License-Identifier: GPL-3.0-or-later
//
// Add to an account's history a closed trade another account of the site made
// today and this one did not (lib/addtrade.ts): the same entry, exit and times,
// this account's own size, marked as added by hand. Prints why the bot had not
// taken it. Without --commit it changes nothing (a dry run). A trade the
// account's daily loss limit refuses is added only with --over-daily-limit, on
// its owner's word.
//
// Run it ON THE SERVER (as `apexforex take-missed` is run).
//
//   npx tsx scripts/add-trade.ts --user account120 --from fahad --trade 142
//   npx tsx scripts/add-trade.ts --user account120 --from fahad --trade 142 --commit
import { asUser } from "../lib/db";
import { accountExists } from "../lib/accounts";
import { addTrade } from "../lib/addtrade";
import { loadAccount } from "../lib/bot";
import { displayName } from "../lib/market";
import { loadSettings } from "../lib/settings";

function arg(name: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : "";
}
const utc = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;
const money = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(2)} USD`;
const num = (x: number) => String(+x.toPrecision(8));

async function main() {
  const user = arg("user").toLowerCase(), from = arg("from").toLowerCase(), id = Number(arg("trade"));
  const commit = process.argv.includes("--commit");
  if (!user || !from || !(id > 0)) throw new Error("say --user <account> --from <account> --trade <its trade's number>");
  for (const u of [user, from]) if (!(await accountExists(u))) throw new Error(`there is no account "${u}"`);
  if (user === from) throw new Error("--user and --from are the same account");
  const t = await asUser(from, async () => (await loadAccount(await loadSettings())).account.trades().find((x) => x.id === id));
  if (!t) throw new Error(`${from} has no closed trade ${id}`);
  await asUser(user, async () => {
    for (let tries = 0; ; tries++) {
      const { error, added: a } = await addTrade(t, from, commit, process.argv.includes("--over-daily-limit"));
      if (a) {
        console.log(`${a.committed ? "ADDED" : "DRY RUN (nothing written)"}  ${user}: ${a.model} ${a.side} on ${displayName(a.symbol)} ${a.interval}, trade ${a.tradeId}`);
        console.log(`  entry:    ${num(a.entry)} at ${utc(a.openedAt)}, ${a.lots}, ${a.riskAmount.toFixed(2)} USD at risk`);
        console.log(`  exit:     ${num(a.exit)} at ${utc(a.closedAt)} (${a.reason}): ${money(a.pnl)}`);
        console.log(`  balance:  ${a.balanceBefore.toFixed(2)} -> ${a.balanceAfter.toFixed(2)}`);
        if (a.overLimit) console.log(`  over the account's own rule: ${a.overLimit}`);
        console.log(`  the bot had not taken it: ${a.why || "no reason on record"}`);
        return;
      }
      if (!/busy/.test(error) || tries >= 90) throw new Error(error);
      await new Promise((done) => setTimeout(done, 1000));
    }
  });
}

main().then(() => process.exit(0), (e) => { console.error(`\nNot added: ${(e as Error).message}`); process.exit(1); });
