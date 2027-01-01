// SPDX-License-Identifier: GPL-3.0-or-later
// The setup alerts in the Discord channel (lib/discord.ts): a setup made, its
// price at the testing point, its trade executed, each once and in this order,
// from the one account followed; and Discord failing never touches a trade.
// A fresh JSON database file, a scripted price feed and a stand-in for Discord.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Candle, MarketSource } from "@/lib/market/types";
import { MIDDAY_PAKISTAN } from "./setup";
import { Engine } from "@/lib/sbt";
import {
  bullish, mirror, model10Bullish, model2Bullish, model3Bullish, model4Bullish, model5Bullish, model7aBullish, model7bBullish, model8aBullish, model8bBullish, model9Bullish, only,
} from "./fixtures/sbt-charts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-discord-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
process.env.SESSION_SECRET = "a synthetic session secret for the tests only";
process.env.ADMIN_PASSWORD = "a test admin password";
delete process.env.OANDA_TOKEN;
delete process.env.MARKET_SOURCE;
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const TOKEN = "synthetic-token_".padEnd(68, "x");
const HOOK = `https://discord.com/api/webhooks/123456789012345678/${TOKEN}`;

interface Post { content: string; allowed_mentions: { parse: string[] }; embeds?: { description?: string; fields: { name: string; value: string }[] }[] }
const posts: Post[] = [];
const asked: string[] = [];
let answers: (() => Response)[] = []; // what Discord says next; then: accepted
const discordFetch = (async (url: string, init: RequestInit = {}) => {
  asked.push(String(url));
  if ((init.method ?? "GET") === "GET") return Response.json({ id: "123456789012345678", channel_id: "222222222222222222", name: "Setups", token: TOKEN });
  const next = answers.shift();
  if (next) return next();
  posts.push(JSON.parse(String(init.body)) as Post);
  return new Response(null, { status: 204 });
}) as typeof fetch;

const feeds: Record<string, Candle[]> = {};
const source: MarketSource = {
  name: "kraken", label: "Scripted",
  markets: () => ["XAUUSD", "EURUSD", "GBPUSD", "AUDUSD", "USDCHF", "NZDUSD", "USDJPY"],
  candles: async (symbol, _i, count) => (feeds[symbol] ?? []).slice(-count),
  ticker: async (symbol) => ({ symbol, price: feeds[symbol]?.at(-1)?.close ?? 0, high: 0, low: 0, changePct: 0 }),
};
// The bullish Model 1 chart: closed up to 'upTo', the next one forming ('now': where it stands).
function chart(upTo: number, base: number, now: Partial<Candle> = {}): Candle[] {
  const v = bullish().map((c, i) => ({ ...c, volume: 100, openTime: base + i * 60_000 }));
  const f = v[upTo + 1];
  return [...v.slice(0, upTo + 1).map((c) => ({ ...c, closed: true })), { ...f, closed: false, high: f.open, low: f.open, close: f.open, ...now }];
}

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
  const s = await settings.loadSettings();
  await settings.saveSettings({ ...s, interval: "1m", symbol: "XAUUSD", watchlist: { ...s.watchlist, [s.source]: ["XAUUSD"] } });
  for (const m of ["model2", "model3", "model4", "model5", "model7a", "model7b", "model8a", "model8b", "model9", "model10", "validation"])
    expect(await settings.changeSetting("sbt", m, false)).toBe("");
  expect(await settings.changeSetting("sbt", "zone", "wick")).toBe("");
  expect(await settings.changeSetting("hours", "enabled", false)).toBe("");
  expect(await settings.changeSetting("news", "enabled", false)).toBe("");
  expect(await settings.changeSetting("engine", "autoTrade", true)).toBe("");
  expect(await settings.changeSetting("risk", "max_open_positions", 10)).toBe("");
});
beforeEach(() => { posts.length = 0; asked.length = 0; answers = []; });

// The market 'symbol' minute by minute from before the setup to its entry.
async function play(symbol: string, run: () => Promise<unknown> = () => bot.tick(true)) {
  expect(await settings.changeSetting("market", "add", symbol)).toBe("");
  for (const k of Object.keys(feeds)) delete feeds[k];
  const realNow = Date.now, base = Math.floor((realNow() - 3_600_000) / 60_000) * 60_000;
  const at = async (i: number, now?: Partial<Candle>, second = 5) => {
    Date.now = () => base + i * 60_000 + second * 1000;
    feeds[symbol] = chart(i - 1, base, now);
    await run();
  };
  try {
    for (let i = 20; i <= 33; i++) await at(i);
    await at(34); // the retest's candle has only opened (102.2), above the zone (its top 101.4)
    const before = posts.length;
    await at(34, { low: 101.35, close: 101.5 }, 30); // it reaches the zone
    await at(34, { low: 101.2, close: 101.3 }, 45); // and stays there: said once
    const during = posts.length;
    await at(35); // it closed in the zone: the entry
    await at(35, {}, 40);
    return { before, during };
  } finally {
    Date.now = realNow;
  }
}
const kindsOf = (list: Post[]) => list.map((p) => (/Setup made/.test(p.content) ? "made" : /Be ready/.test(p.content) ? "test" : /Trade executed/.test(p.content) ? "executed" : "?"));
const fieldsOf = (p: Post) => Object.fromEntries(p.embeds![0].fields.map((f) => [f.name, f.value]));
const opened = async (symbol: string) => (await bot.loadAccount(await settings.loadSettings())).account.positions().filter((p) => p.symbol === symbol);

describe("the setup alerts in Discord", () => {
  it("posts nothing before a channel is connected, and takes only a Discord webhook", async () => {
    await play("AUDUSD");
    expect(await opened("AUDUSD")).toHaveLength(1);
    expect(asked).toEqual([]);
    for (const bad of ["", "http://discord.com/api/webhooks/123456789012345678/" + TOKEN, "https://discord.com.evil.example/api/webhooks/123456789012345678/" + TOKEN,
      "https://evil.example/?https://discord.com/api/webhooks/123456789012345678/" + TOKEN, "https://discord.com/api/webhooks/123456789012345678/short", HOOK + "?wait=true"])
      expect(await discord.connectDiscord(bad)).toMatch(/not a Discord webhook/);
    expect(asked).toEqual([]);
    expect(await discord.connectDiscord(` ${HOOK} `)).toBe("");
    expect(asked).toEqual([HOOK]);
    const view = await discord.discordView();
    expect(view).toMatchObject({ connected: true, channel: "222222222222222222", name: "Setups", account: "fahad", made: true, test: true, executed: true, stop: true, closed: true, everyone: true });
    // The address is kept encrypted, and never given out.
    await db.saveNow();
    expect(JSON.stringify(view)).not.toContain(TOKEN);
    expect(fs.readFileSync(process.env.DATABASE_FILE!, "utf8")).not.toContain(TOKEN);
  });

  it("says a setup made, then be ready at the testing point, then the trade, each once with @everyone", async () => {
    const { before, during } = await play("EURUSD");
    expect(kindsOf(posts)).toEqual(["made", "test", "executed"]);
    expect([before, during]).toEqual([1, 2]);
    for (const p of posts) {
      expect(p.content.startsWith("@everyone **")).toBe(true);
      expect(p.allowed_mentions).toEqual({ parse: ["everyone"] });
      expect(p.content).toContain("BUY EUR/USD 1m");
      expect(JSON.stringify(p)).not.toMatch(/SBT|fahad/);
      expect(fieldsOf(p)).toMatchObject({ Pair: "EUR/USD", Side: "BUY", Timeframe: "1m", Model: "ATM Model 1" });
    }
    const [made, test, executed] = posts.map(fieldsOf);
    expect(made["Testing point"]).toMatch(/ – 101\.40$/);
    expect(made["Take profit (planned)"]).toBe("104.40"); // Level 3 as it stood then
    expect(posts[0].embeds![0].description).toMatch(/target can still move/);
    expect(test["Take profit (planned)"]).toBe("105.80");
    expect(test["Price now"]).toBe("101.50");
    const [p] = await opened("EURUSD");
    expect(executed.Entry).toBe(p.entry.toFixed(2));
    expect(Number(executed["Stop loss"])).toBeCloseTo(p.stop, 2);
    expect(executed["Take profit"]).toBe("105.80");
    expect(executed).not.toHaveProperty("Testing point");
  });

  it("follows one account only, and leaves out what is switched off", async () => {
    const accounts = await import("@/lib/accounts");
    for (const name of ["fahad", "other"]) await accounts.createAccount(name, "a long test password 9");
    expect(await accounts.botAccounts()).toEqual(expect.arrayContaining(["fahad", "other"]));
    const mine = await settings.loadSettings();
    await db.asUser("other", () => settings.saveSettings(mine));
    expect(await discord.changeDiscord("account", "nobody")).toMatch(/no such account/i);
    expect(await discord.changeDiscord("everyone", "yes")).toMatch(/on or off/);
    expect(await discord.changeDiscord("everyone", false)).toBe("");
    expect(await discord.changeDiscord("test", false)).toBe("");
    await db.asUser("other", () => settings.changeSetting("market", "add", "GBPUSD"));
    await play("GBPUSD", () => bot.tickScheduled()); // both accounts see and trade it
    expect(await db.asUser("other", () => opened("GBPUSD"))).toHaveLength(1);
    expect(kindsOf(posts)).toEqual(["made", "executed"]);
    for (const p of posts) {
      expect(p.content.startsWith("**")).toBe(true);
      expect(p.allowed_mentions).toEqual({ parse: [] });
    }
    expect(await discord.changeDiscord("everyone", true)).toBe("");
    expect(await discord.changeDiscord("test", true)).toBe("");
  });

  it("trades on when Discord fails, says so once without the address, and sends it later", async () => {
    const down = () => { throw new Error(`could not reach ${HOOK}`); };
    answers = [down, down, () => Response.json({ retry_after: 0.4 }, { status: 429 })];
    await play("USDCHF");
    expect(await opened("USDCHF")).toHaveLength(1);
    expect(kindsOf(posts)).toEqual(["made", "test", "executed"]); // late, not lost, not twice
    const log = (await db.activity()).map((a) => a.text).filter((t) => t.startsWith("Discord"));
    expect(log).toEqual(["Discord: Discord did not answer."]);
    expect((await discord.discordView()).error).toBe("");
  });

  it("says a structure once, whichever models read it, and nothing in the hours the bot does not trade", async () => {
    const hours = await import("@/lib/hours");
    const models = ["model2", "model7a", "model7b", "model8a", "model8b", "model9", "model10"];
    for (const m of models) expect(await settings.changeSetting("sbt", m, true)).toBe("");
    await play("NZDUSD");
    const armed = (await db.activity()).filter((a) => a.text.includes("NZD/USD") && a.text.includes("Waiting for the retest"));
    expect(armed.length).toBeGreaterThan(1); // the log has every model's
    expect(kindsOf(posts).filter((k) => k === "made")).toHaveLength(1);
    expect(kindsOf(posts)).toContain("executed");
    posts.length = 0;
    expect(await settings.changeSetting("hours", "enabled", true)).toBe("");
    hours.setTestClock(() => Date.UTC(2026, 11, 17, 21, 0)); // 02:00 in Pakistan
    try {
      await play("USDJPY");
    } finally {
      hours.setTestClock(() => MIDDAY_PAKISTAN);
      await settings.changeSetting("hours", "enabled", false);
    }
    expect(posts).toEqual([]);
    for (const m of models) await settings.changeSetting("sbt", m, false);
  });

  it("posts only the timeframes chosen", async () => {
    expect(await discord.changeDiscord("timeframes", ["7m"])).toMatch(/Unknown timeframe/);
    expect(await discord.changeDiscord("timeframes", ["15m", "5m"])).toBe("");
    expect((await discord.discordView()).timeframes).toEqual(["5m", "15m"]);
    expect(await discord.discordWants("1m")).toBeNull();
    expect(await discord.discordWants("5m")).toEqual({ made: true, test: true, executed: true, stop: true, closed: true });
    expect(await discord.changeDiscord("timeframes", [])).toBe("");
    expect(await discord.discordWants("1m")).not.toBeNull();
  });

  it("calls the testing point one on the candle that is each model's test, in both directions", () => {
    const charts = [[1, bullish()], [2, model2Bullish()], [3, model3Bullish()], [4, model4Bullish()], [5, model5Bullish()], [71, model7aBullish()],
      [72, model7bBullish()], [81, model8aBullish()], [82, model8bBullish()], [9, model9Bullish()], [10, model10Bullish()]] as const;
    for (const [model, chart] of charts) for (const candles of [chart, mirror(chart)]) {
      const engine = new Engine({ ...only(model), validation: false, modelOrder: false, touchEntry: false });
      let ready = -1, tested = -1;
      candles.forEach((c, i) => {
        const open = { ...c, volume: 1, closed: false };
        engine.forming({ ...open, high: c.open, low: c.open, close: c.open });
        engine.forming(open);
        if (tested < 0 && ready < 0 && engine.setups().some((s) => s.status === "armed" && bot.atTestPoint(s, open))) ready = i;
        if (tested < 0 && engine.close({ ...open, closed: true }).some((e) => e.kind === "triggered")) tested = i;
      });
      expect(tested, `Model ${model}`).toBeGreaterThan(0);
      expect(ready, `Model ${model}`).toBe(tested); // said while that candle was still open
    }
  });

  it("drops what is too old to say", async () => {
    const alert = { kind: "test" as const, symbol: "EURUSD", interval: "5m", buy: false, model: "SBT Model 9", zone: null, others: [], entry: 0, now: 1.1, stop: 1.2, target: 1, rewardRisk: 1, note: "" };
    discord.noteAlert({ ...alert, time: Date.now() - 10 * 60_000 });
    discord.noteAlert({ ...alert, time: Date.now() - 60_000 });
    await discord.sendNoted();
    expect(posts).toHaveLength(1);
  });

  it("is the admin's alone, tests the channel without a ping, and disconnects", async () => {
    const route = await import("@/app/api/admin/discord/route");
    const { createAdminSession, requestInfo } = await import("@/lib/authstore");
    const url = "http://localhost/trading/api/admin/discord";
    const call = (body: unknown, cookie = "") => route.POST(new Request(url, { method: "POST", headers: { "Content-Type": "application/json", cookie }, body: JSON.stringify(body) }));
    expect((await route.GET(new Request(url))).status).toBe(401);
    expect((await call({ action: "disconnect" })).status).toBe(401);
    const cookie = `st_admin=${await createAdminSession(requestInfo(new Headers()), process.env.ADMIN_PASSWORD!)}`;
    const r = await call({ action: "test" }, cookie);
    expect(r.status).toBe(200);
    expect(await r.text()).not.toContain(TOKEN);
    expect(posts).toHaveLength(1);
    expect(posts[0].content).not.toContain("@everyone");
    expect((await call({ action: "connect", url: "https://example.com/" }, cookie)).status).toBe(400);
    expect(((await (await call({ action: "disconnect" }, cookie)).json()) as { discord: { connected: boolean } }).discord.connected).toBe(false);
    expect((await call({ action: "test" }, cookie)).status).toBe(400);
  });
});
