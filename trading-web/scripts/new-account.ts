// SPDX-License-Identifier: GPL-3.0-or-later
//
// Create a bot account configured like another one, with a chosen set of
// timeframes. It copies every setting of the source account (markets, risk,
// paper, hours, news, auto-trade, strategy rules) and only changes which
// timeframes the account trades.
//
// Run it ON THE SERVER, where DATABASE_URL is in the environment
// (see `apexforex account`). It writes only the account you name; the source
// account is never changed.
//
//   npx tsx scripts/new-account.ts --user account120 --copy-from fahad --timeframes 5m
//
// The new account logs in with the SAME password as the source account unless
// --password is given. Re-running it on an existing account leaves its login
// alone and only re-applies the settings.

import { accountCreate, accountGet, asUser } from "../lib/db";
import { accountExists, hashPassword } from "../lib/accounts";
import { loadSettings, saveSettings, type Settings } from "../lib/settings";
import { scanList } from "../lib/bot";

interface Args {
  user: string; copyFrom: string; timeframes: string[]; password: string;
  balance: number | null; risk: number | null; maxOpen: number | null;
}

// A number in [min, max]; whole when the setting is. Throws with the range.
function ranged(name: string, raw: string, min: number, max: number, whole: boolean): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max || (whole && !Number.isInteger(n)))
    throw new Error(`${name} must be ${whole ? "a whole number " : ""}between ${min} and ${max}.`);
  return n;
}

function parseArgs(argv: string[]): Args {
  const a: Args = { user: "", copyFrom: "fahad", timeframes: ["5m"], password: "", balance: null, risk: null, maxOpen: null };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const next = () => argv[++i] ?? "";
    if (k === "--user") a.user = next();
    else if (k === "--copy-from") a.copyFrom = next();
    else if (k === "--timeframes") a.timeframes = next().split(",").map((s) => s.trim()).filter(Boolean);
    else if (k === "--password") a.password = next();
    else if (k === "--balance") a.balance = ranged("--balance", next(), 100, 1e7, false);
    else if (k === "--risk") a.risk = ranged("--risk", next(), 0.1, 5, false); // % per trade
    else if (k === "--max-open") a.maxOpen = ranged("--max-open", next(), 1, 10, true);
    else throw new Error(`Unknown argument: ${k}`);
  }
  if (!a.user) throw new Error("--user <name> is required (the account to create, e.g. account120).");
  if (!a.timeframes.length) throw new Error("--timeframes needs at least one timeframe (e.g. 5m).");
  return a;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  const src = await accountGet(args.copyFrom);
  if (!src) throw new Error(`There is no account "${args.copyFrom}" to copy from.`);

  // The login: create it (same password as the source, unless one is given)
  // the first time; an existing account keeps its own login.
  const exists = await accountExists(args.user);
  if (!exists) {
    const passwordHash = args.password ? await hashPassword(args.password) : src.passwordHash;
    if (args.password && args.password.length < 12) throw new Error("A password has at least 12 characters.");
    const ok = await accountCreate({ username: args.user, passwordHash, createdAt: Date.now(), lastLogin: 0 });
    if (!ok) throw new Error(`Could not create "${args.user}" (the name may be taken).`);
    console.log(`Created account "${args.user}" (${args.password ? "new password set" : `same password as ${args.copyFrom}`}).`);
  } else {
    console.log(`Account "${args.user}" already exists; its login is left as it is, settings re-applied.`);
  }

  // The settings: everything from the source, with the timeframes changed and
  // any explicit overrides applied.
  const settings: Settings = await asUser(args.copyFrom, () => loadSettings());
  settings.timeframes = args.timeframes;
  settings.interval = args.timeframes[0];
  if (args.balance !== null) settings.paper.starting_balance = args.balance;
  if (args.risk !== null) {
    settings.risk.risk_per_trade_pct = args.risk;
    settings.risk.risk_per_trade_usd = 0;
  }
  if (args.maxOpen !== null) settings.risk.max_open_positions = args.maxOpen;
  await asUser(args.user, () => saveSettings(settings));

  const markets = scanList(settings);
  console.log(`Configured "${args.user}" like ${args.copyFrom}:`);
  console.log(`  Timeframe(s):  ${settings.timeframes.join(", ")} only`);
  console.log(`  Source:        ${settings.source}`);
  console.log(`  Markets:       ${markets.join(", ")}`);
  console.log(`  Starting:      ${settings.paper.starting_balance} USD`);
  console.log(`  Risk:          ${settings.risk.risk_per_trade_pct}% / trade, max ${settings.risk.max_open_positions} open at once, R/R ≥ ${settings.risk.min_reward_risk}, trail ${settings.risk.trail_r}R`);
  console.log(`  Auto-trade:    ${settings.autoTrade ? "on" : "off"}`);
  console.log(`\nDone. The bot will start running "${args.user}" on the ${settings.timeframes.join("/")} timeframe within a minute.`);
}

main().catch((e) => { console.error(`\nFailed: ${(e as Error).message}`); process.exit(1); });
