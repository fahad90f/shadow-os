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

  it("have made-up demo prices near the real levels", async () => {
    for (const m of ["NAS100", "US30", "USOIL"]) expect(DEMO_MARKETS).toContain(m);
    const nas = await demoSource().candles("NAS100", "15m", 50);
    expect(nas.length).toBe(50);
    expect(nas[nas.length - 1].close).toBeGreaterThan(18000);
    expect(nas[nas.length - 1].close).toBeLessThan(25000);
  });
});
