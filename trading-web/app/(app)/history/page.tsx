"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Trade History: every trade of the paper account (made on live prices),
// its story on a click, and the report as a CSV file.
import { useState } from "react";
import { AccountStrip, Mt5Open, useMt5 } from "@/components/Mt5Account";
import { Mt5History } from "@/components/Mt5History";
import { useApp } from "@/components/StateProvider";
import { PositionsTable, TradesTable } from "@/components/Tables";
import { TradeDetails } from "@/components/TradeDetails";
import { Card, Notices, Stat, TopBar } from "@/components/ui";
import { money, number, pct, signedMoney } from "@/lib/format";
import { BASE_PATH } from "@/lib/base";
import { isWin } from "@/lib/core/win";

export default function HistoryPage() {
  const { state } = useApp();
  const [picked, setPicked] = useState<number | null>(null);
  const mt5 = useMt5();
  const trades = state?.trades ?? [];
  const wins = trades.filter(isWin), losses = trades.filter((t) => !isWin(t));
  const won = wins.reduce((a, t) => a + t.pnl, 0), lost = -losses.reduce((a, t) => a + t.pnl, 0);
  return (
    <>
      <TopBar title="Trade History">
        {!mt5 && <a className="btn" href={`${BASE_PATH}/api/report`} download onClick={(e) => { e.currentTarget.href = `${BASE_PATH}/api/report?tz=${-new Date().getTimezoneOffset()}`; }}>Export report (CSV)</a>}
      </TopBar>
      <div className="page">
        <Notices />
        <AccountStrip />
        {mt5 ? (
          <>
            <Mt5Open positions={mt5.positions} title="Still open" />
            <Mt5History key={`${mt5.login} ${mt5.server}`} src="/api/mt5account/history" account={mt5.login} currency={mt5.currency} />
          </>
        ) : state && (
          <>
            <div className="grid grid-4">
              <Stat label="Closed trades" value={String(state.account.trades)} sub={`${state.account.wins} won · ${state.account.losses} lost`} />
              <Stat label="Win rate" value={state.account.trades ? pct(state.account.winRatePct) : "—"} />
              <Stat label="Net profit" value={signedMoney(state.account.totalPnl)} tone={state.account.totalPnl >= 0 ? "up" : "down"} sub={state.account.currency} />
              <Stat label="Profit factor" value={lost > 0 ? number(won / lost, 2) : wins.length ? "∞" : "—"}
                    sub={`avg win ${money(wins.length ? won / wins.length : 0)} · avg loss ${money(losses.length ? lost / losses.length : 0)}`} />
            </div>
            <Card title={`Still open (${state.positions.length})`}>
              <PositionsTable positions={state.positions} onPick={setPicked} />
            </Card>
            <Card title={`Closed trades (${trades.length})`}>
              <TradesTable trades={trades} onPick={setPicked} />
            </Card>
            <p className="small muted">
              Only trades made on live prices are listed: the strategy reads older candles to find the present structure, but what it would
              have entered in them is neither traded nor shown. The CSV has one row per trade with its timeframe, model, levels and times.
            </p>
          </>
        )}
      </div>
      <TradeDetails id={picked} onClose={() => setPicked(null)} />
    </>
  );
}
