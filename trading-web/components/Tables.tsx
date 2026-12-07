"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Open positions and closed trades; a click on a row opens its story.
import { useApp } from "./StateProvider";
import { SideBadge } from "./ui";
import { price, quantity, signedMoney, signedPct, stamp, duration } from "@/lib/format";
import { lotUnits } from "@/lib/market/types";
import type { PositionView, TradeView } from "@/lib/view";

// "0.10 lot": a quantity in the market's standard lots.
const inLots = (symbol: string, q: number) => `${(q / lotUnits(symbol)).toFixed(2)} lot`;

export function PositionsTable({ positions, onPick }: { positions: PositionView[]; onPick: (id: number) => void }) {
  const { act, toast } = useApp();
  if (!positions.length) return <div className="empty">No open positions.</div>;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr><th>Market</th><th>Side</th><th className="num">Size</th><th className="num">Entry</th><th className="num">Price</th>
            <th className="num">Stop</th><th className="num">Target</th><th className="num">P&amp;L</th><th>Opened</th><th /></tr>
        </thead>
        <tbody>
          {positions.map((p) => (
            <tr key={p.id} className="click" onClick={() => onPick(p.id)}>
              <td>{p.name} <span className="muted small">{p.interval}</span></td>
              <td><SideBadge side={p.side} model={p.model} /></td>
              <td className="num">{quantity(p.quantity)} <span className="small muted">{inLots(p.symbol, p.quantity)}</span></td>
              <td className="num">{price(p.entry)}</td>
              <td className="num">{price(p.price)}</td>
              <td className="num">{price(p.stop)}</td>
              <td className="num">{price(p.takeProfit)}</td>
              <td className={`num ${p.pnl >= 0 ? "up" : "down"}`}>{signedMoney(p.pnl)} <span className="small">({signedPct(p.pnlPct)})</span></td>
              <td className="small muted">{stamp(p.openedAt)}</td>
              <td>
                <button className="btn small danger" onClick={async (e) => {
                  e.stopPropagation();
                  const error = await act("close", { id: p.id });
                  toast(error || "Closed.", error ? "error" : "success");
                }}>Close</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const REASON: Record<string, string> = { take_profit: "target", stop_loss: "stop", manual: "by hand", signal_flip: "reversed", risk_halt: "halt" };

// 'removable': each trade has a Remove button (Trade History), which takes it
// off the history as if it had not been made.
export function TradesTable({ trades, onPick, limit, removable }: { trades: TradeView[]; onPick: (id: number) => void; limit?: number; removable?: boolean }) {
  const { act, toast } = useApp();
  if (!trades.length) return <div className="empty">No closed trades yet. Only trades made on live prices are listed.</div>;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr><th>Closed</th><th>Market</th><th>Side</th><th className="num">Entry</th><th className="num">Exit</th>
            <th>Why</th><th className="num">Duration</th><th className="num">P&amp;L</th>{removable && <th />}</tr>
        </thead>
        <tbody>
          {(limit ? trades.slice(0, limit) : trades).map((t) => (
            <tr key={t.id} className="click" onClick={() => onPick(t.id)}>
              <td className="small muted">{stamp(t.closedAt)}</td>
              <td>{t.name} <span className="muted small">{t.interval}</span></td>
              <td><SideBadge side={t.side} model={t.model} /></td>
              <td className="num">{price(t.entry)}</td>
              <td className="num">{price(t.exit)}</td>
              <td className="small">{REASON[t.reason] ?? t.reason}</td>
              <td className="num small">{duration((t.closedAt - t.openedAt) / 60000)}</td>
              <td className={`num ${t.pnl >= 0 ? "up" : "down"}`}>{signedMoney(t.pnl)} <span className="small">({signedPct(t.pnlPct)})</span></td>
              {removable && (
                <td>
                  <button className="btn small" title="Take this trade off the history: the balance is as if it had not been made"
                          onClick={async (e) => {
                            e.stopPropagation();
                            if (!window.confirm(`Remove the ${t.name} ${t.side === "buy" ? "BUY" : "SELL"}${t.model ? ` ${t.model}` : ""} trade (${signedMoney(t.pnl)}) from the history? The balance will be as if it had not been made.`)) return;
                            const error = await act("remove", { id: t.id });
                            toast(error || "Removed from the history.", error ? "error" : "success");
                          }}>Remove</button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
