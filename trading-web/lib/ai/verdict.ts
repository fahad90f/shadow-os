// SPDX-License-Identifier: GPL-3.0-or-later
// One analyst's answer, read as the desktop reads it (TradingEngine::
// parseVerdict): tolerant of thinking in <think> tags, prose or a code fence
// around the JSON object, numbers written as strings, and out-of-range
// values; strict about the object itself and about naming an action.
//
// The Verdict type mirrors core/signal.h (field names as in C++). It is
// defined here so this module stands on its own; lib/core may own it later.

import { qtParseJson, qtSimplified, qtTrimmed } from "./json";

export type Action = "hold" | "buy" | "sell";

export interface Verdict {
  source: string; // the model id
  ok: boolean; // false: this analyst gave no usable answer
  error: string; // why not, when !ok
  action: Action;
  confidence: number; // 0..100: how strongly its evidence supports the action
  stop: number; // price levels; 0 = not given
  takeProfit: number;
  reasoning: string;
  ms: number; // how long the analyst took
  // The analysis team: the member's seat, and what its team review changed.
  seat: string; // "" for an analyst that has no seat
  reviewed: boolean; // this is its final call, made after reading its teammates' calls
  firstAction: Action; // its call before the review, when reviewed
  firstConfidence: number;
}

export const VERDICT_ERRORS = {
  notJson: "The answer was not the JSON object that was asked for.",
  noAction: "The answer names no action (buy, sell or hold).",
} as const;

export function emptyVerdict(source = ""): Verdict {
  return {
    source, ok: false, error: "", action: "hold", confidence: 0, stop: 0, takeProfit: 0, reasoning: "", ms: 0,
    seat: "", reviewed: false, firstAction: "hold", firstConfidence: 0,
  };
}

// A verdict for a model that gave no answer (onModelFailed): the client's message.
export function failedVerdict(source: string, message: string, ms = 0): Verdict {
  return { ...emptyVerdict(source), error: message, ms };
}

// Lenient: any letter case, spaces anywhere, and "long"/"short" as some
// models write them. Anything else is hold.
export function actionFromName(name: string): Action {
  const s = name.replace(/[ \t\n\v\f\r]/g, "").toLowerCase();
  if (s === "buy" || s === "long") return "buy";
  if (s === "sell" || s === "short") return "sell";
  return "hold";
}

// The words that mean hold on purpose; any other word is no answer.
const HOLDS = ["hold", "wait", "none", "neutral", "no trade", "flat"];

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

// A plain decimal number, as QString::toDouble reads one (no hex, no "Infinity").
const DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

// A number a model wrote either as a number or as "92520.5" (commas and
// percent signs are left out). NaN when it is neither.
export function looseNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const s = qtTrimmed(qtTrimmed(value).replace(/[,%]/g, ""));
    return DECIMAL.test(s) ? Number(s) : NaN;
  }
  return NaN;
}

function stringOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function parseVerdict(source: string, text: string): Verdict {
  const v = emptyVerdict(source);
  // A reasoning model may think aloud in <think> tags first; that is not the
  // answer and can contain braces of its own.
  let answer = text.replace(/<think>[\s\S]*?<\/think>/gi, "");
  const unclosed = answer.search(/<think>/i);
  if (unclosed >= 0) answer = answer.slice(0, unclosed); // thinking that never ended: nothing after it is an answer
  // Models wrap the object in prose or a code fence often enough: take what is
  // between the first '{' and the last '}'.
  const from = answer.indexOf("{");
  const to = answer.lastIndexOf("}");
  // Read as the desktop's JSON reader reads it (see qtParseJson).
  const parsed = from >= 0 && to > from ? qtParseJson(answer.slice(from, to + 1)) : undefined;
  if (parsed === undefined || parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    v.error = VERDICT_ERRORS.notJson;
    return v;
  }
  const o = parsed as Record<string, unknown>;
  const action = qtTrimmed(stringOf(o.action)).toLowerCase();
  v.action = actionFromName(action);
  if (v.action === "hold" && !HOLDS.includes(action)) {
    v.error = VERDICT_ERRORS.noAction;
    return v;
  }
  const confidence = looseNumber(o.confidence);
  v.confidence = Number.isFinite(confidence) ? Math.min(Math.max(confidence, 0.0), 100.0) : 0.0;
  const stop = looseNumber(o.stop_loss);
  const target = looseNumber(o.take_profit);
  v.stop = Number.isFinite(stop) && stop > 0 ? stop : 0;
  v.takeProfit = Number.isFinite(target) && target > 0 ? target : 0;
  if (v.action === "hold") {
    v.confidence = 0;
    v.stop = 0;
    v.takeProfit = 0;
  }
  let reasoning = qtSimplified(stringOf(o.reasoning));
  if (reasoning.length > 600) reasoning = reasoning.slice(0, 600) + "…";
  // The desktop keeps it as UTF-8, where half a surrogate pair is a "?".
  v.reasoning = reasoning.replace(LONE_SURROGATE, "?");
  v.ok = true;
  return v;
}
