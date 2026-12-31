"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Live Trading: the chart, the watchlist, the ATM signal and the account.
import Link from "next/link";
import { useCallback, useState } from "react";
import { Chart } from "@/components/Chart";
import { runReview } from "@/components/review";
import { AccountStrip, Mt5Open, Mt5Recent, plusMinus, useMt5 } from "@/components/Mt5Account";
import { NewsPanel } from "@/components/NewsPanel";
import { SetupExplain } from "@/components/SetupExplain";
import { RiskChecks, SignalPanel } from "@/components/SignalPanel";
import { useApp } from "@/components/StateProvider";
import { PositionsTable, TradesTable } from "@/components/Tables";
import { TradeDetails } from "@/components/TradeDetails";
import { TradingViewWidget } from "@/components/TradingViewWidget";
import { Card, MarketBar, Notices, Sparkline, Stat, Switch } from "@/components/ui";
import { Watchlist } from "@/components/Watchlist";
import { money, pct, price, signedMoney, signedPct } from "@/lib/format";

// Green for a gain, red for a loss, plain for nothing.
const tone = (v: number) => (v > 0 ? "up" : v < 0 ? "down" : "");

export default function LivePage() {
  const { state, setSetting, setChart, refresh, toast } = useApp();
  const [view, setView] = useState<"strategy" | "tradingview">("strategy");
  const [picked, setPicked] = useState<number | null>(null);
  const mt5 = useMt5();
  const pick = useCallback((p: { id: number }) => setPicked(p.id), []);
  const review = useCallback(async () => {
    toast("The AI team is reviewing the setup (progress on AI Analysis).", "info");
    const error = await runReview(() => {});
    await refresh();
    toast(error || "The AI team's review is in. Shown only: the rules decide.", error ? "error" : "success");
  }, [refresh, toast]);

  return (
    <>
      <div className="page">
        <MarketBar />
        <Notices />
        {state && (
          <>
            <AccountStrip />
            {mt5 ? (
              <div className="stats">
                <Stat label="Equity" value={money(mt5.equity)} sub={`${mt5.currency} · balance ${money(mt5.balance)}`}
                      aside={<Sparkline values={mt5.curve.slice(-120).map((p) => p.v)} tone={mt5.net < 0 ? "down" : "up"} />} />
                <Stat label="Open P&L" value={plusMinus(mt5.floating)} tone={tone(mt5.floating)} sub={`${mt5.positions.length} open position${mt5.positions.length === 1 ? "" : "s"}`} />
                <Stat label="Today" value={plusMinus(mt5.today.net)} tone={tone(mt5.today.net)} sub={`${mt5.today.trades} closed trade${mt5.today.trades === 1 ? "" : "s"} today`} />
                <Stat label="Win rate" value={mt5.winRate === null ? "—" : pct(mt5.winRate)} sub={`${mt5.wins} won · ${mt5.losses} lost`} />
              </div>
            ) : (
              <div className="stats">
                <Stat label="Equity" value={money(state.account.equity)} sub={`${state.account.currency} · balance ${money(state.account.balance)}`}
                      aside={<Sparkline values={state.equityCurve.slice(-120).map((p) => p.v)}
                                        tone={state.equityCurve.length > 1 && state.equityCurve[state.equityCurve.length - 1].v < state.equityCurve[0].v ? "down" : "up"} />} />
                <Stat label="Open P&L" value={signedMoney(state.account.unrealized)} tone={tone(state.account.unrealized)}
                      sub={`${state.positions.length} open position${state.positions.length === 1 ? "" : "s"}`} />
                <Stat label="Today" value={signedMoney(state.account.realizedToday)} tone={tone(state.account.realizedToday)} sub="closed trades today" />
                <Stat label="Win rate" value={state.account.trades ? pct(state.account.winRatePct) : "—"} sub={`${state.account.wins} won · ${state.account.losses} lost`} />
              </div>
            )}
            <div className="live-grid">
              <div className="main-col">
                {(() => {
                  // Several strategy timeframes: a Strategy chart for each, the first
                  // timeframe on top and the next below it, each with only its own
                  // setup and trades. One timeframe: the chart of this browser's.
                  const tabs = (
                    <div className="tabs">
                      <button className={view === "strategy" ? "on" : ""} onClick={() => setView("strategy")}>Strategy chart</button>
                      <button className={view === "tradingview" ? "on" : ""} onClick={() => setView("tradingview")}>TradingView</button>
                    </div>
                  );
                  const frames = state.frames.length > 1 ? state.frames
                    : [{ interval: state.chart.interval, sbt: state.sbt, inTrade: state.inTrade, qml: state.qml, signal: null, validation: null }];
                  const stacked = frames.length > 1;
                  return (
                    <>
                      {frames.map((f, i) => (
                        <Card key={f.interval} className="chart-card"
                          title={<>{state.quote.name} · {f.interval} <span className="mono dim">{price(state.quote.price)}</span>
                            <span className={state.quote.changePct >= 0 ? "up small" : "down small"}>{signedPct(state.quote.changePct)}</span>
                            {stacked && <span className="badge">{i === 0 ? "first timeframe" : "next timeframe"}</span>}</>}
                          right={i === 0 ? tabs : undefined}>
                          {view === "strategy" ? (
                            <Chart symbol={state.chart.symbol} interval={f.interval} setup={f.inTrade?.setup ?? f.sbt}
                                   touchEntry={state.settings.sbt.touch_entry} wickTest={state.settings.sbt.wick_test}
                                   trades={state.trades} positions={state.positions} qml={f.qml} onPick={pick} />
                          ) : (
                            <TradingViewWidget symbol={state.chart.symbol} interval={f.interval} source={state.source.name} />
                          )}
                          {i === frames.length - 1 && (
                            <details className="chart-about">
                              <summary>How to read the chart</summary>
                              {view === "strategy" ? (
                                <>
                                  {stacked && <p>One chart per timeframe the bot trades, the first on top: each shows only its own timeframe&apos;s setup and trades. One trade per market at a time: the setup that executes first is taken, one on another timeframe meanwhile is left.</p>}
                                  <p>It shows the candles the ATM models read, the setup in play and the paper trades made on live prices (no history). The shaded box is the area the setup is waiting for; its label says what has to happen there. Why this setup, below, explains every point and condition.</p>
                                  <p>Right-click the chart to reset its view; scroll left for older candles. Replay goes back to a past candle and plays the market again from there, with every setup that became a trade: its entry, SL, TP and how it ended (a solid box is a trade the account took, a dashed one a setup it did not).</p>
                                </>
                              ) : <p>TradingView&apos;s chart of the broker&apos;s prices. The ATM setup and trades are on the Strategy chart.</p>}
                              <p>Charting by TradingView.</p>
                            </details>
                          )}
                        </Card>
                      ))}
                      {frames.map((f) => {
                        // Each chart's setup (its open trade's, else its strategy's), explained.
                        const setup = f.inTrade?.setup ?? f.sbt;
                        if (!setup) return null;
                        return stacked
                          ? <SetupExplain key={`${f.interval}:${setup.id}`} state={state} setup={setup} interval={f.interval} signal={f.signal} validation={f.validation} />
                          : <SetupExplain key={setup.id} state={state} setup={setup} interval={state.inTrade?.interval ?? state.settings.interval} />;
                      })}
                    </>
                  );
                })()}
                {mt5 ? <Mt5Open positions={mt5.positions} /> : (
                  <Card title={`Open positions (${state.positions.length})`}>
                    <PositionsTable positions={state.positions} onPick={setPicked} compact />
                  </Card>
                )}
                <Card title="Recent trades" right={<Link className="btn small ghost" href="/history">View all</Link>}>
                  {mt5 ? <Mt5Recent trades={mt5.recent} /> : <TradesTable trades={state.trades} onPick={setPicked} limit={8} />}
                </Card>
              </div>
              <div className="side-col">
                <Watchlist watchlist={state.watchlist} positions={state.positions} active={state.chart.symbol}
                           onPick={(symbol) => void setChart({ symbol })} />
                <Card title="Auto trade" right={state.user === "fahad"
                    ? <Switch label="Auto trade" checked={state.settings.autoTrade} onChange={(on) => setSetting("engine", "autoTrade", on)} />
                    : <span className={`badge ${state.settings.autoTrade ? "up" : ""}`}>{state.settings.autoTrade ? "on" : "off"}</span>}>
                  <p className="small muted" style={{ lineHeight: 1.5 }}>
                    {state.settings.autoTrade
                      ? "On: every market in the watchlist is scanned, and an ATM entry made on live prices on any of them is placed on the paper account at once, by the rules alone, whatever chart is open. No AI looks at it first."
                      : "Off: every market in the watchlist is scanned and its entries are shown."}
                    {state.settings.autoTrade && state.mt5 && (state.mt5.trading ? ` It goes to MT5 account ${state.mt5.login} too.` : ` MT5 account ${state.mt5.login} gets none of them: new trades are off on the MT5 page.`)}
                  </p>
                  {state.user === "fahad" && <Link className="btn small" href="/settings#markets" style={{ marginTop: 10 }}>Edit the watchlist</Link>}
                </Card>
                <SignalPanel state={state} onReview={state.user === "fahad" ? review : undefined} />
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
