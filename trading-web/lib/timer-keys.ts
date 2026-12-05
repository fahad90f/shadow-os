// SPDX-License-Identifier: GPL-3.0-or-later
// The SHA-256 of every timer key this site accepts (lib/timer.ts). Not the
// keys themselves: a key cannot be worked out from its SHA-256, so this file
// can be public while the key is known only to the timer that calls the site.
// Written by scripts/timer-key.mjs (node scripts/timer-key.mjs --help); with
// an empty list no key is accepted.
export const TIMER_KEY_HASHES: readonly string[] = [
  "9f28ecf6fb2eab5291ecbb2f29ac22b409765d336f220c6642afefac2dbdeecc",
];
