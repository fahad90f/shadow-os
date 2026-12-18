// SPDX-License-Identifier: GPL-3.0-or-later
// The Model Panel's connection test: one short question to one model.
import { limited, RULES } from "@/lib/limits";
import { NextResponse } from "next/server";
import { chatCompletion, listModels } from "@/lib/ai";
import { hasNvidiaKey } from "@/lib/state";
import { withUser } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function handlePOST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { op?: string; model?: string };
  if (!hasNvidiaKey()) return NextResponse.json({ ok: false, error: "No NVIDIA_API_KEY on the server." }, { status: 400 });
  const apiKey = process.env.NVIDIA_API_KEY!.trim();
  if (body.op === "catalog") {
    const list = await listModels(apiKey);
    return NextResponse.json(list);
  }
  const model = String(body.model ?? "");
  if (!/^[\w.-]+\/[\w.:-]+$/.test(model)) return NextResponse.json({ ok: false, error: "Not a model id." }, { status: 400 });
  const r = await chatCompletion({
    apiKey, model, attempts: 1, timeoutMs: process.env.VERCEL ? 55_000 : 120_000,
    system: "You check a connection. Answer with one JSON object and nothing else.",
    user: 'Answer with {"ok": true}.',
  });
  return NextResponse.json(r.ok ? { ok: true, ms: r.ms } : { ok: false, ms: r.ms, error: `${r.code}: ${r.message}` });
}

// As the signed-in account (lib/session.ts).
export const POST = withUser(limited("models", RULES.models, handlePOST));
