"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// An amount of money over time: the paper account's value, an MT5 account's balance.
import { useEffect, useRef } from "react";
import { AreaSeries, ColorType, createChart, type UTCTimestamp } from "lightweight-charts";

// 'local': the times in the reader's own time zone (the chart itself knows only UTC).
export function EquityChart({ points, height = 300, local = false }: { points: { t: number; v: number }[]; height?: number; local?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!box.current) return;
    const chart = createChart(box.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: "#97a3c4", fontFamily: "'IBM Plex Sans Variable', system-ui, sans-serif" },
      grid: { vertLines: { color: "rgba(255, 255, 255, 0.045)" }, horzLines: { color: "rgba(255, 255, 255, 0.045)" } },
      timeScale: { timeVisible: true, borderColor: "rgba(255, 255, 255, 0.08)" },
      rightPriceScale: { borderColor: "rgba(255, 255, 255, 0.08)" },
    });
    const s = chart.addSeries(AreaSeries, { lineColor: "#d4a84c", topColor: "rgba(212,168,76,0.16)", bottomColor: "rgba(212,168,76,0)", lineWidth: 2 });
    // One value a second: the last one of it.
    const at = new Map<number, number>();
    for (const p of points) at.set(Math.floor((local ? p.t - new Date(p.t).getTimezoneOffset() * 60_000 : p.t) / 1000), p.v);
    s.setData([...at].sort((a, b) => a[0] - b[0]).map(([time, value]) => ({ time: time as UTCTimestamp, value })));
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [points, local]);
  return <div ref={box} className="chart-box" style={{ height }} />;
}
