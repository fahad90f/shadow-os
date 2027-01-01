// SPDX-License-Identifier: GPL-3.0-or-later
// What becomes of a trade, in the Discord channel (lib/discord.ts): its stop
// moved (break-even, the trailing stop, by hand) and how it closed, each once,
// with the result in R and never in money. A fresh JSON database file, a
// scripted price feed and a stand-in for Discord.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Candle, MarketSource } from "@/lib/market/types";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-discord-trades-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
process.env.SESSION_SECRET = "a synthetic session secret for the tests only";
process.env.ADMIN_PASSWORD = "a test admin password";
delete process.env.OANDA_TOKEN;
delete process.env.MARKET_SOURCE;
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

interface Post { content: string; allowed_mentions: { parse: string[] }; embeds: { description?: string; color: number; fields: { name: string; value: string }[] }[] }
const posts: Post[] = [];
const discordFetch = (async (_url: string, init: RequestInit = {}) => {
  if ((init.method ?? "GET") === "GET") return Response.json({ id: "123456789012345678", channel_id: "222222222222222222", name: "Setups" });
  posts.push(JSON.parse(String(init.body)) as Post);
  return new Response(null, { status: 204 });
}) as typeof fetch;

const MIN = 60_000;
const base = Math.floor(Date.now() / MIN) * MIN - 30 * MIN;
const MARKETS = ["XAUUSD", "XAGUSD", "EURUSD", "GBPUSD", "USOIL", "AUDUSD", "NZDUSD", "USDCHF"];
const feeds: Record<string, Candle[]> = {};
const source: MarketSource = {
  name: "oanda", label: "Scripted", markets: () => MARKETS,
  candles: async (symbol, interval, count, before) => (interval === "1m" ? feeds[symbol] ?? [] : []).filter((c) => !before || c.openTime < before).slice(-count),
  ticker: async (symbol) => ({ symbol, price: feeds[symbol]?.at(-1)?.close ?? 0, high: 0, low: 0, changePct: 0 }),
};

let bot: typeof import("@/lib/bot");
let settings: typeof import("@/lib/settings");
let db: typeof import("@/lib/db");
let discord: typeof import("@/lib/discord");

beforeAll(async () => {
  (await import("@/lib/market")).setTestSource(source);
  bot = await import("@/lib/bot");
  settings = await import("@/lib/settings");
  db = await import("@/lib/db");
  discord = await import("@/lib/discord");
  discord.setDiscordFetch(discordFetch);
  expect(await discord.connectDiscord(`https://discord.com/api/webhooks/123456789012345678/${"synthetic-token_".padEnd(68, "x")}`)).toBe("");
  expect(await settings.changeSetting("risk", "breakeven_pct", 50)).toBe("");
});
beforeEach(() => { posts.length = 0; });

type Bar = [open: number, high: number, low: number, close: number];
const account = async () => (await bot.loadAccount(await settings.loadSettings())).account;
// A trade at 100 with its stop 2 away (R = 2), opened at minute 2 by 'model' on 'interval'; then the minutes from 3 on.
async function open(symbol: string, target: number, buy = true, interval = "5m", model = "[SBT Model 9] ") {
  const acc = await bot.loadAccount(await settings.loadSettings());
  const r = acc.account.open(symbol, buy, 1, 100, buy ? 98 : 102, target, base + 2 * MIN + 10_000, 70, "sbt", `${model}a test trade`);
  expect(r.error).toBe("");
  acc.account.describe(r.position.id, interval, "");
  await bot.saveAccount(acc.account, false, 0);
  return r.position.id;
}
async function look(symbol: string, bars: Bar[]) {
  const all: Bar[] = [[100, 100, 100, 100], [100, 100, 100, 100], [100, 100, 100, 100], ...bars];
  feeds[symbol] = all.map(([o, high, low, close], i) => ({ openTime: base + i * MIN, open: o, high, low, close, volume: 100, closed: i < all.length - 1 }));
  await bot.tick(true);
}
const titles = () => posts.map((p) => p.content.replace("@everyone ", "").replace(/\*\*/g, ""));
const fieldsOf = (p: Post) => Object.fromEntries(p.embeds[0].fields.map((f) => [f.name, f.value]));

describe("what becomes of a trade, in Discord", () => {
  it("break-even, then the target: one message each, in R, with the ping", async () => {
    await open("XAUUSD", 103); // halfway: 101.5, before 1R (102)
    const bars: Bar[] = [[100, 100.5, 99.5, 100.4], [100.4, 101.6, 100.3, 101.5]];
    await look("XAUUSD", bars);
    expect(titles()).toEqual(["🛡️ Break-even: BUY XAU/USD 5m, the stop is at the entry now"]);
    expect(posts[0].allowed_mentions).toEqual({ parse: ["everyone"] });
    expect(fieldsOf(posts[0])).toEqual({ Pair: "XAU/USD", Side: "BUY", Timeframe: "5m", Model: "ATM Model 9", Entry: "100.00", "Stop loss now": "100.00", "Take profit": "103.00", "Result at the stop": "0.00R" });
    await look("XAUUSD", [...bars, [101.5, 101.7, 101.2, 101.6]]); // still past halfway: not said again
    expect(posts).toHaveLength(1);
    await look("XAUUSD", [...bars, [101.5, 101.7, 101.2, 101.6], [101.6, 101.9, 101.5, 101.8], [101.8, 103.2, 101.7, 103.1]]);
    expect(titles().slice(1)).toEqual(["🎯 Take profit hit: BUY XAU/USD 5m"]);
    const end = posts.at(-1)!;
    expect(fieldsOf(end)).toMatchObject({ Exit: "103.00", Result: "+1.50R" }); // from the first stop, 98
    expect(JSON.stringify(posts)).not.toMatch(/USD [0-9.]+[^0-9.m]|[0-9] USD|SBT|fahad|balance|lot|\$/i); // nobody's money, nor whose account
    expect((await account()).positions()).toEqual([]);
  });

  it("the stop loss, for a sell", async () => {
    await open("XAGUSD", 94, false, "15m", "[QML] ");
    await look("XAGUSD", [[100, 100.5, 99.5, 100.4], [100.4, 102.1, 100.3, 102]]);
    expect(titles()).toEqual(["🛑 Stop loss hit: SELL XAG/USD 15m"]);
    expect(fieldsOf(posts[0])).toMatchObject({ Model: "QML model", Exit: "102.00", "Stop loss": "102.00", Result: "-1.00R" });
  });

  it("stopped at break-even", async () => {
    await open("USOIL", 103);
    await look("USOIL", [[100, 101.6, 100, 101.5]]);
    await look("USOIL", [[100, 101.6, 100, 101.5], [101.5, 101.5, 99.9, 100]]);
    expect(titles()).toEqual([expect.stringContaining("Break-even: BUY"), expect.stringContaining("🛡️ Closed at break-even: BUY")]);
    expect(fieldsOf(posts[1]).Result).toBe("0.00R");
  });

  it("the trailing stop: each step it locks, once a run however far it went, then that it was hit", async () => {
    await open("EURUSD", 120);
    const up: Bar[] = [[100, 102.1, 100, 102.05]];
    await look("EURUSD", up); // 1R: +1R locked
    await look("EURUSD", [...up, [102.05, 103, 102.04, 102.9]]); // follows, no whole R more: not said
    expect(titles()).toEqual(["🔒 Trailing stop: BUY EUR/USD 5m, the stop is at 102.00 now"]);
    expect(fieldsOf(posts[0])["Result at the stop"]).toBe("+1.00R");
    const far: Bar[] = [...up, [102.05, 103, 102.04, 102.9], [103, 106.2, 102.9, 106.1], [106.1, 108.2, 106, 108.1]];
    await look("EURUSD", far); // two steps in one run
    expect(posts).toHaveLength(2);
    expect(fieldsOf(posts[1])["Result at the stop"]).toBe("+3.10R");
    await look("EURUSD", [...far, [108, 108, 105, 105.1]]);
    expect(titles()[2]).toBe("🔒 Trailing stop hit: BUY EUR/USD 5m");
    expect(fieldsOf(posts[2]).Result).toBe("+3.10R");
  });

  it("the stop moved and the trade closed in one run: both, in that order", async () => {
    await open("GBPUSD", 120);
    await look("GBPUSD", [[100, 102.1, 100, 102.05], [102.05, 102.06, 101, 101.2]]);
    expect(titles()).toEqual([expect.stringContaining("Trailing stop: BUY"), expect.stringContaining("Trailing stop hit: BUY")]);
  });

  it("a stop set by hand and a trade closed by hand, sent when asked", async () => {
    const id = await open("AUDUSD", 120);
    await look("AUDUSD", [[100, 101, 100, 100.9]]);
    expect(posts).toEqual([]);
    expect(await bot.changeStop(id, "sl")).toBe(""); // it is there already: nothing to say
    expect(await bot.changeStop(id, "be")).toBe("");
    expect(await bot.changeStop(id, "auto")).toBe(""); // the stop stays where it is: nothing to say
    expect(await bot.changeStop(id, "sl")).toBe("");
    expect(posts).toEqual([]);
    await discord.sendDiscord();
    expect(titles()).toEqual([expect.stringContaining("Break-even: BUY AUD/USD 5m"), expect.stringMatching(/^↩️ Stop loss: BUY AUD\/USD 5m, back at its first place, 98\.00/)]);
    posts.length = 0;
    expect(await bot.closeByHand(id)).toBe("");
    await Promise.all([discord.sendDiscord(), discord.sendDiscord()]);
    expect(titles()).toEqual(["✋ Closed by hand: BUY AUD/USD 5m"]);
    expect(fieldsOf(posts[0]).Result).toBe("+0.45R");
  });

  it("each of the two has its own switch, and only the chosen timeframes are posted", async () => {
    expect(await discord.changeDiscord("stop", false)).toBe("");
    await open("NZDUSD", 103);
    await look("NZDUSD", [[100, 101.6, 100, 101.5]]);
    await look("NZDUSD", [[100, 101.6, 100, 101.5], [101.5, 101.5, 99.9, 100]]);
    expect(titles()).toEqual([expect.stringContaining("Closed at break-even")]);
    expect(await discord.changeDiscord("stop", true)).toBe("");
    expect(await discord.changeDiscord("closed", false)).toBe("");
    posts.length = 0;
    await open("USDCHF", 103);
    await look("USDCHF", [[100, 101.6, 100, 101.5]]);
    await look("USDCHF", [[100, 101.6, 100, 101.5], [101.5, 101.5, 99.9, 100]]);
    expect(titles()).toEqual([expect.stringContaining("Break-even: BUY")]);
    expect(await discord.changeDiscord("closed", true)).toBe("");
    expect(await discord.changeDiscord("timeframes", ["15m"])).toBe("");
    posts.length = 0;
    await open("USDCHF", 103);
    await look("USDCHF", [[100, 100, 97, 97.5]]);
    expect((await account()).positions()).toEqual([]);
    expect(posts).toEqual([]);
    expect((await db.activity(5)).some((a) => a.text.includes("stopped out"))).toBe(true);
  });
});
