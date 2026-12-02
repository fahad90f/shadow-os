// SPDX-License-Identifier: GPL-3.0-or-later
// Who the desktop asks, with what, and what it keeps (the pure parts of
// TradingEngine::startReview, collect, startTeamReview, applyReview and
// finishAnalysis). Sending the questions is the caller's: see nvidia.ts.
//
// Round 1: every enabled panel member the service offers gets the same
// question (prepareReview().user) with the system prompt of its role; members
// of the analysis team get their seat's prompt, vision members the chart
// picture as well. Round 2, the team review, starts as soon as the last
// member of the analysis team has given its first call (the other roles may
// still be answering): every team member with a usable first call is asked
// once more, with the same question plus its own and its teammates' calls.
// Its final call replaces the first one only when it is usable.

import { reviewRequest, seatOf, systemPrompt, type PanelMember } from "./prompts";
import { emptyVerdict, type Verdict } from "./verdict";

export interface Question {
  model: string;
  system: string;
  user: string;
  vision: boolean; // attach the chart picture (rendered once for all of them)
  seat: string; // the seat key on the analysis team, "" for the other roles
}

export interface FirstRound {
  questions: Question[];
  // Members that could not be asked: answered at once with an error.
  skipped: Verdict[];
}

const BUSY = "Busy with a connection test.";

// The members asked first. 'offered' is false for a model the service's
// catalog is known not to have; 'busy' is true for a model being tested on
// its own right now. No key: nobody is asked.
export function firstRound(
  panel: readonly PanelMember[],
  user: string,
  options: { haveKey?: boolean; offered?: (model: string) => boolean; busy?: (model: string) => boolean } = {},
): FirstRound {
  const questions: Question[] = [];
  const skipped: Verdict[] = [];
  if (options.haveKey === false) return { questions, skipped };
  for (const member of panel) {
    if (member.enabled === false || (options.offered && !options.offered(member.model))) continue;
    if (options.busy?.(member.model)) {
      skipped.push({ ...emptyVerdict(member.model), error: BUSY });
      continue;
    }
    const seat = seatOf(member.model, panel);
    questions.push({
      model: member.model,
      system: systemPrompt(member.role, seat),
      user,
      vision: member.vision ?? member.role === "vision",
      seat,
    });
  }
  return { questions, skipped };
}

// The team review: for each member of the team with a usable first call, its
// seat's system prompt and the first question with the review request. The
// verdicts in the order they came in (the desktop's), each with its seat set.
// Nothing when fewer than two can compare, or when the review is switched off.
export function teamReview(
  verdicts: readonly Verdict[],
  firstUser: string,
  options: { enabled?: boolean; busy?: (model: string) => boolean } = {},
): Question[] {
  if (options.enabled === false) return [];
  const team = verdicts.filter((v) => v.ok && v.seat !== "");
  if (team.length < 2) return []; // nobody to compare with
  const questions: Question[] = [];
  for (const own of team) {
    if (options.busy?.(own.source)) continue; // being tested: its first call stands
    const teammates = team.filter((other) => other.source !== own.source);
    questions.push({
      model: own.source,
      system: systemPrompt("analysis", own.seat),
      user: firstUser + reviewRequest(own, teammates),
      vision: false,
      seat: own.seat,
    });
  }
  return questions;
}

// A member's final call: it replaces the first one when it is usable (the
// first is kept in firstAction/firstConfidence); an unusable one changes
// nothing. The time adds up.
export function applyReview(verdicts: readonly Verdict[], final: Verdict): Verdict[] {
  if (!final.ok) return verdicts.slice();
  let done = false;
  return verdicts.map((v) => {
    if (done || v.source !== final.source) return v;
    done = true;
    return {
      ...v,
      reviewed: true,
      firstAction: v.action,
      firstConfidence: v.confidence,
      action: final.action,
      confidence: final.confidence,
      stop: final.stop,
      takeProfit: final.takeProfit,
      reasoning: final.reasoning,
      ms: v.ms + final.ms,
    };
  });
}

// What the Model Panel shows for a member whose review went wrong.
export const REVIEW_NOTES = {
  unusable: "No usable answer in the team review; its first call stands.",
  failed: "Did not answer the team review; its first call stands.",
} as const;

export interface TeamCounts {
  members: number;
  buy: number;
  sell: number;
  hold: number;
  reviewed: number;
  changed: number;
}

// The team's calls once the analysis is done (usable verdicts with a seat).
export function teamCounts(verdicts: readonly Verdict[]): TeamCounts {
  const counts: TeamCounts = { members: 0, buy: 0, sell: 0, hold: 0, reviewed: 0, changed: 0 };
  for (const v of verdicts) {
    if (!v.ok || v.seat === "") continue;
    ++counts.members;
    if (v.action === "buy") ++counts.buy;
    else if (v.action === "sell") ++counts.sell;
    else ++counts.hold;
    if (v.reviewed) ++counts.reviewed;
    if (v.reviewed && v.firstAction !== v.action) ++counts.changed;
  }
  return counts;
}

// The activity line the desktop logs about the team; "" with fewer than two members.
export function teamMessage(counts: TeamCounts): string {
  if (counts.members < 2) return "";
  const calls = `${counts.buy} buy, ${counts.sell} sell, ${counts.hold} hold`;
  if (counts.reviewed === 0) return `Analysis team (${counts.members} analysts): ${calls}.`;
  if (counts.changed === 0)
    return `Analysis team (${counts.members} analysts): ${calls}. Nobody changed its call in the team review.`;
  return `Analysis team (${counts.members} analysts): ${calls} after the team review; ${counts.changed} changed its call.`;
}
