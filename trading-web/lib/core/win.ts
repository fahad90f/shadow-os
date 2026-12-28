// SPDX-License-Identifier: GPL-3.0-or-later
// Whether a closed trade counts as won. A trade that ended at break-even is
// counted with the targets, not with the stops (the website's own; the desktop
// app has no break-even). Only the counting: what the trade made or lost, and
// the balance, are what they are.
export function isWin(t: { pnl: number; reason: string }): boolean {
  return t.pnl > 0 || t.reason === "break_even";
}
