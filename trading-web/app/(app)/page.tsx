"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Live Trading: the chart, the watchlist, the SBT signal and the account.
import Link from "next/link";
import { useCallback, useState } from "react";
import { Chart } from "@/components/Chart";
import { runReview } from "@/components/review";
import { NewsPanel } from "@/components/NewsPanel";
import { SetupExplain } from "@/components/SetupExplain";
import { RiskChecks, SignalPanel } from "@/components/SignalPanel";
import { useApp } from "@/components/StateProvider";
import { PositionsTable, TradesTable } from "@/components/Tables";
import { TradeDetails } from "@/components/TradeDetails";
import { TradingViewWidget } from "@/components/TradingViewWidget";
import { Card, Notices, Stat, Switch, TopBar } from "@/components/ui";
import { hourMinute, money, pct, price, signedMoney, signedPct } from "@/lib/format";

export default function LivePage() {
  const { state, setSetting, setChart, refresh, toast } = useApp();
  const [view, setView] = useState<"strategy" | "tradingview">("strategy");
  const [picked, setPicked] = useState<number | null>(null);
  const pick = useCallback((p: { id: number }) => setPicked(p.id), []);
  const review = useCallback(async () => {
    toast("The AI team is reviewing the setup (progress on AI Analysis).", "info");
    const error = await runReview(() => {});
    await refresh();
    toast(error || "The AI team's review is in. Shown only: the rules decide.", error ? "error" : "success");
  }, [refresh, toast]);

  return (
    <>
      <TopBar title="Live Trading" />
      <div className="page">
        <Notices />
        {state && (
          <>
            <div className="grid grid-4">
              <Stat label="Equity" value={money(state.account.equity)} sub={`${state.account.currency} · balance ${money(state.account.balance)}`} />
              <Stat label="Open P&L" value={signedMoney(state.account.unrealized)} tone={state.account.unrealized >= 0 ? "up" : "down"}
                    sub={`${state.positions.length} open position${state.positions.length === 1 ? "" : "s"}`} />
              <Stat label="Today" value={signedMoney(state.account.realizedToday)} tone={state.account.realizedToday >= 0 ? "up" : "down"} sub="closed trades today" />
              <Stat label="Win rate" value={state.account.trades ? pct(state.account.winRatePct) : "—"}
                    sub={`${state.account.wins} won · ${state.account.losses} lost`} />
            </div>
            <div className="live-grid">
              <div className="col" style={{ gap: 16, minWidth: 0 }}>
                <Card
                  title={<>{state.quote.name} · {state.chart.interval} <span className="mono dim">{price(state.quote.price)}</span>
                    <span className={state.quote.changePct >= 0 ? "up small" : "down small"}>{signedPct(state.quote.changePct)}</span></>}
                  right={
                    <div className="tabs">
                      <button className={view === "strategy" ? "on" : ""} onClick={() => setView("strategy")}>Strategy chart</button>
                      <button className={view === "tradingview" ? "on" : ""} onClick={() => setView("tradingview")}>TradingView</button>
                    </div>
                  }>
                  {view === "strategy" ? (
                    <Chart symbol={state.chart.symbol} interval={state.chart.interval} setup={state.inTrade?.setup ?? state.sbt}
                           touchEntry={state.settings.sbt.touch_entry}
                           trades={state.trades} positions={state.positions} onPick={pick} />
                  ) : (
                    <TradingViewWidget symbol={state.chart.symbol} interval={state.chart.interval} />
                  )}
                  <p className="tiny muted" style={{ marginTop: 8 }}>
                    {view === "strategy"
                      ? "The candles the SBT models read, the setup in play and the paper trades made on live prices (no history). The shaded box is the area the setup is waiting for; its label says what has to happen there. Why this setup, below, explains every point and condition. Scroll left for older candles. Charting by TradingView."
                      : "TradingView's chart of the broker's prices. The SBT setup and trades are on the Strategy chart."}
                  </p>
                </Card>
                {(() => {
                  // The setup on the Strategy chart (an open trade's, else this strategy's), explained.
                  const setup = state.inTrade?.setup ?? state.sbt;
                  return setup ? <SetupExplain key={setup.id} state={state} setup={setup} interval={state.inTrade?.interval ?? state.settings.interval} /> : null;
                })()}
                <Card title={`Open positions (${state.positions.length})`}>
                  <PositionsTable positions={state.positions} onPick={setPicked} />
                </Card>
                <Card title="Recent trades" right={<Link className="btn small ghost" href="/history">View all</Link>}>
                  <TradesTable trades={state.trades} onPick={setPicked} limit={8} />
                </Card>
              </div>
              <div className="col" style={{ gap: 16 }}>
                <Card title="Auto trade" right={<Switch label="Auto trade" checked={state.settings.autoTrade}
                                                         onChange={(on) => setSetting("engine", "autoTrade", on)} />}>
                  <p className="small muted" style={{ lineHeight: 1.5 }}>
                    {state.settings.autoTrade
                      ? "On: every market in the watchlist is scanned, and an SBT entry made on live prices on any of them is placed on the paper account at once, by the rules alone, whatever chart is open. No AI looks at it first."
                      : "Off: every market in the watchlist is scanned and its entries are shown; place the chart's entry by hand with Place paper trade."}
                  </p>
                </Card>
                <Card title="Watchlist" right={<Link className="btn small ghost" href="/settings#markets">Edit</Link>}>
                  <div className="watch">
                    {state.watchlist.map((w) => (
                      <div key={w.symbol} className={`watch-item${w.symbol === state.chart.symbol ? " on" : ""}`}
                           role="button" tabIndex={0} onClick={() => void setChart({ symbol: w.symbol })}
                           onKeyDown={(e) => e.key === "Enter" && void setChart({ symbol: w.symbol })}>
                        <strong>{w.name}</strong>
                        <span className="mono">{price(w.price)}</span>
                        <span className="tiny muted">{w.error || `H ${price(w.high)} · L ${price(w.low)}`}</span>
                        <span className={`tiny ${w.changePct >= 0 ? "up" : "down"}`} style={{ textAlign: "right" }}>{signedPct(w.changePct)}</span>
                        <span className="tiny" style={{ gridColumn: "1 / -1" }}>
                          {w.newsUntil > 0 && <span className="badge warn" style={{ marginRight: 6 }} title="Economic news that concerns this market: no new trade until then.">news: no trade until {hourMinute(w.newsUntil)}</span>}
                          {(() => {
                            // An open trade on this market, from any strategy timeframe.
                            const p = state.positions.find((x) => x.symbol === w.symbol);
                            return p ? (
                              <span className={`badge ${p.side === "buy" ? "up" : "down"}`}>
                                {p.side === "buy" ? "BUY" : "SELL"}{p.model ? ` ${p.model}` : ""} · in the trade{p.interval ? ` (${p.interval})` : ""}
                              </span>
                            ) : null;
                          })() ?? (w.setup && ["armed", "triggered", "entered"].includes(w.setup.status) ? (
                            <span className={`badge ${w.setup.status === "entered" ? (w.setup.direction === "bullish" ? "up" : "down") : "accent"}`}>
                              {w.setup.direction === "bullish" ? "BUY" : "SELL"} {w.setup.label}{w.setup.shiftedFrom ? ` (from ${w.setup.shiftedFrom})` : ""} · {w.setup.status === "armed" ? (w.setup.label === "6A" ? "MSS: waiting for the 2nd candle" : "waiting for the retest") : w.setup.status === "triggered" ? "entry at the next open" : "entered"}
                            </span>
                          ) : (
                            <span className="muted">{w.scanned ? "Scanned: no setup in play" : "Not scanned yet"}</span>
                          ))}
                        </span>
                      </div>
                    ))}
                  </div>
                </Card>
                <SignalPanel state={state} onReview={review} />
                <RiskChecks state={state} />
                <NewsPanel state={state} />
              </div>
            </div>
          </>
        )}
      </div>
      <TradeDetails id={picked} onClose={() => setPicked(null)} />
    </>
  );
}
