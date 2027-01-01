// SPDX-License-Identifier: GPL-3.0-or-later
// What the admin can let a manager do on the admin dashboard (lib/managers.ts).
// Whatever is not in this list only the admin can do. (Also for the browser.)
export const POWERS = ["accounts", "risk", "pairs", "trades", "switch", "mt5"] as const;
export type Power = (typeof POWERS)[number];

export const POWER_NAME: Record<Power, string> = {
  accounts: "Make accounts", risk: "Risk settings", pairs: "Add and remove pairs", trades: "Open and close today's trades", switch: "Turn auto-trade on and off", mt5: "MT5 server",
};
export const POWER_ABOUT: Record<Power, string> = {
  accounts: "New accounts only: no passwords of others, nothing deleted.",
  risk: "Risk per trade, daily loss limit, max drawdown and the rest of the Risk tab, on every account.",
  pairs: "The pairs each account trades.",
  trades: "An entry the bot left can be opened, and a trade opened today can be closed.",
  switch: "Starts and stops the bot's new trades on an account.",
  mt5: "Each account's MT5: its login, new trades on and off, trade settings, restart, balance and history. Not the VPS's key, and nothing removed.",
};
// Ticked for a new manager; the rest is for the admin to add.
export const USUAL_POWERS: Power[] = ["accounts", "risk", "pairs", "trades", "mt5"];

// The trading day, in UTC as for the daily loss limit: from 05:00 to 05:00 Pakistan time.
export const dayStart = (now: number) => Math.floor(now / 86_400_000) * 86_400_000;

// Who is signed in to the admin dashboard: the admin may do everything, a manager what is ticked.
export interface Staff { admin: boolean; name: string; can: Power[] }
export const may = (who: Staff, power: Power) => who.admin || who.can.includes(power);
