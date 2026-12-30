// SPDX-License-Identifier: GPL-3.0-or-later
// The markets: the US indices and US oil beside gold, silver and the dollar
// pairs: OANDA's instruments, their pips and their TradingView charts.
import { afterEach, describe, expect, it, vi } from "vitest";
import { tradingViewSymbol } from "@/components/TradingViewWidget";
import { DEMO_MARKETS, demoSource } from "@/lib/market/demo";
import { instrument, OANDA_MARKETS, oandaSource } from "@/lib/market/oanda";
import { displayName, pipSize } from "@/lib/market/types";

afterEach(() => vi.unstubAllGlobals());

describe("the US indices and US oil", () => {
  it("are OANDA's CFDs", () => {
    for (const m of ["NAS100", "US30", "USOIL"]) expect(OANDA_MARKETS).toContain(m);
    expect(instrument("NAS100")).toBe("NAS100_USD");
    expect(instrument("US30")).toBe("US30_USD");
    expect(instrument("USOIL")).toBe("WTICO_USD");
    expect(instrument("XAUUSD")).toBe("XAU_USD");
    expect(instrument("USDJPY")).toBe("USD_JPY");
    expect(() => instrument("SPX500")).toThrow(/does not offer/);
  });

  it("asks OANDA for the right instrument", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string | URL) => {
      asked.push(String(url));
      return new Response(JSON.stringify({ candles: [{ time: "1700000000", complete: true, volume: 5, mid: { o: "21400.5", h: "21480.2", l: "21390.0", c: "21470.8" } }] }), { status: 200 });
    });
    const candles = await oandaSource("token", "practice").candles("NAS100", "15m", 10);
    expect(asked[0]).toContain("/v3/instruments/NAS100_USD/candles");
    expect(candles[0].close).toBe(21470.8);
    await oandaSource("token", "practice").candles("USOIL", "1h", 10);
    expect(asked[1]).toContain("/v3/instruments/WTICO_USD/candles");
  });

  it("have a pip of one index point (NAS100, US30) and one cent (USOIL)", () => {
    expect(pipSize("NAS100")).toBe(1);
    expect(pipSize("US30")).toBe(1);
    expect(pipSize("USOIL")).toBe(0.01);
    expect(pipSize("XAUUSD")).toBe(0.1);
    expect(pipSize("EURUSD")).toBe(0.0001);
  });

  it("keep their names and chart on TradingView with OANDA's prices", () => {
    expect(displayName("NAS100")).toBe("NAS100");
    expect(displayName("USOIL")).toBe("USOIL");
    expect(tradingViewSymbol("NAS100")).toBe("OANDA:NAS100USD");
    expect(tradingViewSymbol("US30")).toBe("OANDA:US30USD");
    expect(tradingViewSymbol("USOIL")).toBe("OANDA:WTICOUSD");
    expect(tradingViewSymbol("XAUUSD")).toBe("FOREXCOM:XAUUSD");
  });

  it("are Capital.com's own charts there with Capital.com's prices", () => {
    expect(["XAUUSD", "XAGUSD", "NAS100", "US30"].map((s) => tradingViewSymbol(s, "capital"))).toEqual(["CAPITALCOM:GOLD", "CAPITALCOM:SILVER", "CAPITALCOM:US100", "CAPITALCOM:US30"]);
    expect(["EURUSD", "USOIL"].map((s) => tradingViewSymbol(s, "capital"))).toEqual(["FOREXCOM:EURUSD", "OANDA:WTICOUSD"]);
  });

  it("have made-up demo prices near the real levels", async () => {
    for (const m of ["NAS100", "US30", "USOIL"]) expect(DEMO_MARKETS).toContain(m);
    const nas = await demoSource().candles("NAS100", "15m", 50);
    expect(nas.length).toBe(50);
    expect(nas[nas.length - 1].close).toBeGreaterThan(18000);
    expect(nas[nas.length - 1].close).toBeLessThan(25000);
  });
});

describe("the 30-minute timeframe", () => {
  it("is offered between 15m and 1h, with 4h above it", async () => {
    const { INTERVALS, intervalMs, higherInterval } = await import("@/lib/market/types");
    const ai = await import("@/lib/ai/snapshot");
    expect([...INTERVALS]).toEqual(["1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "1d"]);
    expect(intervalMs("30m")).toBe(1_800_000);
    expect(higherInterval("30m")).toBe("4h");
    expect(ai.higherInterval("30m")).toBe("4h");
  });

  it("is kept as the strategy's timeframe", async () => {
    const { normalize } = await import("@/lib/settings");
    expect(normalize({ interval: "30m" }).interval).toBe("30m");
    expect(normalize({ interval: "45m" }).interval).toBe("15m");
  });

  it("asks OANDA for M30 and Kraken for 30-minute candles", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string | URL) => {
      asked.push(String(url));
      if (String(url).includes("kraken")) {
        return new Response(JSON.stringify({ error: [], result: { XXBTZUSD: [[1700000000, "1", "2", "0.5", "1.5", "1.2", "10", 3]], last: 1 } }), { status: 200 });
      }
      return new Response(JSON.stringify({ candles: [{ time: "1700000000", complete: true, volume: 5, mid: { o: "1", h: "2", l: "0.5", c: "1.5" } }] }), { status: 200 });
    });
    const { krakenSource } = await import("@/lib/market/kraken");
    await oandaSource("token", "practice").candles("XAUUSD", "30m", 10);
    await krakenSource().candles("PAXGUSD", "30m", 10);
    expect(asked[0]).toContain("granularity=M30");
    expect(asked[1]).toContain("interval=30");
  });

  it("gives demo candles 30 minutes apart, and a 30-minute TradingView chart", async () => {
    const candles = await demoSource().candles("XAUUSD", "30m", 20);
    expect(candles.length).toBeGreaterThan(1);
    for (let i = 1; i < candles.length; i++) expect(candles[i].openTime - candles[i - 1].openTime).toBe(1_800_000);
    const widget = await import("@/components/TradingViewWidget");
    expect(widget.TV_INTERVAL["30m"]).toBe("30");
  });
});

describe("the 3-minute timeframe", () => {
  const MIN = 60_000;
  const one = (openTime: number, o: number, h: number, l: number, c: number, closed = true) =>
    ({ openTime, open: o, high: h, low: l, close: c, volume: 1, closed });

  it("is offered after 1m, with 15m above it, and a 3-minute TradingView chart", async () => {
    const { intervalMs, higherInterval } = await import("@/lib/market/types");
    const ai = await import("@/lib/ai/snapshot");
    const widget = await import("@/components/TradingViewWidget");
    expect(intervalMs("3m")).toBe(180_000);
    expect(higherInterval("3m")).toBe("15m");
    expect(ai.higherInterval("3m")).toBe("15m");
    expect(widget.TV_INTERVAL["3m"]).toBe("3");
    const { normalize } = await import("@/lib/settings");
    expect(normalize({ interval: "3m" }).interval).toBe("3m");
  });

  it("makes one candle of three 1-minute ones, from the hour on", async () => {
    const { combineCandles } = await import("@/lib/market/types");
    const t0 = Date.UTC(2026, 11, 7, 10, 0); // 10:00
    const parts = [
      one(t0, 10, 12, 9, 11), one(t0 + MIN, 11, 15, 10, 14), one(t0 + 2 * MIN, 14, 14, 8, 9), // 10:00-10:02
      one(t0 + 3 * MIN, 9, 10, 9, 10), one(t0 + 5 * MIN, 10, 11, 10, 11, false), // 10:03, (no 10:04), 10:05 forming
    ];
    const out = combineCandles(parts, 3 * MIN, t0 + 5 * MIN + 30_000);
    expect(out).toEqual([
      { openTime: t0, open: 10, high: 15, low: 8, close: 9, volume: 3, closed: true },
      { openTime: t0 + 3 * MIN, open: 9, high: 11, low: 9, close: 11, volume: 2, closed: false },
    ]);
    // Its time over and every part closed: closed.
    parts[4].closed = true;
    expect(combineCandles(parts, 3 * MIN, t0 + 6 * MIN)[1].closed).toBe(true);
    expect(combineCandles(parts, 3 * MIN, t0 + 6 * MIN - 1)[1].closed).toBe(false);
  });

  it("is read from OANDA's 1-minute candles, more than 5,000 of them in pages", async () => {
    const now = Date.UTC(2026, 11, 7, 12, 0, 30);
    vi.useFakeTimers({ now, toFake: ["Date"] });
    const asked: URL[] = [];
    vi.stubGlobal("fetch", async (url: string | URL) => {
      const u = new URL(String(url));
      asked.push(u);
      const count = Number(u.searchParams.get("count"));
      const to = u.searchParams.get("to");
      const last = to ? Number(to) * 1000 : Math.floor(now / MIN) * MIN; // 'to' included, as OANDA may
      const candles = [];
      for (let k = count - 1; k >= 0; k--) {
        const t = last - k * MIN;
        candles.push({ time: String(t / 1000), complete: t + MIN <= now, volume: 1, mid: { o: "2", h: "3", l: "1", c: "2.5" } });
      }
      return new Response(JSON.stringify({ candles }), { status: 200 });
    });
    try {
      const candles = await oandaSource("token", "practice").candles("XAUUSD", "3m", 2000);
      expect(asked.every((u) => u.searchParams.get("granularity") === "M1")).toBe(true);
      expect(asked.length).toBeGreaterThanOrEqual(2); // 6,002 one-minute candles: more than one page
      expect(candles).toHaveLength(2000);
      for (let i = 1; i < candles.length; i++) expect(candles[i].openTime - candles[i - 1].openTime).toBe(3 * MIN);
      expect(candles.every((c) => c.openTime % (3 * MIN) === 0)).toBe(true);
      expect(candles[candles.length - 1]).toMatchObject({ openTime: Date.UTC(2026, 11, 7, 12, 0), closed: false });
      expect(candles[candles.length - 2]).toMatchObject({ openTime: Date.UTC(2026, 11, 7, 11, 57), closed: true, volume: 3 });
      // Older ones, as the strategy's long history asks for them.
      const older = await oandaSource("token", "practice").candles("XAUUSD", "3m", 100, candles[0].openTime);
      expect(older).toHaveLength(100);
      expect(older[older.length - 1].openTime).toBe(candles[0].openTime - 3 * MIN);
    } finally {
      vi.useRealTimers();
    }
  });

  it("is read from Kraken's 1-minute candles (240 of them: Kraken keeps 720 minutes)", async () => {
    const now = Date.UTC(2026, 11, 7, 12, 1, 10);
    vi.useFakeTimers({ now, toFake: ["Date"] });
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string | URL) => {
      asked.push(String(url));
      const rows = [];
      const last = Math.floor(now / MIN) * MIN;
      for (let k = 719; k >= 0; k--) rows.push([(last - k * MIN) / 1000, "2", "3", "1", "2.5", "2", "1", 1]);
      return new Response(JSON.stringify({ error: [], result: { PAXGUSD: rows, last: 0 } }), { status: 200 });
    });
    try {
      const { krakenSource } = await import("@/lib/market/kraken");
      const candles = await krakenSource().candles("PAXGUSD", "3m", 720);
      expect(new URL(asked[0]).searchParams.get("interval")).toBe("1");
      expect(candles.length).toBe(240);
      expect(candles.every((c) => c.openTime % (3 * MIN) === 0)).toBe(true);
      expect(candles[candles.length - 1]).toMatchObject({ openTime: Date.UTC(2026, 11, 7, 12, 0), closed: false });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("gold in pounds (XAU/GBP)", () => {
  it("is OANDA's XAU_GBP, a gold market priced in pounds", async () => {
    const { currenciesOf } = await import("@/lib/news");
    const { dollarPair, lotUnits, quoteCurrency } = await import("@/lib/market/types");
    expect(OANDA_MARKETS).toContain("XAUGBP");
    expect(instrument("XAUGBP")).toBe("XAU_GBP");
    expect(displayName("XAUGBP")).toBe("XAU/GBP");
    expect(pipSize("XAUGBP")).toBe(0.1);
    expect(lotUnits("XAUGBP")).toBe(100);
    expect(tradingViewSymbol("XAUGBP")).toBe("OANDA:XAUGBP");
    expect(quoteCurrency("XAUGBP")).toBe("GBP");
    expect(currenciesOf("XAUGBP")).toEqual(["USD", "GBP"]);
    expect(currenciesOf("XAUUSD")).toEqual(["USD"]);
    // Its profit is in pounds: turned into the account's dollars with GBP/USD.
    expect(dollarPair("XAUGBP")).toEqual({ pair: "GBPUSD", invert: false });
    for (const m of ["XAUUSD", "EURUSD", "USDJPY", "USDCAD", "NAS100", "US30", "USOIL", "PAXGUSD"]) expect(dollarPair(m)).toBeNull();
    expect(quoteCurrency("NAS100")).toBe("USD");
  });

  it("asks OANDA for XAU_GBP, and has made-up demo prices", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string | URL) => {
      asked.push(String(url));
      return new Response(JSON.stringify({ candles: [{ time: "1700000000", complete: true, volume: 5, mid: { o: "3090.1", h: "3095.4", l: "3088.0", c: "3093.2" } }] }), { status: 200 });
    });
    const candles = await oandaSource("token", "practice").candles("XAUGBP", "15m", 10);
    expect(asked[0]).toContain("/v3/instruments/XAU_GBP/candles");
    expect(candles[0].close).toBe(3093.2);
    expect(DEMO_MARKETS).toContain("XAUGBP");
    const demo = await demoSource().candles("XAUGBP", "15m", 20);
    expect(demo.at(-1)!.close).toBeGreaterThan(2000);
    expect(demo.at(-1)!.close).toBeLessThan(4500);
  });

  it("is sized by the risk per trade in the account's dollars", async () => {
    const { defaults } = await import("@/lib/settings");
    const { weigh } = await import("@/lib/bot");
    const { makeAccountView } = await import("@/lib/core");
    const signal = { action: "buy", leaning: "buy", entry: 3000, stop: 2990, takeProfit: 3030, rewardRisk: 3, confidence: 100, voters: 1, agreeing: 1, lead: "", reasoning: "", note: "" };
    const account = makeAccountView({ equity: 10_000, available: 10_000, dayStartEquity: 10_000, peakEquity: 10_000 });
    const d = weigh(signal as never, account, defaults(), 1_800_000_000_000);
    expect(d.allowed).toBe(true);
    // Held in dollar terms: 10 points x 10 held = 100 dollars at the stop. At GBP/USD 1.25 that is 8 oz,
    // whose 10 points are 80 pounds: 100 dollars.
    expect(d.quantity).toBeCloseTo(10, 9);
    expect(d.riskAmount).toBeCloseTo(100, 9);
    expect((d.quantity / 1.25) * 10 * 1.25).toBeCloseTo(100, 9);
  });
});
