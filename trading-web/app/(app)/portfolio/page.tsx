"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Portfolio: the account's value over time, open positions, reset.
import { useEffect, useRef, useState } from "react";
import { AreaSeries, ColorType, createChart, type UTCTimestamp } from "lightweight-charts";
import { useApp } from "@/components/StateProvider";
import { PositionsTable } from "@/components/Tables";
import { TradeDetails } from "@/components/TradeDetails";
import { Card, Notices, Stat, TopBar } from "@/components/ui";
import { money, pct, signedMoney } from "@/lib/format";

function EquityChart({ points }: { points: { t: number; v: number }[] }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!box.current) return;
    const chart = createChart(box.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: "#b9c1d6" },
      grid: { vertLines: { color: "rgba(255, 255, 255, 0.045)" }, horzLines: { color: "rgba(255, 255, 255, 0.045)" } },
      timeScale: { timeVisible: true, borderColor: "rgba(255, 255, 255, 0.08)" },
      rightPriceScale: { borderColor: "rgba(255, 255, 255, 0.08)" },
    });
    const s = chart.addSeries(AreaSeries, { lineColor: "#8b7cff", topColor: "rgba(139,124,255,0.42)", bottomColor: "rgba(60,202,255,0.02)", lineWidth: 2 });
    const seen = new Set<number>();
    s.setData(points.filter((p) => (seen.has(Math.floor(p.t / 1000)) ? false : (seen.add(Math.floor(p.t / 1000)), true)))
      .map((p) => ({ time: Math.floor(p.t / 1000) as UTCTimestamp, value: p.v })));
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [points]);
  return <div ref={box} className="chart-box" style={{ height: 300 }} />;
}

export default function PortfolioPage() {
  const { state, act, toast } = useApp();
  const [picked, setPicked] = useState<number | null>(null);
  const [confirm, setConfirm] = useState(false);
  return (
    <>
      <TopBar title="Portfolio" />
      <div className="page">
        <Notices />
        {state && (
          <>
            <div className="grid grid-4">
              <Stat label="Account value" value={money(state.account.equity)} sub={`started at ${money(state.account.startingBalance)} ${state.account.currency}`} />
              <Stat label="Return" value={pct(((state.account.equity - state.account.startingBalance) / state.account.startingBalance) * 100, 2)}
                    tone={state.account.equity >= state.account.startingBalance ? "up" : "down"} />
              <Stat label="Available" value={money(state.account.available)} sub="not tied up in positions" />
              <Stat label="Largest drawdown" value={pct(state.account.maxDrawdownPct, 2)} sub={`now ${pct(state.account.drawdownPct, 2)} below the peak`} />
            </div>
            <Card title="Account value over time">
              {state.equityCurve.length < 2 ? <div className="empty">A point is added at every closed trade and every five minutes.</div>
                : <EquityChart points={state.equityCurve} />}
            </Card>
            <Card title={`Open positions (${state.positions.length})`} right={<span className="small muted">open P&L {signedMoney(state.account.unrealized)}</span>}>
              <PositionsTable positions={state.positions} onPick={setPicked} />
            </Card>
            <Card title="Reset the paper account">
              <div className="row wrap">
                <p className="small muted" style={{ flex: 1, minWidth: 240 }}>
                  The balance goes back to {money(state.settings.paper.starting_balance)} {state.account.currency}. Open positions and the whole trade
                  history are discarded. This cannot be undone.
                </p>
                {!confirm ? <button className="btn danger" onClick={() => setConfirm(true)}>Reset…</button> : (
                  <>
                    <button className="btn" onClick={() => setConfirm(false)}>Cancel</button>
                    <button className="btn danger" onClick={async () => {
                      const error = await act("reset");
                      setConfirm(false);
                      toast(error || "The paper account was reset.", error ? "error" : "success");
                    }}>Reset the account</button>
                  </>
                )}
              </div>
            </Card>
          </>
        )}
      </div>
      <TradeDetails id={picked} onClose={() => setPicked(null)} />
    </>
  );
}
