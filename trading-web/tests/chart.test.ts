// SPDX-License-Identifier: GPL-3.0-or-later
// Each browser's chart is its own: the market and the timeframe one laptop or
// browser profile picks are kept in its cookie, never in the shared settings,
// so the other devices with the site open keep theirs. The strategy's own
// timeframe is the site's and changes only from Settings.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chartOfCookies, parseChart, resolveChart } from "@/lib/chart";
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
    expect(parseChart("<script>:1h")).toEqual({ interval: "1h" });
    expect(chartOfCookies("a=1; st_chart=US30%3A1h; b=2")).toEqual({ symbol: "US30", interval: "1h" });
    expect(chartOfCookies(undefined)).toEqual({});
  });

  it("charts a market of the watchlist, else the site's default", () => {
    const fallback = { symbol: "XAUUSD", interval: "15m" };
    expect(resolveChart(["XAUUSD", "US30"], fallback, { symbol: "US30", interval: "4h" })).toEqual({ symbol: "US30", interval: "4h" });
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
    const profile = await (await GET(request("st_chart=USOIL:1h"))).json();
    const fresh = await (await GET(request())).json();
    expect(laptop.chart).toEqual({ symbol: "NAS100", interval: "5m" });
    expect(laptop.quote.symbol).toBe("NAS100");
    expect(laptop.quote.name).toBe("NAS100");
    expect(profile.chart).toEqual({ symbol: "USOIL", interval: "1h" });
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
      method: "POST", headers: { cookie: "st_chart=US30:4h" }, body: JSON.stringify({ group: "engine", name: "teamReview", value: false }),
    }));
    const body = await r.json();
    expect(body.error).toBe("");
    expect(body.state.chart).toEqual({ symbol: "US30", interval: "4h" });
  });

  it("the strategy's timeframe is changed from Settings only, for everyone", async () => {
    const { POST } = await import("@/app/api/settings/route");
    const { GET } = await import("@/app/api/state/route");
    const r = await POST(new Request("http://x/trading/api/settings", {
      method: "POST", headers: { cookie: "st_chart=NAS100:5m" }, body: JSON.stringify({ group: "market", name: "interval", value: "1h" }),
    }));
    expect((await r.json()).state.chart).toEqual({ symbol: "NAS100", interval: "5m" }); // its own chart stays
    const other = await (await GET(request("st_chart=USOIL:15m"))).json();
    expect(other.settings.interval).toBe("1h");
    expect(other.chart).toEqual({ symbol: "USOIL", interval: "15m" }); // and so does the other's
  });
});
