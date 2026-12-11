"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Your pending limit orders: a sell limit waits above the price, a buy limit
// below it. The bot opens one on the paper account when the price reaches
// it, sized by the risk per trade (lib/pending.ts).
import { useState } from "react";
import { useApp } from "./StateProvider";
import { SideBadge } from "./ui";
import { price, stamp } from "@/lib/format";
import type { AppState } from "@/lib/view";

export function PendingOrders({ state }: { state: AppState }) {
  const { act, toast } = useApp();
  const [side, setSide] = useState<"sell" | "buy">("sell");
  const [entry, setEntry] = useState("");
  const [stop, setStop] = useState("");
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const orders = state.orders ?? [];
  const place = async () => {
    setBusy(true);
    const error = await act("order", { symbol: state.chart.symbol, side, entry: Number(entry), stop: Number(stop), takeProfit: Number(target), interval: state.settings.interval });
    setBusy(false);
    toast(error || "Limit order placed: it waits for the price.", error ? "error" : "success");
    if (!error) { setEntry(""); setStop(""); setTarget(""); }
  };
  const field = (label: string, value: string, set: (v: string) => void) => (
    <input className="input mono" type="number" inputMode="decimal" step="any" placeholder={label} aria-label={label} value={value}
           onChange={(e) => set(e.target.value)} style={{ width: 120 }} />
  );
  return (
    <>
      {orders.length ? (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr><th>Market</th><th>Side</th><th className="num">Entry</th><th className="num">Stop</th><th className="num">Target</th><th>Placed</th><th /></tr>
            </thead>
            <tbody>
              {orders.map((o) => (
                <tr key={o.id}>
                  <td>{o.name} <span className="muted small">{o.interval}</span></td>
                  <td><SideBadge side={o.side} model="limit" /></td>
                  <td className="num">{price(o.entry)}</td>
                  <td className="num">{o.stop > 0 ? price(o.stop) : <span className="small muted" title={o.stopNote}>next look</span>}</td>
                  <td className="num">{price(o.takeProfit)}</td>
                  <td className="small muted">{stamp(o.createdAt)}</td>
                  <td>
                    <button className="btn small danger" onClick={async () => {
                      const error = await act("cancel-order", { id: o.id });
                      toast(error || "Order cancelled.", error ? "error" : "success");
                    }}>Cancel</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="empty">No pending orders.</div>
      )}
      <div className="row wrap" style={{ marginTop: 12 }}>
        <select className="select" aria-label="Side" value={side} onChange={(e) => setSide(e.target.value === "buy" ? "buy" : "sell")}>
          <option value="sell">Sell limit</option>
          <option value="buy">Buy limit</option>
        </select>
        {field("Entry", entry, setEntry)}
        {field("Stop", stop, setStop)}
        {field("Target", target, setTarget)}
        <button className="btn small primary" disabled={busy || !entry || !stop || !target} onClick={() => void place()}>
          Place on {state.quote.name}
        </button>
      </div>
      <p className="tiny muted" style={{ marginTop: 8, lineHeight: 1.5 }}>
        A sell limit waits above the price, a buy limit below it. When the price reaches the entry, the bot opens it on the paper
        account, sized so that the stop loses the risk per trade ({state.settings.risk.risk_per_trade_pct} % of the account). Break-even and the trailing stop apply as on every trade.
      </p>
    </>
  );
}
