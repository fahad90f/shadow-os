"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Every account at a glance: how much there is, what is open, and whether the
// bot is trading each of them.
import { ago, money, price, signedMoney } from "@/lib/format";
import { grouped, kindOf, StopState, tradesOf } from "./OpenTrades";
import { Empty, Metric, Panel, Side, tone, type AdminAccount } from "./parts";

const STALE_MS = 10 * 60_000;

export function status(a: AdminAccount, now: number): { text: string; kind: "ok" | "off" | "bad" } {
  if (a.halted) return { text: "Halted at its drawdown limit", kind: "bad" };
  if (!a.autoTrade) return { text: "Auto-trade off", kind: "off" };
  if (!a.lastRun) return { text: "Not checked yet", kind: "off" };
  if (now - a.lastRun > STALE_MS) return { text: `Not checked since ${ago(a.lastRun, now)}`, kind: "bad" };
  return { text: "Trading", kind: "ok" };
}

const sum = (list: AdminAccount[], of: (a: AdminAccount) => number) => list.reduce((s, a) => s + of(a), 0);

export function Overview({ accounts, now, openAccount, openTrades }: {
  accounts: AdminAccount[]; now: number; openAccount: (who: string) => void; openTrades: (who: string) => void;
}) {
  const open = sum(accounts, (a) => a.positions.length), wins = sum(accounts, (a) => a.wins), closed = sum(accounts, (a) => a.trades);
  const unrealized = sum(accounts, (a) => a.unrealized), today = sum(accounts, (a) => a.realizedToday), net = sum(accounts, (a) => a.totalPnl);
  const groups = grouped(tradesOf(accounts));
  return (
    <>
      <div className="adm-metrics">
        <Metric label="Total equity" value={money(sum(accounts, (a) => a.equity))} sub={`${accounts.length} ${accounts.length === 1 ? "account" : "accounts"}`} />
        <Metric label="Open profit" value={signedMoney(unrealized)} tone={tone(unrealized)} sub={`${open} open ${open === 1 ? "trade" : "trades"}`} />
        <Metric label="Closed today" value={signedMoney(today)} tone={tone(today)} sub="realized profit" />
        <Metric label="Net profit" value={signedMoney(net)} tone={tone(net)} sub={`${closed} closed trades`} />
        <Metric label="Win rate" value={closed ? `${((100 * wins) / closed).toFixed(1)} %` : "—"} sub={`${wins} won, ${closed - wins} lost`} />
      </div>
      <Panel title="Accounts" sub="Click an account to see its trade history." flush>
        {!accounts.length ? <Empty title="No accounts yet">Create the first one under Accounts.</Empty> : (
          <div className="adm-scroll">
            <table className="adm-table">
              <thead><tr>
                <th>Account</th><th>Status</th><th className="num">Balance</th><th className="num">Equity</th><th className="num">Open profit</th>
                <th className="num">Today</th><th className="num">Net profit</th><th className="num">Win rate</th><th className="num">Drawdown</th><th className="num">Open</th>
              </tr></thead>
              <tbody>
                {accounts.map((a) => {
                  const s = status(a, now);
                  return (
                    <tr key={a.username} className="click" onClick={() => openAccount(a.username)}>
                      <td data-label="Account"><button type="button" className="adm-name" onClick={(e) => { e.stopPropagation(); openAccount(a.username); }}>{a.username}</button>
                        <span className="adm-tag">{a.timeframes.join(", ") || "any timeframe"}</span></td>
                      <td data-label="Status"><span className={`adm-status ${s.kind}`}>{s.text}</span></td>
                      <td data-label="Balance" className="num">{money(a.balance)}</td>
                      <td data-label="Equity" className="num">{money(a.equity)}</td>
                      <td data-label="Open profit" className={`num ${tone(a.unrealized)}`}>{a.positions.length ? signedMoney(a.unrealized) : "—"}</td>
                      <td data-label="Today" className={`num ${tone(a.realizedToday)}`}>{a.realizedToday ? signedMoney(a.realizedToday) : "—"}</td>
                      <td data-label="Net profit" className={`num ${tone(a.totalPnl)}`}>{signedMoney(a.totalPnl)}</td>
                      <td data-label="Win rate" className="num">{a.trades ? `${a.winRatePct.toFixed(1)} %` : "—"} <small>{a.wins}/{a.trades}</small></td>
                      <td data-label="Drawdown" className="num">{a.drawdownPct.toFixed(1)} %</td>
                      <td data-label="Open" className="num">{a.positions.length
                        ? <button type="button" className="adm-link" onClick={(e) => { e.stopPropagation(); openTrades(a.username); }}>{a.positions.length} open</button> : "0"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      {groups.length > 0 && (
        <Panel title="Open now" right={<button type="button" className="adm-btn" onClick={() => openTrades("")}>Manage stops</button>} flush>
          <div className="adm-scroll">
            <table className="adm-table">
              <thead><tr><th>Trade</th><th>Accounts</th><th className="num">Price</th><th>Stops</th><th className="num">Profit</th></tr></thead>
              <tbody>
                {groups.map((list) => {
                  const p = list[0].p, pnl = list.reduce((s, t) => s + t.p.pnl, 0);
                  // One chip for each place the stops are at.
                  const stops = [...new Map(list.map((t) => [`${t.p.stopMode}${t.p.locked}${t.p.trail?.r}`, t])).values()];
                  return (
                    <tr key={`${p.symbol}${p.side}${p.interval}${p.model}`}>
                      <td data-label="Trade"><span className="adm-trade"><strong>{p.name}</strong><Side side={p.side} /><span className="adm-tag">{kindOf(p)}</span></span></td>
                      <td data-label="Accounts">{list.map((t) => t.user).join(", ")}</td>
                      <td data-label="Price" className="num">{price(p.price)}</td>
                      <td data-label="Stops"><span className="adm-chips">{stops.map((t) => <StopState key={`${t.user}${t.p.id}`} t={t} />)}</span></td>
                      <td data-label="Profit" className={`num ${tone(pnl)}`}>{signedMoney(pnl)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
    </>
  );
}
