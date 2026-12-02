"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// The AI team's review, run from the browser one model per request (a
// serverless function has a time limit; one model's answer fits in it).
// Only when asked: no setup is ever sent to the AI on its own.

import { BASE_PATH } from "@/lib/base";

export interface ReviewProgress {
  phase: "starting" | "round1" | "team" | "finishing" | "done" | "error";
  asked: number;
  answered: number;
  failed: number;
  message: string;
}

async function post(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await fetch(`${BASE_PATH}/api/review`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const answer = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  if (!r.ok) throw new Error(String(answer.error || `error ${r.status}`));
  return answer;
}

// At most 'limit' at a time.
async function pool<T>(items: T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await work(items[next++]);
  });
  await Promise.all(runners);
}

export async function runReview(onProgress: (p: ReviewProgress) => void): Promise<string> {
  const p: ReviewProgress = { phase: "starting", asked: 0, answered: 0, failed: 0, message: "" };
  const tell = () => onProgress({ ...p });
  try {
    tell();
    const job = await post({ op: "start" });
    const setupId = String(job.setupId);
    const members = (job.members as { model: string; role: string }[]) ?? [];
    const parallel = Number(job.parallel) || 6;
    p.phase = "round1";
    p.asked = members.length;
    tell();
    await pool(members, parallel, async (m) => {
      try {
        const v = await post({ op: "ask", setupId, model: m.model, role: m.role });
        if (v.ok) p.answered++;
        else p.failed++;
      } catch {
        p.failed++;
      }
      tell();
    });
    const team = (job.teamReview as boolean) ? ((await post({ op: "team-list", setupId })).members as { model: string }[]) : [];
    if (team.length >= 2) {
      p.phase = "team";
      tell();
      await pool(team, parallel, async (m) => {
        try {
          await post({ op: "team", setupId, model: m.model });
        } catch {
          /* the first call stands */
        }
      });
    }
    p.phase = "finishing";
    tell();
    const done = await post({ op: "finish", setupId });
    p.phase = "done";
    p.message = String(done.summary ?? "");
    tell();
    return "";
  } catch (e) {
    p.phase = "error";
    p.message = (e as Error).message;
    tell();
    return p.message;
  }
}
