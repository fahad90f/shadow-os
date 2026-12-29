"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Portfolio: the account's value over time, open positions, reset.
import { useState } from "react";
import { EquityChart } from "@/components/EquityChart";
import { AccountStrip, Mt5Open, plusMinus, useMt5 } from "@/components/Mt5Account";
import { useApp } from "@/components/StateProvider";
import { PositionsTable } from "@/components/Tables";
import { TradeDetails } from "@/components/TradeDetails";
import { Card, Notices, Stat, TopBar } from "@/components/ui";
import { money, pct, signedMoney, signedPct } from "@/lib/format";

export default function PortfolioPage() {
  const { state, act, toast } = useApp();
  const [picked, setPicked] = useState<number | null>(null);
  const [confirm, setConfirm] = useState(false);
  const mt5 = useMt5();
  return (
    <>
      <TopBar title="Portfolio" />
      <div className="page">
        <Notices />
        <AccountStrip />
        {mt5 ? (
          <>
            <div className="grid grid-4">
              <Stat label="Account value" value={money(mt5.equity)} sub={`${mt5.currency} · balance ${money(mt5.balance)}`} />
              <Stat label="Return" value={mt5.growthPct === null ? "—" : signedPct(mt5.growthPct)} tone={mt5.net >= 0 ? "up" : "down"} sub={`${plusMinus(mt5.net)} ${mt5.currency} from ${mt5.trades} closed trade${mt5.trades === 1 ? "" : "s"}`} />
              <Stat label="Available" value={money(mt5.free)} sub="free margin" />
              <Stat label="Largest drawdown" value={pct(mt5.drawdownPct, 2)} sub={`now ${pct(mt5.belowPct, 2)} below the peak`} />
            </div>
            <Card title="Balance over time" right={<span className="small muted">{mt5.currency}</span>}>
              {mt5.curve.length < 2 ? <div className="empty">{mt5.reading ? "The history is being read from your MT5." : "Nothing has happened on this MT5 account yet."}</div> : <EquityChart points={mt5.curve} local />}
            </Card>
            <Mt5Open positions={mt5.positions} />
          </>
        ) : state && (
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
