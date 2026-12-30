// SPDX-License-Identifier: GPL-3.0-or-later
// The broker's own candles (lib/market/mt5.ts): asked for in the file an MT5 on
// the Windows VPS reads, told behind its status, put on UTC, and shown with the
// strategy's setups (/api/broker, /api/candles?source=mt5) beside the bot, which
// keeps reading its own price service. The EA's side runs in
// parity/mql/run-bridge.ts; here a stand-in answers as it does.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { intervalMs, type Candle } from "@/lib/market/types";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-mt5candles-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
process.env.SESSION_SECRET = "a test secret that is long enough for sealing";
process.env.MFA_REQUIRED = "0";
process.env.MARKET_SOURCE = "demo";
delete process.env.OANDA_TOKEN;
afterAll(() => { vi.useRealTimers(); fs.rmSync(dir, { recursive: true, force: true }); });

const mt5 = await import("@/lib/market/mt5");
const market = await import("@/lib/market");
let host: typeof import("@/lib/mt5host");
let db: typeof import("@/lib/db");

const SERVER = "ICMarketsSC-Demo", H = 3_600_000, MIN = 60_000;

// A broker: 5m candles that swing on several scales, none at the weekend of its clock.
const DIGITS = 2, scale = 10 ** DIGITS;
let seed = 7;
const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const NOW = Date.parse("2026-11-18T15:01Z"); // a Wednesday; New York ended its summer time within these candles
const market5: { t: number; o: number; h: number; l: number; c: number; v: number }[] = []; // t: the broker's clock, in seconds
{
  let last = 400_000, n = 0;
  const end = Math.floor(mt5.brokerTime(NOW) / 300) * 300;
  for (let t = end - 14_000 * 300; t <= end; t += 300) {
    if ([0, 6].includes(new Date(t * 1000).getUTCDay())) continue;
    const c = last + Math.round((random() - 0.5) * 600 + Math.sin(n / 9) * 120 + Math.sin(n / 47) * 80);
    market5.push({ t, o: last, h: Math.max(last, c) + Math.round(random() * 200), l: Math.min(last, c) - Math.round(random() * 200), c, v: 10 + (n % 7) });
    last = c;
    n++;
  }
}
const encode = (list: typeof market5, step = 300) => list.map((b, i) => `${i ? (b.t - list[i - 1].t) / step : 0},${b.o - (i ? list[i - 1].c : 0)},${b.h - b.o},${b.o - b.l},${b.c - b.o},${b.v}`).join(";");

// The EA (Candles() in the .mq5): what it tells when asked this at that time.
let asked: string[] = [];
function ea(line: string, now: number, { ahead = 0, steady = 500, markets = ["XAUUSD"], from = 0 } = {}): string {
  const clock = mt5.brokerTime(now), there = market5.filter((b) => b.t <= clock && b.t >= from);
  let out = `F|${clock}|${ahead || mt5.clockAhead(now) / 1000}|${steady}\n`;
  for (const ask of line.trim().slice(2).split(",").filter(Boolean)) {
    asked.push(ask);
    const [symbol, minutes, start, before, count] = ask.split(":"), n = Number(count);
    if (!markets.includes(symbol)) { out += `B|${symbol}|${minutes}|0|x|0|0|\n`; continue; }
    if (minutes !== "5") continue; // still being read
    const fresh = Number(start) ? there.filter((b) => b.t >= Number(start)) : there.slice(-n);
    if (fresh.length) out += `B|${symbol}|5|${DIGITS}|n|${before}|${fresh[0].t}|${encode(fresh)}\n`;
    if (Number(before)) {
      const older = there.filter((b) => b.t < Number(before)).slice(-n);
      out += `B|${symbol}|5|${DIGITS}|o|${before}|${older[0]?.t ?? 0}|${encode(older)}\n`;
    }
  }
  return out;
}
const round = (now = NOW, how?: Parameters<typeof ea>[2]) => { vi.setSystemTime(now); mt5.feedsCandles("ann", SERVER, true, now); mt5.takeCandles(ea(mt5.candleLine(now), now, how), now); };
const want = (symbol = "XAUUSD", interval = "5m", count = 5000) => mt5.mt5Source(true).candles(symbol, interval, count).then((c) => c, (e: Error) => e);
const right = (list: Candle[], now = NOW) => {
  expect(String(list)).not.toMatch(/^Error/);
  const there = market5.filter((b) => b.t <= mt5.brokerTime(now)).slice(-list.length);
  expect(list.map((c) => [c.openTime, c.open, c.high, c.low, c.close, c.volume])).toEqual(there.map((b) => [mt5.utcOf(b.t), b.o / scale, b.h / scale, b.l / scale, b.c / scale, b.v]));
};

beforeAll(async () => {
  host = await import("@/lib/mt5host");
  db = await import("@/lib/db");
  const { createAccount } = await import("@/lib/accounts");
  for (const name of ["ann", "bob"]) expect(await createAccount(name, "a long password 1")).toBe("");
});
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: NOW }); mt5.forgetMt5Candles(); asked = []; });

describe("the broker's clock", () => {
  it("is 2 hours ahead of GMT, 3 in New York's summer time, and turns with it", () => {
    for (const [utc, ahead] of [["2026-01-15T12:00Z", 2], ["2026-03-08T06:59Z", 2], ["2026-03-08T07:00Z", 3], ["2026-03-27T12:00Z", 3], ["2026-10-28T12:00Z", 3], ["2026-11-01T05:59Z", 3], ["2026-11-01T06:00Z", 2], ["2027-03-14T07:00Z", 3], ["2027-11-07T06:00Z", 2]] as const)
      expect([utc, mt5.clockAhead(Date.parse(utc)) / H]).toEqual([utc, ahead]);
  });

  it("there and back is the same time, on every hour the market is open", () => {
    for (let t = Date.parse("2025-01-01T00:00Z"); t < Date.parse("2028-01-01T00:00Z"); t += H) {
      if (new Date(t).getUTCDay() === 0 && new Date(t).getUTCHours() < 21) continue; // shut while the clock is turned
      expect(mt5.utcOf(mt5.brokerTime(t))).toBe(t);
    }
  });

  it("an MT5 whose clock is another one is not believed", async () => {
    const list = want();
    mt5.feedsCandles("ann", SERVER, true, NOW);
    round(NOW, { ahead: 7 * 3600 });
    expect(String(await want())).toMatch(/clock is 7 hours ahead of GMT/);
    expect(String(await list)).toMatch(/No MetaTrader 5|7 hours ahead/);
  });
});

describe("the candles", () => {
  it("come newest first, then the older ones, until all are there; each as the broker has it", async () => {
    mt5.feedsCandles("ann", SERVER, true);
    const list = want();
    for (let i = 0; i < 4; i++) round();
    const got = await list as Candle[];
    expect(got.length).toBe(5000);
    right(got);
    expect(got.filter((c) => !c.closed)).toEqual([got[4999]]);
    expect(asked[0]).toBe("XAUUSD:5:0:0:1000");
    expect(Number(asked[1].split(":")[4])).toBe(3000);
    // Further back, for a chart that is scrolled; and never more than the broker has.
    const older = mt5.mt5Source(true).candles("XAUUSD", "5m", 1000, got[0].openTime);
    for (let i = 0; i < 6; i++) round();
    const before = await older;
    expect(before.length).toBe(1000);
    expect(before[999].openTime).toBeLessThan(got[0].openTime);
    const all = want("XAUUSD", "5m", 20_000);
    for (let i = 0; i < 16; i++) round();
    right(await all as Candle[]);
    expect((await want("XAUUSD", "5m", 20_000) as Candle[]).length).toBe(market5.length);
    expect(mt5.candleLine(NOW)).toMatch(/^C\|XAUUSD:5:\d+:0:0\n$/); // no older ones are asked for any more
  });

  it("a candle is final two seconds after its time, and what came late is put right", async () => {
    const start = NOW - 40 * 300_000;
    vi.setSystemTime(start);
    mt5.feedsCandles("ann", SERVER, true);
    const first = want("XAUUSD", "5m", 100);
    round(start);
    await first;
    const end = Math.floor(start / 300_000) * 300_000 + 300_000;
    const closed = async () => (await want("XAUUSD", "5m", 100) as Candle[]).at(-1)!.closed;
    expect(await closed()).toBe(false);
    round(end - 1000);
    expect(await closed()).toBe(false);
    const text = ea(mt5.candleLine(end - 1000), end - 1000).replace(/^F\|\d+/, `F|${mt5.brokerTime(end) + 2}`); // no price in the next one yet
    mt5.takeCandles(text, end + 2000);
    expect(await closed()).toBe(true);
    // Half an hour nothing came: the missing ones follow, none left out.
    round(end + 25 * MIN);
    const list = await want("XAUUSD", "5m", 100) as Candle[];
    right(list, end + 25 * MIN);
  });

  it("after a long break the candles are read again from the newest back, never with a hole", async () => {
    const early = NOW - 5000 * 300_000;
    vi.setSystemTime(early);
    mt5.feedsCandles("ann", SERVER, true);
    const first = want("XAUUSD", "5m", 1500);
    for (let i = 0; i < 3; i++) round(early);
    right(await first as Candle[], early);
    vi.setSystemTime(NOW);
    mt5.feedsCandles("ann", SERVER, true);
    await want("XAUUSD", "5m", 1500); // somebody looks
    // The EA tells no more than it can at a time: here only the newest 1,000 of what it is asked for.
    const line = mt5.candleLine(NOW).replace(/:5:\d+:/, ":5:0:").replace(/:(\d+)\n$/, ":1000\n");
    mt5.takeCandles(ea(line, NOW), NOW);
    const list = want("XAUUSD", "5m", 2000);
    for (let i = 0; i < 4; i++) round();
    right(await list as Candle[]);
  });

  it("an answer to an older question, a broken line and a market nobody asked for change nothing", async () => {
    mt5.feedsCandles("ann", SERVER, true);
    const list = want("XAUUSD", "5m", 900);
    const line = mt5.candleLine(NOW);
    round();
    await list;
    const twice = mt5.candleLine(NOW), answer = ea(twice, NOW);
    mt5.takeCandles(answer, NOW);
    mt5.takeCandles(answer, NOW); // the VPS brings the same file twice
    mt5.takeCandles(ea(line, NOW), NOW);
    mt5.takeCandles(`F|${mt5.brokerTime(NOW)}|${mt5.clockAhead(NOW) / 1000}|9\nB|XAUUSD|5|2|n|0|1|x,y\nB|XAUUSD|5|2|n|0|1|1,2,3\nB|EURUSD|5|5|n|0|${market5[0].t}|0,1,1,1,1,1\nB|XAUUSD|7|2|n|0|1|0,1,1,1,1,1\nB|`, NOW);
    right(await want("XAUUSD", "5m", 3000) as Candle[]);
  });

  it("a market the broker has not, and an account that is elsewhere", async () => {
    expect(String(await want())).toMatch(/No MetaTrader 5 at IC Markets is connected/);
    expect(mt5.mt5Feed()).toBeNull();
    expect(mt5.feedsCandles("ann", "FTMO-Demo", true)).toBe(false);
    expect(mt5.feedsCandles("ann", SERVER, false)).toBe(false);
    expect(mt5.candleLine()).toBe("");
    mt5.feedsCandles("ann", SERVER, true);
    const list = want("EURUSD");
    round();
    expect(String(await list)).toMatch(/IC Markets has no EURUSD/);
    expect(String(await want("BTCUSD"))).toMatch(/does not offer BTCUSD/);
  });

  it("one MT5 sends them; another at the broker takes over when it is silent; other prices are not joined", async () => {
    const T = Date.now();
    expect(mt5.feedsCandles("ann", SERVER, true, T)).toBe(true);
    expect(mt5.feedsCandles("bob", SERVER, true, T + 1000)).toBe(false);
    const list = want("XAUUSD", "5m", 900);
    round(T);
    await list;
    expect(mt5.feedsCandles("bob", SERVER, true, T + 60_000)).toBe(true);
    expect(mt5.candleLine(T)).toContain("XAUUSD:5:"); // the same server: what is there stays
    expect(mt5.candleLine(T)).not.toContain(":5:0:0:");
    expect(mt5.feedsCandles("ann", "ICMarketsSC-Live07", true, T + 200_000)).toBe(true);
    expect(mt5.candleLine(T)).toBe("");
  });

  it("what nobody looks at any more is not asked for", async () => {
    mt5.feedsCandles("ann", SERVER, true);
    const list = want("XAUUSD", "5m", 900);
    round();
    await list;
    expect(mt5.candleLine(Date.now() + 29 * MIN)).toContain("XAUUSD:5:");
    expect(mt5.candleLine(Date.now() + 31 * MIN)).toBe("");
  });

  it("a silent VPS: the chart shows what there is, and nothing else may take it for the market now", async () => {
    mt5.feedsCandles("ann", SERVER, true);
    const list = want("XAUUSD", "5m", 900);
    round();
    await list;
    mt5.feedsCandles("ann", SERVER, true, Date.now() - 60_000);
    expect(mt5.mt5Feed()?.silent).toBe(true);
    expect((await want("XAUUSD", "5m", 900) as Candle[]).length).toBe(900);
    await expect(mt5.mt5Source().candles("XAUUSD", "5m", 900)).rejects.toThrow(/has sent nothing since/);
    // Back again: first what came meanwhile, not what it told before.
    const back = NOW + 10 * MIN;
    vi.setSystemTime(back);
    mt5.feedsCandles("ann", SERVER, true);
    const list2 = mt5.mt5Source().candles("XAUUSD", "5m", 900);
    round(back);
    right(await list2, back);
  });
});

describe("on the VPS's round", () => {
  const LOGIN = { login: "5012345", server: SERVER, password: "x-long-password" };
  const status = (now: number, stop = "") => `S|r|1.07|${Math.round(now / 1000)}|${LOGIN.login}|${SERVER}|Raw|demo|USD|10000.00|10012.50|9000.00|${stop}|1|3|0|1|GOLD\n`;
  const say = async (now: number, text: string, user = "ann", state = "running") =>
    (await host.hear({ now, version: "1.4", machine: {}, accounts: { [user]: { state, status: text } } } as never, now)).accounts.find((a) => a.id === user)!;
  const line = (lines: string) => lines.split("\n").find((l) => l.startsWith("C|")) ?? "";

  it("the question goes with the alerts, the answer comes behind the status; only for the broker's MT5", async () => {
    const T = Date.now();
    expect(await host.setLogin("ann", LOGIN)).toBe("");
    expect(await host.setLogin("bob", { ...LOGIN, login: "5012346", server: "FTMO-Demo" })).toBe("");
    let a = await say(T, status(T));
    expect(line(a.lines)).toBe("");
    const list = want("XAUUSD", "5m", 3500);
    a = await say(T, status(T));
    expect(line(a.lines)).toBe("C|XAUUSD:5:0:0:1000");
    expect(a.full).toBe(true); // all the EA wrote, the candles with it
    expect(a.lines.endsWith("\n")).toBe(true);
    for (let i = 0; i < 4; i++) a = await say(T, status(T) + ea(line(a.lines), T));
    const got = await list as Candle[];
    expect(got.length).toBe(3500);
    right(got, T);
    const b = await say(T, status(T).replace("5012345", "5012346"), "bob");
    expect(line(b.lines)).toBe("");
    // Its EA hangs: the VPS goes on bringing the same file.
    const file = status(T) + ea(line(a.lines), T);
    vi.setSystemTime(T + 46_000);
    await say(T + 46_000, file);
    expect(mt5.mt5Feed()?.silent).toBe(true);
    await expect(mt5.mt5Source().candles("XAUUSD", "5m", 100)).rejects.toThrow(/has sent nothing since/);
    vi.setSystemTime(T);
    await say(T, status(T));
    // Not connected to the broker: nothing is taken for the market now.
    expect(mt5.mt5Feed(T)?.silent).toBe(false);
    await say(T + 50_000, status(T + 50_000, "offline"));
    expect(mt5.mt5Feed(T + 50_000)?.silent).toBe(true);
  });
});

describe("the chart and the setups on it", () => {
  it("the models read these candles; the bot's own settings, state and log stay as they are", async () => {
    const { loadSettings } = await import("@/lib/settings");
    const { asUser } = await import("@/lib/db");
    const { lookAt } = await import("@/lib/brokerlook");
    const { readReplay } = await import("@/lib/replay");
    const T = Date.now();
    mt5.feedsCandles("ann", SERVER, true, T);
    await asUser("ann", async () => {
      const settings = { ...(await loadSettings()), strategy: "sbt" as const };
      // (time, open: where the history of this chart begins, kept by lib/history.ts under its own name.)
      const before = JSON.stringify([await db.listJson(""), await db.activity(50)]);
      const looks = lookAt(settings, "XAUUSD", ["5m", "15m"]);
      const rounds = setInterval(() => round(T), 20);
      const five = want("XAUUSD", "5m", 7000);
      await five;
      const seen = (await lookAt(settings, "XAUUSD", ["5m"])).frames[0];
      expect(seen.error).toBe("");
      const list = await want("XAUUSD", "5m", 1) as Candle[];
      expect(seen.price).toBe(list[0].close);
      // The same setup as the strategy makes of the same candles.
      const { history } = await import("@/lib/history");
      const candles = await history(mt5.mt5Source(true), "XAUUSD", "5m", T);
      const closed = candles.filter((c) => c.closed);
      const point = readReplay({ ...settings, symbol: "XAUUSD", interval: "5m", source: "mt5" }, closed, closed.at(-1)!.openTime + intervalMs("5m")).points[0];
      expect(seen.sbt?.modelName).toBe(point.sbt?.modelName);
      expect(seen.sbt?.direction).toBe(point.sbt?.direction);
      expect(seen.signal).toBeTruthy();
      expect(JSON.stringify([(await db.listJson<object>("")).filter((v) => Object.keys(v).join() !== "time,open"), await db.activity(50)])).toBe(before);
      clearInterval(rounds);
      void looks.catch(() => {});
    });
  }, 40_000);

  it("the bot cannot be set to them, and the routes want a signed-in account", async () => {
    expect(market.availableSources()).not.toContain("mt5");
    expect((await import("@/lib/settings")).normalize({ source: "mt5" }).source).toBe("demo");
    {
      for (const [route, q] of [["broker", "symbol=XAUUSD&intervals=5m"], ["candles", "symbol=XAUUSD&interval=5m&source=mt5"], ["replay", "symbol=XAUUSD&interval=5m&at=1&source=mt5"]]) {
        const { GET } = await import(/* @vite-ignore */ `@/app/api/${route}/route`) as { GET: (r: Request) => Promise<Response> };
        expect([route, (await GET(new Request(`http://x/trading/api/${route}?${q}`))).status]).toEqual([route, 401]);
      }
    }
  });
});
