#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Makes a timer key for this site: the address a timer service (cron-job.org)
// opens once a minute to run the bot with no page open (lib/timer.ts).
//
//   node scripts/timer-key.mjs --site https://<your-site>/trading
//       prints the address once; lib/timer-keys.ts gets the key's SHA-256
//   node scripts/timer-key.mjs --site https://<your-site>/trading --out timer.txt
//       writes the address to a file instead of the screen
//   --keep   the keys made before stay valid (without it, the new key
//            replaces them and the old address stops working)
//   --keys <file>   another list than lib/timer-keys.ts (the tests)
//
// The key itself is stored nowhere by this script but in that address: commit
// lib/timer-keys.ts (it holds only the SHA-256) and deploy, then give the
// address to the timer. A lost address is replaced by running this again.
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const value = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] ?? "" : "";
};
if (args.includes("--help") || args.includes("-h")) {
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").filter((l) => l.startsWith("//")).slice(1).map((l) => l.slice(3)).join("\n"));
  process.exit(0);
}
const site = value("--site").replace(/\/+$/, "");
if (!/^https?:\/\/[^\s/]+(\/[^\s?#]*)?$/.test(site)) {
  console.error("Give the address the app opens at: --site https://<your-site>/trading");
  process.exit(2);
}
const file = value("--keys") || path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "lib", "timer-keys.ts");
const source = fs.readFileSync(file, "utf8");
const list = /(export const TIMER_KEY_HASHES: readonly string\[\] = \[)([\s\S]*?)(\];)/.exec(source);
if (!list) {
  console.error(`${file} does not hold the list of keys any more.`);
  process.exit(1);
}
const key = randomBytes(32).toString("base64url");
const hash = createHash("sha256").update(key, "utf8").digest("hex");
const kept = args.includes("--keep") ? [...list[2].matchAll(/"([0-9a-f]{64})"/g)].map((m) => m[1]) : [];
const lines = [...kept, hash].map((h) => `  "${h}",\n`).join("");
fs.writeFileSync(file, source.replace(list[0], `${list[1]}\n${lines}${list[3]}`));

const address = `${site}/api/tick?key=${key}`;
const out = value("--out");
if (out) {
  fs.writeFileSync(out, [
    "The timer's address (open it once a minute, for example from cron-job.org):",
    "",
    address,
    "",
    "Whoever has this address can make the bot look at the market now, and",
    "nothing else. Keep it to yourself; a new one replaces it",
    "(node scripts/timer-key.mjs --help).",
    "",
  ].join("\n"), { mode: 0o600 });
  console.log(`The address is in ${out}.`);
} else {
  console.log(`The timer's address (shown this once):\n\n  ${address}\n`);
}
console.log(`${path.basename(file)} now holds the key's SHA-256 (${hash.slice(0, 12)}…): commit it and deploy, then give the address to the timer.`);
