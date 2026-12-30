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
import { Card, Notices, Stat, Switch, TopBar } from "@/components/ui";
import { useBroker } from "@/components/useBroker";
import { MarketCarousel, Sparkline, WinRing } from "@/components/Hud";
import { money, price, signedMoney, signedPct } from "@/lib/format";

const NONE: never[] = []; // no trades on the broker's chart: they were made on other prices

export default function LivePage() {
  const { state, setSetting, setChart, refresh, toast } = useApp();
  const [view, setView] = useState<"strategy" | "broker" | "tradingview">("strategy");
  const [picked, setPicked] = useState<number | null>(null);
  const mt5 = useMt5();
  // The broker's own candles with the setups on them (the bot does not trade on these).
  const onBroker = view === "broker" && !!state?.broker;
  const intervals = !state ? "" : state.frames.length > 1 ? state.frames.map((f) => f.interval).join(",") : state.chart.interval;
  const { look, error: lookError } = useBroker(onBroker, state?.chart.symbol ?? "", intervals);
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
      <div className="page live">
        <Notices />
        {state && (
          <>
            <AccountStrip />
            {mt5 ? (
              <div className="grid grid-4 readouts">
                <Stat label="Equity" value={money(mt5.equity)} sub={`${mt5.currency} · balance ${money(mt5.balance)}`}>
                  <Sparkline values={mt5.curve.slice(-120).map((p) => p.v)} tone={mt5.net < 0 ? "down" : "up"} />
                </Stat>
                <Stat label="Open P&L" value={plusMinus(mt5.floating)} tone={mt5.floating >= 0 ? "up" : "down"} sub={`${mt5.positions.length} open position${mt5.positions.length === 1 ? "" : "s"}`} />
                <Stat label="Today" value={plusMinus(mt5.today.net)} tone={mt5.today.net >= 0 ? "up" : "down"} sub={`${mt5.today.trades} closed trade${mt5.today.trades === 1 ? "" : "s"} today`} />
                <Stat label="Win rate" value={`${mt5.wins} / ${mt5.losses}`} sub="won / lost" aside={<WinRing pct={mt5.winRate} wins={mt5.wins} losses={mt5.losses} />} />
              </div>
            ) : <div className="grid grid-4 readouts">
              <Stat label="Equity" value={money(state.account.equity)} sub={`${state.account.currency} · balance ${money(state.account.balance)}`}>
                <Sparkline values={state.equityCurve.slice(-120).map((p) => p.v)}
                           tone={state.equityCurve.length > 1 && state.equityCurve[state.equityCurve.length - 1].v < state.equityCurve[0].v ? "down" : "up"} />
              </Stat>
              <Stat label="Open P&L" value={signedMoney(state.account.unrealized)} tone={state.account.unrealized >= 0 ? "up" : "down"}
                    sub={`${state.positions.length} open position${state.positions.length === 1 ? "" : "s"}`} />
              <Stat label="Today" value={signedMoney(state.account.realizedToday)} tone={state.account.realizedToday >= 0 ? "up" : "down"} sub="closed trades today" />
              <Stat label="Win rate" value={`${state.account.wins} / ${state.account.losses}`} sub="won / lost"
                    aside={<WinRing pct={state.account.trades ? state.account.winRatePct : null} wins={state.account.wins} losses={state.account.losses} />} />
            </div>}
            <MarketCarousel watchlist={state.watchlist} positions={state.positions} active={state.chart.symbol}
                            onPick={(symbol) => void setChart({ symbol })} />
            <div className="live-grid">
              <div className="col" style={{ gap: 18, minWidth: 0 }}>
                {(() => {
                  // Several strategy timeframes: a Strategy chart for each, the first
                  // timeframe on top and the next below it, each with only its own
                  // setup and trades. One timeframe: the chart of this browser's.
                  const tabs = (
                    <div className="tabs">
                      <button className={view === "strategy" || (view === "broker" && !onBroker) ? "on" : ""} onClick={() => setView("strategy")}>Strategy chart</button>
                      {state.broker && <button className={onBroker ? "on" : ""} onClick={() => setView("broker")}>{state.broker.label}</button>}
                      <button className={view === "tradingview" ? "on" : ""} onClick={() => setView("tradingview")}>TradingView</button>
                    </div>
                  );
                  const frames = state.frames.length > 1 ? state.frames
                    : [{ interval: state.chart.interval, sbt: state.sbt, inTrade: state.inTrade, qml: state.qml, signal: null, validation: null }];
                  const stacked = frames.length > 1;
                  if (onBroker) return (
                    <>
                      {frames.map(({ interval }, i) => {
                        const f = look?.frames.find((x) => x.interval === interval);
                        const trouble = f?.error || lookError;
                        return (
                          <Card key={`broker ${interval}`} className="chart-card"
                            title={<>{state.quote.name} · {interval} <span className="mono dim">{f?.price ? price(f.price) : "…"}</span>
                              <span className="badge">{state.broker!.label}</span></>}
                            right={i === 0 ? tabs : undefined}>
                            {i === 0 && state.broker!.silent && (
                              <p className="notice small" style={{ marginBottom: 10 }}>
                                The MetaTrader 5 on the Windows VPS has sent nothing since {new Date(state.broker!.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}. No new candles come here until the VPS is on again.
                              </p>
                            )}
                            <Chart source="mt5" symbol={state.chart.symbol} interval={interval} setup={f?.sbt ?? null} qml={f?.qml ?? null}
                                   touchEntry={state.settings.sbt.touch_entry} wickTest={state.settings.sbt.wick_test} trades={NONE} positions={NONE} />
                            {trouble && !state.broker!.silent && <p className="tiny muted" style={{ marginTop: 8 }}>{trouble}</p>}
                            {i === frames.length - 1 && (
                              <p className="tiny muted" style={{ marginTop: 8 }}>
                                The candles of {state.broker!.server}, sent by the MetaTrader 5 on the Windows VPS: the same as on its own chart (Bid prices), with the ATM setups they make. Only to be looked at: the bot still reads the candles of the Strategy chart and trades on those, so a setup here can differ from the one there. The times are UTC; MetaTrader&apos;s own clock is 2 hours ahead of it, 3 in summer.
                              </p>
                            )}
                          </Card>
                        );
                      })}
                      {look?.frames.map((f) => f.sbt && (
                        <SetupExplain key={`broker ${f.interval}:${f.sbt.id}`} state={state} setup={f.sbt} interval={f.interval} signal={f.signal} validation={f.validation} candles={state.broker!.label} />
                      ))}
                    </>
                  );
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
                            <TradingViewWidget symbol={state.chart.symbol} interval={f.interval} />
                          )}
                          {i === frames.length - 1 && (
                            <p className="tiny muted" style={{ marginTop: 8 }}>
                              {view === "strategy"
                                ? `${stacked ? "One chart per timeframe the bot trades, the first on top: each shows only its own timeframe's setup and trades. One trade per market at a time: the setup that executes first is taken, one on another timeframe meanwhile is left. " : ""}The candles the ATM models read, the setup in play and the paper trades made on live prices (no history). The shaded box is the area the setup is waiting for; its label says what has to happen there. Why this setup, below, explains every point and condition. Right-click the chart to reset its view; scroll left for older candles. Replay goes back to a past candle and plays the market again from there, with every setup that became a trade: its entry, SL, TP and how it ended (a solid box is a trade the account took, a dashed one a setup it did not). Charting by TradingView.`
                                : "TradingView's chart of the broker's prices. The ATM setup and trades are on the Strategy chart."}
                            </p>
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
                    <PositionsTable positions={state.positions} onPick={setPicked} />
                  </Card>
                )}
                <Card title="Recent trades" right={<Link className="btn small ghost" href="/history">View all</Link>}>
                  {mt5 ? <Mt5Recent trades={mt5.recent} /> : <TradesTable trades={state.trades} onPick={setPicked} limit={8} />}
                </Card>
              </div>
              <div className="col side-col" style={{ gap: 18 }}>
                <Card title="Auto trade" right={state.user === "fahad"
                    ? <Switch label="Auto trade" checked={state.settings.autoTrade} onChange={(on) => setSetting("engine", "autoTrade", on)} />
                    : <span className={`badge ${state.settings.autoTrade ? "up" : ""}`}>{state.settings.autoTrade ? "on" : "off"}</span>}>
                  <p className="small muted" style={{ lineHeight: 1.5 }}>
                    {state.settings.autoTrade
                      ? "On: every market in the watchlist is scanned, and an ATM entry made on live prices on any of them is placed on the paper account at once, by the rules alone, whatever chart is open. No AI looks at it first."
                      : "Off: every market in the watchlist is scanned and its entries are shown."}
                    {state.settings.autoTrade && state.mt5 && (state.mt5.trading ? ` It goes to MT5 account ${state.mt5.login} too.` : ` MT5 account ${state.mt5.login} gets none of them: new trades are off on the MT5 page.`)}
                  </p>
                  {state.user === "fahad" && <Link className="btn small ghost" href="/settings#markets" style={{ marginTop: 10 }}>Edit the watchlist</Link>}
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
