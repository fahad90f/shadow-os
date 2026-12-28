// SPDX-License-Identifier: GPL-3.0-or-later
// The story of one paper trade (its timeframe, model, levels and every point
// it went through, with times) and the trade report as CSV, as the desktop
// application's tradingengine_report.cpp builds them (the website adds the
// size in lots to the CSV).
import { editedOf, ruleText, type Edited } from "./edited";
import { lotUnits } from "./market/types";

// What a paper position or closed trade carries (the paper account's fields).
export interface TradeLike {
  id: number;
  symbol: string;
  isLong: boolean;
  inverse?: boolean;
  quantity: number;
  entry: number;
  exit?: number;
  lastPrice?: number;
  stop: number;
  takeProfit: number;
  openedAt: number;
  closedAt?: number;
  fees?: number;
  openFee?: number;
  pnl?: number;
  pnlPct?: number;
  reason?: string;
  high: number;
  low: number;
  highAt: number;
  lowAt: number;
  lead: string;
  confidence: number;
  reasoning: string;
  interval: string;
  setup: string; // JSON of what the strategy saw
}

export interface StoryEvent { time: number; kind: string; title: string; price: number; detail: string }

export interface TradeStory {
  source: "paper";
  id: number;
  symbol: string;
  name: string;
  interval: string;
  model: string;
  side: "buy" | "sell";
  open: boolean;
  status: "open" | "closed" | "target" | "stop";
  quantity: number;
  entry: number;
  exit: number;
  stop: number;
  target: number;
  openedAt: number;
  closedAt: number;
  durationMinutes: number;
  fees: number;
  pnl: number;
  pnlPct: number;
  r: number | null;
  reason: string;
  reasonText: string;
  high: number;
  low: number;
  highAt: number;
  lowAt: number;
  lead: string;
  confidence: number;
  reasoning: string;
  pattern: number;
  pdArrays: string;
  zoneName: string;
  zoneTop: number;
  zoneBottom: number;
  hasSetup: boolean;
  events: StoryEvent[];
  // For the CSV
  direction: string;
  level1: Pt; level2: Pt; bos: Pt; level3: Pt; retest: Pt;
  zoneTime: number;
  signalTime: number;
  edited: Edited | null; // changed by the admin (lib/edittrade.ts): what it really made
}

interface Pt { price: number; time: number }

// "7A" from a trade's reasoning "[SBT Model 7A] …"; empty when it has none.
export function modelOfReasoning(reasoning: string): string {
  if (reasoning.startsWith("[QML]")) return "QML"; // the QML model (lib/qmlmodel.ts)
  const tag = "[SBT Model ";
  const end = reasoning.indexOf("]");
  if (!reasoning.startsWith(tag) || end < 0 || end <= tag.length) return "";
  return reasoning.slice(tag.length, end);
}

const num = (v: number) => (Number.isFinite(v) && v !== 0 ? String(+v.toPrecision(12)) : "");

export function closeReasonText(reason: string): string {
  switch (reason) {
    case "take_profit": return "target reached";
    case "stop_loss": return "stop reached";
    case "break_even": return "stopped at break-even";
    case "trailing_stop": return "trailing stop reached";
    case "manual": return "closed by hand";
    case "signal_flip": return "closed for a trade the other way";
    case "risk_halt": return "closed by the risk halt";
    default: return reason;
  }
}

function pointOf(o: Record<string, unknown>, key: string): Pt {
  const p = (o[key] ?? {}) as { price?: number; time?: number };
  return { price: Number(p.price) || 0, time: Number(p.time) || 0 };
}

export function storyOf(t: TradeLike, name: string, open: boolean): TradeStory {
  const exit = open ? (t.lastPrice && t.lastPrice > 0 ? t.lastPrice : t.entry) : Number(t.exit) || 0;
  let pnl = Number(t.pnl) || 0, pnlPct = Number(t.pnlPct) || 0;
  if (open) {
    const move = t.inverse ? ((exit - t.entry) * t.quantity) / exit : (exit - t.entry) * t.quantity;
    pnl = move * (t.isLong ? 1 : -1);
    const value = t.inverse ? t.quantity : t.entry * t.quantity;
    pnlPct = value > 0 ? (pnl / value) * 100 : 0;
  }
  let setup: Record<string, unknown> = {};
  try {
    setup = t.setup ? (JSON.parse(t.setup) as Record<string, unknown>) : {};
  } catch {
    setup = {};
  }
  const zone = (setup.zone ?? {}) as { top?: number; bottom?: number; time?: number };
  const gap = (setup.gap ?? {}) as { top?: number; bottom?: number; time?: number };
  const demand = (setup.demand ?? {}) as { high?: number; low?: number; time?: number };
  const inducement = (setup.inducement ?? {}) as { price?: number; time?: number };
  const mitigation = (setup.mitigation ?? {}) as { price?: number; swept?: boolean; sweep?: number };
  let model = modelOfReasoning(t.reasoning);
  if (!model && typeof setup.label === "string") model = setup.label;
  // R from the stop the trade opened with (its stop may have moved since: break-even, trailing).
  const firstStop = Number(setup.firstStop) > 0 ? Number(setup.firstStop) : t.stop;
  const risk = Math.abs(t.entry - firstStop);
  const hasR = firstStop > 0 && risk > 0 && exit > 0;
  const r = hasR ? ((t.isLong ? exit - t.entry : t.entry - exit) / risk) : null;
  const closedAt = Number(t.closedAt) || 0;
  const status: TradeStory["status"] = open ? "open" : "closed";
  const s: TradeStory = {
    source: "paper", id: t.id, symbol: t.symbol, name, interval: t.interval, model, side: t.isLong ? "buy" : "sell", open, status,
    // Priced in another currency (XAU/GBP): the real units (the account holds them times the dollar rate).
    quantity: Number(setup.usdRate) > 0 ? t.quantity / Number(setup.usdRate) : t.quantity,
    entry: t.entry, exit, stop: t.stop, target: t.takeProfit, openedAt: t.openedAt, closedAt,
    durationMinutes: t.openedAt > 0 && closedAt > t.openedAt ? (closedAt - t.openedAt) / 60000 : 0,
    fees: open ? Number(t.openFee) || 0 : Number(t.fees) || 0, pnl, pnlPct, r, reason: t.reason ?? "",
    reasonText: closeReasonText(t.reason ?? ""), high: t.high, low: t.low, highAt: t.highAt, lowAt: t.lowAt, lead: t.lead,
    confidence: t.confidence, reasoning: t.reasoning, pattern: Number(setup.pattern) || 0,
    pdArrays: Array.isArray(setup.confirmations) ? (setup.confirmations as { kind?: string }[]).map((x) => String(x.kind ?? "")).join(", ") : "",
    zoneName: String(setup.zoneName ?? ""), zoneTop: Number(zone.top) || 0, zoneBottom: Number(zone.bottom) || 0,
    hasSetup: pointOf(setup, "level1").time > 0, events: [],
    direction: String(setup.direction ?? ""), level1: pointOf(setup, "level1"), level2: pointOf(setup, "level2"),
    bos: pointOf(setup, "bos"), level3: pointOf(setup, "level3"), retest: pointOf(setup, "retest"),
    zoneTime: Number(zone.time) || 0, signalTime: Number(setup.signalTime) || 0,
    edited: open ? null : editedOf(t.setup),
  };
  // The points it went through, oldest first.
  const list: (StoryEvent & { order: number })[] = [];
  const add = (time: number, order: number, kind: string, title: string, price: number, detail: string) => {
    if (time > 0) list.push({ time, order, kind, title, price, detail });
  };
  const bull = t.isLong;
  add(s.level1.time, 1, "level1", "Level 1", s.level1.price, bull ? "The external high the structure had to break" : "The external low the structure had to break");
  add(s.level2.time, 2, "level2", "Level 2", s.level2.price,
      (bull ? "The pullback's low" : "The pullback's high") + (s.pattern > 0 ? `, impulse-correction pattern ${s.pattern}` : ""));
  if (s.zoneTime > 0 && (s.zoneTop > 0 || s.zoneBottom > 0))
    add(s.zoneTime, 3, "zone", s.zoneName ? s.zoneName[0].toUpperCase() + s.zoneName.slice(1) : "Zone", bull ? s.zoneTop : s.zoneBottom,
        `From ${num(s.zoneBottom)} to ${num(s.zoneTop)}`);
  add(Number(demand.time) || 0, 4, "demand", model === "4" ? "MCOB" : model === "5" ? "SCOB" : bull ? "Demand candle" : "Supply candle",
      Number(demand.high) || 0, `From ${num(Number(demand.low) || 0)} to ${num(Number(demand.high) || 0)}`);
  add(s.bos.time, 5, "bos", "Break of structure", s.bos.price, bull ? "A candle closed above Level 1" : "A candle closed below Level 1");
  add(Number(gap.time) || 0, 6, "gap", model === "9" || model === "10" ? "Previous PD array" : "Fair value gap", Number(gap.top) || 0,
      `From ${num(Number(gap.bottom) || 0)} to ${num(Number(gap.top) || 0)}`);
  add(s.level3.time, 7, "level3", "Level 3", s.level3.price, "The extreme of the leg; the target is its candle's body");
  add(Number(inducement.time) || 0, 8, "inducement", "Inducement", Number(inducement.price) || 0, "The early entries it was meant to catch");
  const sweptMitigation = mitigation.swept === true && (Number(mitigation.price) || 0) > 0;
  add(s.retest.time, 9, "retest", "Retest", s.retest.price, sweptMitigation
    ? `The market swept the mitigation (${num(Number(mitigation.price))}, ${bull ? "down to" : "up to"} ${num(Number(mitigation.sweep) || 0)}) and closed back in the ${s.zoneName || "zone"}`
    : `The market came back to the ${s.zoneName || "zone"}`);
  add(t.openedAt, 10, "entry", bull ? "Entry: BUY" : "Entry: SELL", t.entry,
      `Stop ${firstStop > 0 ? num(firstStop) : "none"}, target ${t.takeProfit > 0 ? num(t.takeProfit) : "none"}`);
  // Each move of the stop: to break-even, then each R the trailing stop locked.
  for (const m of Array.isArray(setup.stopMoves) ? (setup.stopMoves as { time?: number; price?: number; note?: string }[]) : [])
    add(Number(m.time) || 0, 10.5, "stop", "Stop moved", Number(m.price) || 0, String(m.note ?? ""));
  if (t.high > 0 && t.low > 0) {
    add(t.highAt, 11, bull ? "best" : "worst", "Highest price", t.high,
        bull ? `${num(t.high - t.entry)} in profit at most` : `${num(t.high - t.entry)} against the trade at most`);
    add(t.lowAt, 11, bull ? "worst" : "best", "Lowest price", t.low,
        bull ? `${num(t.entry - t.low)} against the trade at most` : `${num(t.entry - t.low)} in profit at most`);
  }
  if (!open)
    add(closedAt, 12, "exit", "Exit", exit, closeReasonText(t.reason ?? "") + (r !== null ? `, ${r.toFixed(2)}R` : ""));
  if (s.edited)
    add(s.edited.at, 13, "edited", "Result changed by the admin", 0,
        `As with ${ruleText(s.edited.mode, s.edited.value)}. It had really closed at ${num(s.edited.was.exit)} (${closeReasonText(s.edited.was.reason)}): ${s.edited.was.pnl >= 0 ? "+" : ""}${s.edited.was.pnl.toFixed(2)} USD`);
  list.sort((a, b) => (a.time !== b.time ? a.time - b.time : a.order - b.order));
  s.events = list.map(({ order: _order, ...e }) => e);
  if (!open && (t.reason === "take_profit" || t.reason === "stop_loss" || t.reason === "break_even" || t.reason === "trailing_stop"))
    s.status = t.reason === "take_profit" || t.reason === "break_even" ? "target" : "stop"; // break-even counts with the targets (core/win.ts)
  return s;
}

// ---- the CSV report -------------------------------------------------------------

// Local time with its offset ("2026-12-01T21:05:00+05:00"); empty for none.
function when(ms: number, offsetMinutes: number): string {
  if (!(ms > 0)) return "";
  const local = new Date(ms + offsetMinutes * 60000);
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const off = Math.abs(offsetMinutes);
  const zone = offsetMinutes === 0 ? "Z" : `${sign}${String(Math.floor(off / 60)).padStart(2, "0")}:${String(off % 60).padStart(2, "0")}`;
  return local.toISOString().slice(0, 19) + zone;
}

// Spreadsheets run a cell that starts with = + - @ as a formula: text never does.
export function csvField(text: string): string {
  let s = text;
  if (s && "=+-@".includes(s[0]) && !/^\d/.test(s) && !Number.isFinite(Number(s))) s = `'${s}`;
  if (/[",\n\r]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

const HEADER = [
  "source", "trade_id", "symbol", "market", "timeframe", "model", "side", "status",
  "opened", "entry", "stop", "target", "closed", "exit", "close_reason", "duration_minutes",
  "quantity", "lots", "fees", "pnl", "pnl_pct", "r_multiple",
  "highest_price", "highest_time", "lowest_price", "lowest_time", "max_favourable", "max_adverse",
  "direction", "level1_price", "level1_time", "level2_price", "level2_time", "bos_price", "bos_time",
  "level3_price", "level3_time", "zone", "zone_top", "zone_bottom", "zone_time", "retest_price", "retest_time",
  "impulse_correction_pattern", "pd_arrays", "signal_time", "lead", "confidence", "reasoning",
  "edited", "original_closed", "original_exit", "original_close_reason", "original_pnl", // a result the admin changed
];

// One row per paper trade (made on live prices), times in the viewer's zone
// ('offsetMinutes' east of UTC). With a byte order mark for spreadsheets.
export function reportCsv(stories: TradeStory[], offsetMinutes = 0): string {
  const lines = [HEADER.join(",")];
  for (const s of stories) {
    const range = s.high > 0 && s.low > 0;
    const favourable = range ? (s.side === "buy" ? s.high - s.entry : s.entry - s.low) : 0;
    const adverse = range ? (s.side === "buy" ? s.entry - s.low : s.high - s.entry) : 0;
    const w = (ms: number) => when(ms, offsetMinutes);
    const cells = [
      s.source, s.id > 0 ? String(s.id) : "", s.symbol, s.name, s.interval, s.model, s.side, s.status,
      w(s.openedAt), num(s.entry), num(s.stop), num(s.target), w(s.closedAt), s.open ? "" : num(s.exit), s.reason,
      s.durationMinutes > 0 ? s.durationMinutes.toFixed(1) : "",
      num(s.quantity), (s.quantity / lotUnits(s.symbol)).toFixed(2), s.fees ? (+s.fees.toFixed(4)).toString() : "", s.pnl.toFixed(2), s.pnlPct.toFixed(3),
      s.r !== null ? s.r.toFixed(2) : "",
      range ? num(s.high) : "", w(s.highAt), range ? num(s.low) : "", w(s.lowAt),
      range ? String(+favourable.toPrecision(10)) : "", range ? String(+adverse.toPrecision(10)) : "",
      s.direction, num(s.level1.price), w(s.level1.time), num(s.level2.price), w(s.level2.time),
      num(s.bos.price), w(s.bos.time), num(s.level3.price), w(s.level3.time),
      s.zoneName, num(s.zoneTop), num(s.zoneBottom), w(s.zoneTime), num(s.retest.price), w(s.retest.time),
      s.pattern > 0 ? String(s.pattern) : "", s.pdArrays.split(", ").filter(Boolean).join("; "),
      w(s.signalTime), s.lead, s.confidence > 0 ? s.confidence.toFixed(0) : "", s.reasoning,
      ...(s.edited ? [ruleText(s.edited.mode, s.edited.value), w(s.edited.was.closedAt), num(s.edited.was.exit), s.edited.was.reason, s.edited.was.pnl.toFixed(2)] : ["", "", "", "", ""]),
    ];
    lines.push(cells.map(csvField).join(","));
  }
  return "﻿" + lines.join("\r\n") + "\r\n";
}
