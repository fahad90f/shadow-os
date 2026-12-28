// SPDX-License-Identifier: GPL-3.0-or-later
// A closed trade whose result the admin changed (lib/edittrade.ts): what was
// chosen for it, and the result it really had, kept with its setup. Shared by
// the server and the pages; every list says which trades these are.

// Its stop as it was at first and never moved; to the entry ('value': at so
// many percent of the way to the target); trailing ('value': from so many R
// on, that far behind); or the result it really had again.
export type EditMode = "sl" | "be" | "trail" | "original";
export const EDIT_MODES: readonly EditMode[] = ["sl", "be", "trail", "original"];
export const BE_PCT_MIN = 5, BE_PCT_MAX = 95;

// The result a trade really had.
export interface Made {
  exit: number;
  stop: number;
  closedAt: number;
  reason: string;
  fees: number;
  pnl: number;
  pnlPct: number;
  high: number;
  low: number;
  highAt: number;
  lowAt: number;
  firstStop: number; // 0: its stop never moved
  stopMoves: unknown[];
}
export interface Edited { at: number; mode: Exclude<EditMode, "original">; value: number; was: Made }

export function editedOf(setup: string): Edited | null {
  if (!setup.includes('"edited"')) return null;
  try {
    const e = (JSON.parse(setup) as { edited?: Edited } | null)?.edited;
    return e && e.was && Number.isFinite(e.was.pnl) && Number.isFinite(e.was.exit) && e.was.closedAt > 0 ? e : null;
  } catch {
    return null;
  }
}

// "break-even at 50% of the way to the target".
export function ruleText(mode: EditMode, value: number): string {
  return mode === "sl" ? "the first stop, never moved" : mode === "be" ? `break-even at ${value}% of the way to the target`
    : mode === "trail" ? `trailing stop from ${value}R on, ${value}R behind` : "the original result";
}
