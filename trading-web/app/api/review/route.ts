// SPDX-License-Identifier: GPL-3.0-or-later
// The AI team's review of the setup on the chart: only when the user asks
// (never before a trade), shown only (it never decides a trade). One model
// per request, so each fits in a serverless function's time:
//   start      the snapshot and question (TradingEngine::startReview)
//   ask        one model's first call
//   team-list  who takes part in the team review (round 2)
//   team       one analyst's final call after reading its teammates'
//   finish     the consensus, kept with the setup (finishAnalysis)
import { limited, RULES } from "@/lib/limits";
import { NextResponse } from "next/server";
import {
  applyReview, chatCompletion, failedVerdict, firstRound, parseVerdict, prepareReview, teamCounts, teamMessage, teamReview,
  type PanelMember, type Question, type Verdict,
} from "@/lib/ai";
import { forDevice, reviewContext } from "@/lib/bot";
import { chartOfRequest } from "@/lib/chart";
import { renderChartPng, CHART_LEGEND } from "@/lib/chartpng";
import { consensus, makeConsensusInput } from "@/lib/core";
import { deleteKey, deleteKeys, getJson, listJson, log, saveNow, saveReview, setJson } from "@/lib/db";
import { displayName } from "@/lib/market";
import { atmText } from "@/lib/brand";
import { loadSettings } from "@/lib/settings";
import { hasNvidiaKey } from "@/lib/state";
import type { ReviewView } from "@/lib/view";
import { withUser } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

interface Job {
  setupId: string;
  direction: "bullish" | "bearish";
  symbol: string;
  interval: string;
  user: string;
  png: string; // base64, for the vision models
  questions: (Question & { role: string })[];
  price: number;
  atr: number;
  startedAt: number;
}

const jobKey = (id: string) => `review-job:${id}`;
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

async function ask(q: { model: string; system: string; user: string; vision: boolean }, png: string, timeoutSeconds: number) {
  const timeoutMs = Math.min(timeoutSeconds * 1000, process.env.VERCEL ? 55_000 : 600_000);
  return chatCompletion({
    apiKey: process.env.NVIDIA_API_KEY!.trim(), model: q.model, system: q.system,
    user: q.vision ? `${q.user}\n\n${CHART_LEGEND}` : q.user, imagePng: q.vision ? png : undefined, timeoutMs,
    // The desktop asks twice at most; a serverless function has time for one.
    attempts: process.env.VERCEL ? 1 : 2,
  });
}

async function storedVerdicts(id: string, kind: "first" | "final"): Promise<Verdict[]> {
  return listJson<Verdict>(`review-${kind}:${id}:`);
}

async function handlePOST(req: Request) {
  if (!hasNvidiaKey()) return bad("No AI model can review the setup: there is no NVIDIA_API_KEY on the server. SBT trades by its rules alone.");
  const body = (await req.json().catch(() => ({}))) as { op?: string; setupId?: string; model?: string; role?: string };
  const browser = chartOfRequest(req);
  const settings = forDevice(await loadSettings(), browser.strategy); // this browser's strategy timeframe

  if (body.op === "start") {
    const ctx = await reviewContext(browser.symbol, browser.strategy); // the setup on this browser's chart
    if (!ctx.ok) return bad(ctx.error);
    const { setup, candles, higher, engine } = ctx;
    const open = (await getJson<{ account?: { positions?: { symbol: string; is_long: boolean; entry: number; stop: number; take_profit: number }[] } } | null>("account", null))
      ?.account?.positions?.find((p) => p.symbol === ctx.settings.symbol);
    const prepared = prepareReview({
      candles, higherCandles: higher, symbol: ctx.settings.symbol, interval: settings.interval, minRewardRisk: settings.risk.min_reward_risk,
      openPosition: open ? { isLong: open.is_long, entry: open.entry, stop: open.stop, takeProfit: open.take_profit } : null,
      setup: ctx.setupJson, symbolName: displayName(ctx.settings.symbol),
    });
    if (!prepared.ok) return bad(prepared.error);
    const panel: PanelMember[] = settings.panel.map((m) => ({ model: m.model, role: m.role, enabled: m.enabled }));
    const round = firstRound(panel, prepared.user, { haveKey: true });
    if (!round.questions.length) return bad("Every model is switched off (Model Panel).");
    await deleteKeys(`review-first:${setup.id}:`);
    await deleteKeys(`review-final:${setup.id}:`);
    const roleOf = (model: string) => panel.find((m) => m.model === model)?.role ?? "analysis";
    const job: Job = {
      setupId: setup.id, direction: setup.direction, symbol: ctx.settings.symbol, interval: settings.interval, user: prepared.user,
      png: round.questions.some((q) => q.vision) ? renderChartPng(candles).toString("base64") : "",
      questions: round.questions.map((q) => ({ ...q, role: roleOf(q.model) })),
      price: candles[candles.length - 1].close, atr: prepared.ta.atr14 ?? engine.atr(), startedAt: Date.now(),
    };
    await setJson(jobKey(setup.id), job);
    await log("info", `AI team asked to review the ${setup.direction} SBT setup on ${displayName(ctx.settings.symbol)} ${settings.interval} (${job.questions.length} models; shown only, the rules decide).`);
    return NextResponse.json({ setupId: setup.id, members: job.questions.map((q) => ({ model: q.model, role: q.role })), parallel: 6, teamReview: settings.teamReview });
  }

  const id = String(body.setupId ?? "");
  const job = await getJson<Job | null>(jobKey(id), null);
  if (!job) return bad("No review of that setup is running.", 404);

  if (body.op === "ask") {
    const q = job.questions.find((x) => x.model === body.model);
    if (!q) return bad("That model is not part of this review.");
    const r = await ask(q, job.png, settings.modelTimeout);
    const v: Verdict = r.ok ? { ...parseVerdict(q.model, r.text), ms: r.ms, seat: q.seat } : { ...failedVerdict(q.model, r.message, r.ms), seat: q.seat };
    await setJson(`review-first:${id}:${q.model}`, v);
    return NextResponse.json({ ok: v.ok, error: v.error });
  }

  if (body.op === "team-list" || body.op === "team") {
    const verdicts = await storedVerdicts(id, "first");
    const questions = teamReview(verdicts, job.user, { enabled: settings.teamReview });
    if (body.op === "team-list") return NextResponse.json({ members: questions.map((q) => ({ model: q.model })) });
    const q = questions.find((x) => x.model === body.model);
    if (!q) return bad("That model is not part of the team review.");
    const r = await ask(q, job.png, settings.modelTimeout);
    const final: Verdict = r.ok ? { ...parseVerdict(q.model, r.text), ms: r.ms, seat: q.seat } : failedVerdict(q.model, r.message, r.ms);
    if (final.ok) await setJson(`review-final:${id}:${q.model}`, final);
    return NextResponse.json({ ok: final.ok, error: final.error });
  }

  if (body.op === "finish") {
    let verdicts = await storedVerdicts(id, "first");
    for (const final of await storedVerdicts(id, "final")) verdicts = applyReview(verdicts, final);
    const input = makeConsensusInput({ price: job.price, atr: job.atr, minRewardRisk: settings.risk.min_reward_risk, minAgreeing: settings.risk.min_agreeing });
    const team = consensus(verdicts, input);
    const want = job.direction === "bullish" ? "buy" : "sell";
    const required = Math.max(1, Math.min(settings.risk.min_agreeing, team.voters));
    const confirmed = team.action === want && team.confidence >= settings.risk.min_confidence && team.agreeing >= required;
    // Counted against the setup's direction, whatever side the team took.
    let agreeing = 0, voters = 0;
    for (const v of verdicts) {
      if (!v.ok) continue;
      ++voters;
      if (v.action === want) ++agreeing;
    }
    const roleOf = (model: string) => job.questions.find((q) => q.model === model)?.role ?? "";
    const review: ReviewView = {
      setupId: id, time: Date.now(), done: true, confirmed, action: team.action, confidence: team.action === want ? team.confidence : 0,
      agreeing, voters, reasoning: team.reasoning, lead: team.lead,
      verdicts: verdicts.map((v) => ({
        source: v.source, role: roleOf(v.source), seat: v.seat, ok: v.ok, action: v.action, confidence: v.confidence, stop: v.stop,
        takeProfit: v.takeProfit, reasoning: v.reasoning, error: v.error, ms: v.ms, reviewed: v.reviewed, firstAction: v.firstAction,
      })),
    };
    await saveReview(id, review.time, review);
    const name = `${displayName(job.symbol)} ${job.interval}`;
    const summary = confirmed
      ? `AI team on the ${job.direction} SBT setup, ${name}: agrees (${team.agreeing} of ${team.voters}, confidence ${team.confidence.toFixed(1)}); shown only, the rules decide.`
      : `AI team on the ${job.direction} SBT setup, ${name}: does not agree (${team.voters} of ${verdicts.length} answered; ${team.action === want ? "too little agreement" : team.note || "they did not confirm it"}); shown only, the rules decide.`;
    await log("signal", summary);
    const line = teamMessage(teamCounts(verdicts));
    if (line) await log("info", line);
    await deleteKey(jobKey(id));
    await deleteKeys(`review-first:${id}:`);
    await deleteKeys(`review-final:${id}:`);
    await saveNow(); // the review is kept at once
    return NextResponse.json({ ok: true, summary: atmText(summary) });
  }
  return bad("Unknown step.");
}

// As the signed-in account (lib/session.ts).
// The AI calls count (a question, the team, the start); the list and the end do not.
const costly = async (req: Request) => ["start", "ask", "team"].includes(String(((await req.json().catch(() => ({}))) as { op?: unknown }).op));
export const POST = withUser(limited("review", RULES.review, handlePOST, costly));
