// SPDX-License-Identifier: GPL-3.0-or-later
// The AI team's review through the API, one model per request, with NVIDIA's
// service mocked: only when asked, every enabled model asked once (vision
// models with the chart picture), the team review, the consensus kept with
// the setup and shown only (no trade is placed or changed by it).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Candle, MarketSource } from "@/lib/market/types";
import { bullish } from "./fixtures/sbt-charts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-review-"));
process.env.DATABASE_URL = `file:${path.join(dir, "test.db")}`;
process.env.NVIDIA_API_KEY = "nvapi-test-not-a-real-key";
delete process.env.OANDA_TOKEN;

let feed: Candle[] = [];
const source: MarketSource = {
  name: "kraken", label: "Scripted", markets: () => ["XAUUSD", "EURUSD", "PAXGUSD", "GBPUSD"],
  candles: async (_s, _i, count) => feed.slice(-count),
  ticker: async (symbol) => ({ symbol, price: 100, high: 0, low: 0, changePct: 0 }),
};

const asked: { model: string; image: boolean; review: boolean }[] = [];
const realFetch = globalThis.fetch;

beforeAll(async () => {
  (await import("@/lib/market")).setTestSource(source);
  const settings = await import("@/lib/settings");
  await settings.changeSetting("market", "symbol", "XAUUSD");
  await settings.changeSetting("market", "interval", "1m");
  await settings.changeSetting("sbt", "validation", false);
  for (const m of ["model2", "model3", "model4", "model5", "model7a", "model7b", "model8a", "model8b", "model9", "model10"])
    await settings.changeSetting("sbt", m, false);
  // A long warm-up, then the bullish chart up to its BOS: Model 1 is armed.
  const base = Date.now() - 120 * 60_000;
  const warm: Candle[] = [];
  for (let i = 0; i < 70; i++) warm.push({ openTime: base + i * 60_000, open: 100, high: 100.6, low: 99.6, close: i % 2 ? 100 : 100.3, volume: 100, closed: true });
  feed = [...warm, ...bullish().slice(0, 30).map((c, i) => ({ ...c, volume: 100, openTime: base + (70 + i) * 60_000, closed: true }))];
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    if (!String(url).startsWith("https://integrate.api.nvidia.com/")) return realFetch(url, init);
    const body = JSON.parse(String(init?.body));
    const user = body.messages.find((m: { role: string }) => m.role === "user");
    const image = Array.isArray(user.content);
    const text = image ? user.content.map((p: { text?: string }) => p.text ?? "").join("") : user.content;
    asked.push({ model: body.model, image, review: text.includes("Team review.") });
    const holdModel = body.model.includes("gemma-3-4b");
    const answer = JSON.stringify({ action: holdModel ? "hold" : "buy", confidence: holdModel ? 0 : 72, stop_loss: holdModel ? 0 : 99.6, take_profit: holdModel ? 0 : 106.5, reasoning: "A clean 1-2-3 with a decisive break." });
    return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: answer }, finish_reason: "stop" }] }), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  const bot = await import("@/lib/bot");
  await bot.tick(true);
});

afterAll(() => {
  vi.unstubAllGlobals();
  fs.rmSync(dir, { recursive: true, force: true });
});

const post = async (body: Record<string, unknown>) => {
  const { POST } = await import("@/app/api/review/route");
  const r = await POST(new Request("http://x/api/review", { method: "POST", body: JSON.stringify(body) }));
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
};

describe("the AI team's review", () => {
  it("runs only when asked and is shown only", async () => {
    const bot = await import("@/lib/bot");
    const settings = await import("@/lib/settings");
    const view = await bot.viewOf(await settings.loadSettings());
    expect(view?.sbt?.status).toBe("armed");
    expect(asked).toEqual([]); // nothing was sent to the AI on its own

    const start = await post({ op: "start" });
    expect(start.status).toBe(200);
    const members = start.body.members as { model: string; role: string }[];
    expect(members.length).toBe(14); // the built-in panel
    const setupId = String(start.body.setupId);
    for (const m of members) expect((await post({ op: "ask", setupId, model: m.model })).status).toBe(200);
    expect(asked.length).toBe(14);
    expect(asked.filter((a) => a.image).map((a) => a.model).sort()).toEqual(
      ["nvidia/cosmos-reason2-8b", "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning", "nvidia/nemotron-3.5-super-vl-120b-a12b"]);
    const team = (await post({ op: "team-list", setupId })).body.members as { model: string }[];
    expect(team.length).toBe(6); // the six seats of the analysis team
    for (const m of team) await post({ op: "team", setupId, model: m.model });
    expect(asked.filter((a) => a.review).length).toBe(6);
    const done = await post({ op: "finish", setupId });
    expect(done.status).toBe(200);
    expect(String(done.body.summary)).toContain("shown only, the rules decide");
    const review = await bot.reviewOf(setupId);
    expect(review?.done).toBe(true);
    expect(review?.voters).toBe(14);
    expect(review?.agreeing).toBe(13);
    expect(review?.confirmed).toBe(true);
    expect(review?.verdicts.filter((v) => v.reviewed).length).toBe(6);
    // The review changed no trade.
    const { account } = await bot.loadAccount(await settings.loadSettings());
    expect(account.positions()).toEqual([]);
  });

  it("refuses without a key", async () => {
    const key = process.env.NVIDIA_API_KEY;
    delete process.env.NVIDIA_API_KEY;
    const r = await post({ op: "start" });
    process.env.NVIDIA_API_KEY = key;
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toContain("NVIDIA_API_KEY");
  });
});
