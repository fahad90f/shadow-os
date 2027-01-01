// SPDX-License-Identifier: GPL-3.0-or-later
// The site's own name, wherever a person reads it. The server's files, services
// and programs (apexforex, ApexMT5, ApexForexBridge) keep theirs.
export const SITE_NAME = "Profit Magnet";

// The strategy is shown as "ATM" in the interface. Everything inside the
// program keeps its original name "SBT": the engine and the desktop's code (so
// parity with the C++/MQL core stays exact), the stored trade reasoning (so
// lib/report.ts still reads the model from it), and the MT5 bridge protocol (so
// the Expert Advisor still recognises "SBT Model "). This renames it for
// display only — applied to what the API hands the browser, and written into
// the static page text directly.
const SBT = /\bSBT\b/g;

export function atmText(s: string): string {
  return s.replace(SBT, "ATM");
}

// A deep copy with every "SBT" in a string value renamed to "ATM". Used at the
// boundary where UI data leaves an API route for the browser.
export function atmify<T>(value: T): T {
  if (typeof value === "string") return atmText(value) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => atmify(v)) as unknown as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = atmify(v);
    return out as unknown as T;
  }
  return value;
}
