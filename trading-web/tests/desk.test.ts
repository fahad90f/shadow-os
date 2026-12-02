// SPDX-License-Identifier: GPL-3.0-or-later
// The AI Desk through the API with NVIDIA's service mocked, and the keys:
// never in the state the browser gets.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Candle, MarketSource } from "@/lib/market/types";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-desk-"));
process.env.DATABASE_URL = `file:${path.join(dir, "test.db")}`;
process.env.NVIDIA_API_KEY = "nvapi-secret-test-key-1234567890";
process.env.OANDA_TOKEN = "oanda-secret-test-token-0987654321";

const base = Date.now() - 200 * 60_000;
const feed: Candle[] = Array.from({ length: 200 }, (_, i) => ({
  openTime: base + i * 60_000, open: 4000 + Math.sin(i / 5) * 10, high: 4006 + Math.sin(i / 5) * 10,
  low: 3994 + Math.sin(i / 5) * 10, close: 4001 + Math.sin(i / 5) * 10, volume: 50, closed: i < 199,
}));
const source: MarketSource = {
  name: "oanda", label: "Scripted", markets: () => ["XAUUSD", "XAGUSD", "EURUSD"],
  candles: async (_s, _i, count) => feed.slice(-count),
  ticker: async (symbol) => ({ symbol, price: 4001, high: 4010, low: 3990, changePct: 0.2 }),
};
const sent: { model: string; system: string; user: string; auth: string }[] = [];

beforeAll(async () => {
  (await import("@/lib/market")).setTestSource(source);
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    sent.push({
      model: body.model, system: body.messages[0].content, user: body.messages[1].content,
      auth: String((init?.headers as Record<string, string>)?.Authorization ?? ""),
    });
    return new Response(JSON.stringify({ choices: [{ message: { content: "Gold is ranging; no setup is armed." }, finish_reason: "stop" }] }), { status: 200 });
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("the AI Desk", () => {
  it("answers with the live facts and keeps the conversation", async () => {
    const route = await import("@/app/api/desk/route");
    const r = await route.POST(new Request("http://x/api/desk", { method: "POST", body: JSON.stringify({ text: "Where is gold?" }) }));
    expect(r.status).toBe(200);
    expect(await r.text()).toBe("Gold is ranging; no setup is armed.");
    expect(sent.length).toBe(1);
    expect(sent[0].model).toBe("mistralai/mistral-large-4-1t-a52b"); // the first analysis model
    expect(sent[0].auth).toBe("Bearer nvapi-secret-test-key-1234567890"); // sent only to NVIDIA
    expect(sent[0].user).toContain("Live facts (JSON)");
    expect(sent[0].user).toContain("XAU/USD");
    expect(sent[0].user).toContain("Where is gold?");
    expect(sent[0].system).toContain("never promise a profit");
    const list = (await (await route.GET()).json()).messages as { role: string; text: string }[];
    expect(list.map((m) => m.role)).toEqual(["user", "desk"]);
  });

  it("never puts a key or token in what the browser gets", async () => {
    const { GET } = await import("@/app/api/state/route");
    const text = await (await GET()).text();
    expect(text).not.toContain("nvapi-secret");
    expect(text).not.toContain("oanda-secret");
    const state = JSON.parse(text);
    expect(state.ai.hasKey).toBe(true);
    expect(state.source.hasOandaToken).toBe(true);
  });
});
