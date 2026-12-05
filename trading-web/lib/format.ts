// SPDX-License-Identifier: GPL-3.0-or-later
// Number and time formatting shared by every page (as the desktop's Format.js).

const usable = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const fixed = (v: number, d: number) =>
  v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });

// A price with as many decimals as its size needs; pairs to the fifth
// decimal (a tenth of a pip).
export function price(v: unknown): string {
  if (!usable(v) || v === 0) return "—";
  const a = Math.abs(v);
  return fixed(v, a >= 100 ? 2 : a >= 10 ? 3 : a >= 1 ? 5 : 6);
}

export const money = (v: unknown) => (usable(v) ? fixed(v, 2) : "—");
const sign = (v: number) => (v > 0 ? "+" : v < 0 ? "−" : "");
export const signedMoney = (v: unknown) => (usable(v) ? sign(v) + fixed(Math.abs(v), 2) : "—");
export const signedPct = (v: unknown, d = 2) => (usable(v) ? `${sign(v)}${fixed(Math.abs(v), d)} %` : "—");
export const pct = (v: unknown, d = 1) => (usable(v) ? `${fixed(v, d)} %` : "—");
export const number = (v: unknown, d = 2) => (usable(v) ? fixed(v, d) : "—");

export function quantity(v: unknown): string {
  if (!usable(v)) return "—";
  const a = Math.abs(v);
  return fixed(v, a >= 100 ? 2 : a >= 1 ? 4 : 6);
}

export function clock(ms: unknown): string {
  if (!usable(ms) || ms <= 0) return "—";
  return new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

// "13:30".
export function hourMinute(ms: unknown): string {
  if (!usable(ms) || ms <= 0) return "—";
  return new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

export function stamp(ms: unknown): string {
  if (!usable(ms) || ms <= 0) return "—";
  return new Date(ms).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export function full(ms: unknown): string {
  if (!usable(ms) || ms <= 0) return "—";
  return new Date(ms).toLocaleString("en-GB", {
    weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
}

// "now", "12 s ago", "4 min ago", "2 h ago".
export function ago(ms: unknown, now: number): string {
  if (!usable(ms) || ms <= 0) return "—";
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 2) return "now";
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

export function duration(minutes: unknown): string {
  if (!usable(minutes) || minutes <= 0) return "—";
  const m = Math.round(minutes);
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), rest = m % 60;
  return `${d > 0 ? `${d} d ` : ""}${h > 0 ? `${h} h ` : ""}${rest} min`;
}

// "BUY 1", "SELL 7A".
export function sideLabel(buy: boolean, model: string | number | undefined): string {
  return `${buy ? "BUY" : "SELL"}${model ? ` ${model}` : ""}`;
}
