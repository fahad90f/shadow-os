"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// FOREX.com's own chart of the market on TradingView (loaded from
// tradingview.com). The strategy's marks are on the strategy chart.
import { useEffect, useRef } from "react";

export const TV_INTERVAL: Record<string, string> = { "1m": "1", "3m": "3", "5m": "5", "15m": "15", "30m": "30", "1h": "60", "2h": "120", "4h": "240", "1d": "D" };

export function tradingViewSymbol(symbol: string): string {
  if (symbol === "PAXGUSD" || symbol === "XAUTUSD") return `KRAKEN:${symbol}`;
  // The indices and oil: OANDA's own charts, as their prices are OANDA's.
  if (symbol === "USOIL") return "OANDA:WTICOUSD";
  if (symbol === "NAS100" || symbol === "US30") return `OANDA:${symbol}USD`;
  if (symbol === "XAUGBP") return "OANDA:XAUGBP"; // gold in pounds: OANDA's chart, as its prices are OANDA's
  return `FOREXCOM:${symbol}`;
}

export function TradingViewWidget({ symbol, interval }: { symbol: string; interval: string }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.innerHTML = "";
    const inner = document.createElement("div");
    inner.className = "tradingview-widget-container__widget";
    inner.style.height = "100%";
    el.appendChild(inner);
    const script = document.createElement("script");
    script.src = "https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js";
    script.async = true;
    script.type = "text/javascript";
    script.innerHTML = JSON.stringify({
      autosize: true, symbol: tradingViewSymbol(symbol), interval: TV_INTERVAL[interval] ?? "15", timezone: "Etc/UTC",
      theme: "dark", style: "1", locale: "en", allow_symbol_change: true, backgroundColor: "#030d30",
      gridColor: "rgba(255, 255, 255, 0.05)", hide_side_toolbar: false, calendar: false, support_host: "https://www.tradingview.com",
    });
    el.appendChild(script);
    return () => {
      el.innerHTML = "";
    };
  }, [symbol, interval]);
  return <div className="chart-box tradingview-widget-container" ref={box} />;
}
