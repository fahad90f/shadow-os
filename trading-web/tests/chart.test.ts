// SPDX-License-Identifier: GPL-3.0-or-later
// Each browser's chart is its own: the market and the timeframe one laptop or
// browser profile picks are kept in its cookie, never in the shared settings,
// so the other devices with the site open keep theirs. The strategy's
// timeframe (Settings → Strategy timeframe) is each browser's own too.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chartOfCookies, chartOfRequest, parseChart, parseStrategy, resolveChart, strategyOfCookies } from "@/lib/chart";
import { TIMEFRAMES } from "@/lib/market/types";
import type { Candle, MarketSource } from "@/lib/market/types";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-chart-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
delete process.env.OANDA_TOKEN;
process.env.MARKET_SOURCE = "demo";

const PRICE: Record<string, number> = { XAUUSD: 4050, EURUSD: 1.0982, NAS100: 21480, US30: 44210, USOIL: 68.42 };
const base = Date.now() - 300 * 60_000;
const feed = (symbol: string): Candle[] => Array.from({ length: 300 }, (_, i) => {
  const p = PRICE[symbol] * (1 + Math.sin(i / 7) * 0.002);
  return { openTime: base + i * 60_000, open: p, high: p * 1.001, low: p * 0.999, close: p, volume: 10, closed: i < 299 };
});
const source: MarketSource = {
  name: "demo", label: "Scripted", markets: () => Object.keys(PRICE),
  candles: async (symbol, _i, count) => feed(symbol).slice(-count),
  ticker: async (symbol) => ({ symbol, price: PRICE[symbol], high: PRICE[symbol], low: PRICE[symbol], changePct: 0.1 }),
};

const request = (cookie?: string) => new Request("http://x/trading/api/state", cookie ? { headers: { cookie } } : {});

beforeAll(async () => {
  (await import("@/lib/market")).setTestSource(source);
  const { changeSetting } = await import("@/lib/settings");
  for (const m of ["NAS100", "US30", "USOIL"]) expect(await changeSetting("market", "add", m)).toBe("");
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("the chart choice", () => {
  it("reads only a market and a timeframe from the cookie", () => {
    expect(parseChart("NAS100:5m")).toEqual({ symbol: "NAS100", interval: "5m" });
    expect(parseChart("nas100:7m")).toEqual({});
    expect(parseChart("<script>:15m")).toEqual({ interval: "15m" });
    expect(chartOfCookies("a=1; st_chart=US30%3A15m; b=2")).toEqual({ symbol: "US30", interval: "15m" });
    // A timeframe the site does not offer falls back to the strategy's; an offered one is kept.
    expect(parseChart("NAS100:2d")).toEqual({ symbol: "NAS100" });
    expect(parseChart("NAS100:1h")).toEqual({ symbol: "NAS100", interval: "1h" });
    expect(chartOfCookies(undefined)).toEqual({});
  });

  it("reads this browser's strategy timeframe and device name from its own cookie", () => {
    expect(parseStrategy("k3j2h1g0f9.5m")).toEqual({ device: "k3j2h1g0f9", strategy: "5m" });
    expect(parseStrategy("k3j2h1g0f9.")).toEqual({ device: "k3j2h1g0f9" }); // follows the site's default
    expect(parseStrategy("x.7m")).toEqual({});
    expect(parseStrategy("<b>abcdefgh</b>.15m")).toEqual({ strategy: "15m" });
    expect(parseStrategy("abcdefgh12.2d")).toEqual({ device: "abcdefgh12" }); // not offered: the site's default
    expect(strategyOfCookies("st_chart=US30%3A15m; st_strategy=abcdefgh12.5m")).toEqual({ device: "abcdefgh12", strategy: "5m" });
    expect(chartOfRequest(request("st_chart=US30%3A15m; st_strategy=abcdefgh12.5m")))
      .toEqual({ symbol: "US30", interval: "15m", device: "abcdefgh12", strategy: "5m" });
  });

  it("charts a market of the watchlist, else the site's default", () => {
    const fallback = { symbol: "XAUUSD", interval: "15m" };
    expect(resolveChart(["XAUUSD", "US30"], fallback, { symbol: "US30", interval: "5m" })).toEqual({ symbol: "US30", interval: "5m" });
    expect(resolveChart(["XAUUSD", "US30"], fallback, { symbol: "US30", interval: "2d" })).toEqual({ symbol: "US30", interval: "15m" });
    expect(resolveChart(["XAUUSD", "US30"], fallback, { symbol: "USOIL" })).toEqual(fallback);
    expect(resolveChart(["EURUSD"], fallback, {})).toEqual({ symbol: "EURUSD", interval: "15m" });
  });
});

describe("two browsers on the site", () => {
  it("each keeps its own market and timeframe; the shared settings do not change", async () => {
    const { GET } = await import("@/app/api/state/route");
    const { loadSettings } = await import("@/lib/settings");
    const before = await loadSettings();
    const laptop = await (await GET(request("st_chart=NAS100:5m"))).json();
    const profile = await (await GET(request("st_chart=USOIL:5m"))).json();
    const fresh = await (await GET(request())).json();
    expect(laptop.chart).toEqual({ symbol: "NAS100", interval: "5m" });
    expect(laptop.quote.symbol).toBe("NAS100");
    expect(laptop.quote.name).toBe("NAS100");
    expect(profile.chart).toEqual({ symbol: "USOIL", interval: "5m" });
    expect(profile.quote.symbol).toBe("USOIL");
    // A browser with no choice yet: the site's default market and the strategy's timeframe.
    expect(fresh.chart).toEqual({ symbol: before.symbol, interval: before.interval });
    // Nothing was written for the others: the shared settings are as they were.
    const after = await loadSettings();
    expect(after.symbol).toBe(before.symbol);
    expect(after.interval).toBe(before.interval);
    expect(laptop.settings.interval).toBe(before.interval);
  });

  it("a setting changed on one browser answers with that browser's own chart", async () => {
    const { POST } = await import("@/app/api/settings/route");
    const r = await POST(new Request("http://x/trading/api/settings", {
      method: "POST", headers: { cookie: "st_chart=US30:5m" }, body: JSON.stringify({ group: "engine", name: "teamReview", value: false }),
    }));
    const body = await r.json();
    expect(body.error).toBe("");
    expect(body.state.chart).toEqual({ symbol: "US30", interval: "5m" });
  });

  it("each browser sets its own strategy timeframe; the other devices keep theirs", async () => {
    const { GET } = await import("@/app/api/state/route");
    const { POST } = await import("@/app/api/settings/route");
    const { loadSettings } = await import("@/lib/settings");
    const { strategyIntervals } = await import("@/lib/bot");
    const site = (await loadSettings()).interval;
    expect(site).toBe("15m"); // the site's default; the laptop and the phone chose 5m
    const laptop = await (await GET(request("st_chart=NAS100:15m; st_strategy=laptop0001.5m"))).json();
    const phone = await (await GET(request("st_strategy=phone00001.5m"))).json();
    const fresh = await (await GET(request("st_strategy=fresh00001."))).json();
    expect(laptop.settings.interval).toBe("5m"); // the bot's timeframe for the laptop
    expect(laptop.chart).toEqual({ symbol: "NAS100", interval: "15m" }); // its chart stays its own
    expect(phone.settings.interval).toBe("5m");
    expect(phone.chart.interval).toBe("5m"); // no chart choice: the chart shows its strategy's timeframe
    expect(fresh.settings.interval).toBe(site); // no choice yet: the site's default
    expect((await loadSettings()).interval).toBe(site); // nothing shared was written
    // A setting changed on the laptop answers with the laptop's own timeframe.
    const r = await POST(new Request("http://x/trading/api/settings", {
      method: "POST", headers: { cookie: "st_strategy=laptop0001.5m" }, body: JSON.stringify({ group: "engine", name: "teamReview", value: true }),
    }));
    expect((await r.json()).state.settings.interval).toBe("5m");
    // A scheduler runs every browser's timeframe.
    const all = new Set(["5m", site]);
    expect(await strategyIntervals(await loadSettings())).toEqual(TIMEFRAMES.filter((i) => all.has(i)));
    // An account without its own bot timeframes: 5m or 15m only.
    const { changeSetting } = await import("@/lib/settings");
    for (const other of ["1m", "3m", "30m", "1h", "4h", "1d"])
      expect(await changeSetting("market", "interval", other)).toBe("This account offers the 5m and 15m timeframes only.");
    expect((await loadSettings()).interval).toBe(site);
  });

  it("an account with its own bot timeframes trades exactly those, whatever browser is open", async () => {
    const { GET } = await import("@/app/api/state/route");
    const { changeSetting, loadSettings } = await import("@/lib/settings");
    const { strategyIntervals } = await import("@/lib/bot");
    // 3m only: the scheduler runs 3m; a browser that chose 5m is on 3m here.
    expect(await changeSetting("market", "timeframes", ["3m"])).toBe("");
    let s = await loadSettings();
    expect(s.timeframes).toEqual(["3m"]);
    expect(s.interval).toBe("3m");
    expect(await strategyIntervals(s)).toEqual(["3m"]);
    const laptop = await (await GET(request("st_chart=NAS100:5m; st_strategy=laptop0001.5m"))).json();
    expect(laptop.settings.interval).toBe("3m");
    expect(laptop.chart).toEqual({ symbol: "NAS100", interval: "3m" }); // 5m is not offered by this account
    expect(await changeSetting("market", "interval", "5m")).toBe("This account offers the 3m timeframe only.");
    // 5m and 15m, both: the scheduler runs each; the browser picks which setups it shows.
    expect(await changeSetting("market", "timeframes", ["15m", "5m"])).toBe("");
    s = await loadSettings();
    expect(s.timeframes).toEqual(["5m", "15m"]);
    expect(s.interval).toBe("5m");
    expect(await strategyIntervals(s)).toEqual(["5m", "15m"]);
    expect((await (await GET(request("st_strategy=laptop0001.15m"))).json()).settings.interval).toBe("15m");
    expect(await changeSetting("market", "timeframes", ["5m", "1h"])).toBe(""); // 1h is now an offered timeframe
    expect(await changeSetting("market", "timeframes", ["5m", "2d"])).toBe("Only the 1m, 3m, 5m, 15m, 30m, 1h, 2h, 4h, 1d timeframes are offered.");
    await changeSetting("market", "timeframes", ["15m", "5m"]); // put it back for the rest of the test
    // None: back to each browser's own timeframe.
    expect(await changeSetting("market", "timeframes", [])).toBe("");
    expect((await loadSettings()).timeframes).toEqual([]);
    expect(await changeSetting("market", "interval", "15m")).toBe("");
  });
});
