"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Open positions and closed trades; a click on a row opens its story.
import { useApp } from "./StateProvider";
import { SideBadge } from "./ui";
import { price, quantity, signedMoney, signedPct, stamp, duration } from "@/lib/format";
import { lotUnitName, lotUnits } from "@/lib/market/types";
import type { PositionView, TradeView } from "@/lib/view";

// "0.10 lot": a quantity in the market's standard lots.
const inLots = (symbol: string, q: number) => `${(q / lotUnits(symbol)).toFixed(2)} lot`;
// "7.6285 oz", "261,488.6 EUR": the same quantity in the market's units.
const inUnits = (symbol: string, q: number) => `${quantity(q)} ${lotUnitName(symbol)}`;

// A stop set by hand on the admin dashboard.
const HAND: Record<string, string> = {
  sl: "The stop was put back to its first place by hand, and stays there",
  be: "The stop was put at the entry by hand, and stays there",
  trail: "The stop was made to follow the price by hand, at this distance",
};

// 'compact' (the Live page): without the size in units and the time, which the trade's story has.
export function PositionsTable({ positions, onPick, compact }: { positions: PositionView[]; onPick: (id: number) => void; compact?: boolean }) {
  const { act, toast } = useApp();
  if (!positions.length) return <div className="empty">No open positions.</div>;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr><th>Market</th><th>Side</th><th className="num">Size</th><th className="num">Entry</th><th className="num">Price</th>
            <th className="num">Stop</th><th className="num">Target</th><th className="num">P&amp;L</th>{!compact && <th>Opened</th>}<th /></tr>
        </thead>
        <tbody>
          {positions.map((p) => (
            <tr key={p.id} className="click" onClick={() => onPick(p.id)}>
              <td>{p.name} <span className="muted small">{p.interval}</span></td>
              <td><SideBadge side={p.side} model={p.model} /></td>
              <td className="num">{inLots(p.symbol, p.quantity)}{!compact && <span className="small muted"> {inUnits(p.symbol, p.quantity)}</span>}</td>
              <td className="num">{price(p.entry)}</td>
              <td className="num">{price(p.price)}</td>
              <td className="num">{price(p.stop)}{p.locked !== null && (
                <span className="badge up" style={{ marginLeft: 6 }} title="The stop moved: BE is the entry (Risk Manager → Break-even); +R is locked by the 1:1 lock and the trailing stop">
                  {p.locked === 0 ? "BE" : `+${p.locked}R`}
                </span>
              )}{p.stopMode !== "auto" && (
                <span className="badge warn" style={{ marginLeft: 6 }} title={HAND[p.stopMode]}>{p.stopMode === "trail" ? `TRAIL ${p.trail?.r ?? 1}R` : "SET"}</span>
              )}</td>
              <td className="num">{price(p.takeProfit)}</td>
              <td className={`num ${p.pnl >= 0 ? "up" : "down"}`}>{signedMoney(p.pnl)} <span className="small">({signedPct(p.pnlPct)})</span></td>
              {!compact && <td className="small muted">{stamp(p.openedAt)}</td>}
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

const REASON: Record<string, string> = { take_profit: "target", stop_loss: "stop", break_even: "break-even", trailing_stop: "trailing stop", manual: "by hand", signal_flip: "reversed", risk_halt: "halt" };

export function TradesTable({ trades, onPick, limit }: { trades: TradeView[]; onPick: (id: number) => void; limit?: number }) {
  if (!trades.length) return <div className="empty">No closed trades yet. Only trades made on live prices are listed.</div>;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr><th>Closed</th><th>Market</th><th>Side</th><th className="num">Lot size</th><th className="num">Entry</th><th className="num">Exit</th>
            <th>Why</th>{!limit && <th className="num">Duration</th>}<th className="num">P&amp;L</th></tr>
        </thead>
        <tbody>
          {(limit ? trades.slice(0, limit) : trades).map((t) => (
            <tr key={t.id} className="click" onClick={() => onPick(t.id)}>
              <td className="small muted">{stamp(t.closedAt)}</td>
              <td>{t.name} <span className="muted small">{t.interval}</span></td>
              <td><SideBadge side={t.side} model={t.model} /></td>
              <td className="num">{inLots(t.symbol, t.quantity)}{!limit && <span className="small muted"> {inUnits(t.symbol, t.quantity)}</span>}</td>
              <td className="num">{price(t.entry)}</td>
              <td className="num">{price(t.exit)}</td>
              <td className="small">{REASON[t.reason] ?? t.reason}{t.edited && <span className="muted" title={`Changed by the admin. It had closed by ${REASON[t.edited.reason] ?? t.edited.reason} at ${price(t.edited.exit)}: ${signedMoney(t.edited.pnl)}`}> · edited</span>}</td>
              {!limit && <td className="num small">{duration((t.closedAt - t.openedAt) / 60000)}</td>}
              <td className={`num ${t.pnl >= 0 ? "up" : "down"}`}>{signedMoney(t.pnl)} <span className="small">({signedPct(t.pnlPct)})</span></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
