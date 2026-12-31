"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// The watchlist on the Live page: each market's price, its change today and
// what the bot has on it now. A row brings its market to the chart.
import type { PositionView, WatchView } from "@/lib/view";
import { hourMinute, price, signedPct } from "@/lib/format";
import { Card } from "./ui";

// What the bot has on a market now, in a few words, and its colour.
export function marketStatus(w: WatchView, positions: PositionView[]): { text: string; tone: "up" | "down" | "accent" | "warn" | "" } {
  const p = positions.find((x) => x.symbol === w.symbol);
  if (p) return { text: `${p.side === "buy" ? "BUY" : "SELL"}${p.model ? ` ${p.model}` : ""} · in the trade${p.interval ? ` (${p.interval})` : ""}`, tone: p.side === "buy" ? "up" : "down" };
  if (w.setup && ["armed", "triggered", "entered"].includes(w.setup.status)) {
    const s = w.setup;
    const what = s.status === "armed" ? "waiting for the retest"
      : s.status === "triggered" ? "entry at the next open" : "entered";
    return {
      text: `${s.direction === "bullish" ? "BUY" : "SELL"} ${s.label}${s.shiftedFrom ? ` (from ${s.shiftedFrom})` : ""} · ${what}`,
      tone: s.status === "entered" ? (s.direction === "bullish" ? "up" : "down") : "accent",
    };
  }
  if (w.hoursUntil > 0) return { text: `Trading hours: no new trade until ${hourMinute(w.hoursUntil)}`, tone: "warn" };
  if (w.newsUntil > 0) return { text: `News: no trade until ${hourMinute(w.newsUntil)}`, tone: "warn" };
  return { text: w.scanned ? "Scanned: no setup in play" : "Not scanned yet", tone: "" };
}

export function Watchlist({ watchlist, positions, active, onPick }: {
  watchlist: WatchView[]; positions: PositionView[]; active: string; onPick: (symbol: string) => void;
}) {
  return (
    <Card title="Watchlist" className="watchlist">
      {!watchlist.length ? <div className="empty">No market in the watchlist.</div> : (
        <div className="watch">
          {watchlist.map((w) => {
            const st = marketStatus(w, positions);
            return (
              <button key={w.symbol} className={`watch-row${w.symbol === active ? " on" : ""}`} aria-pressed={w.symbol === active}
                      title={w.error || `High ${price(w.high)}, low ${price(w.low)}`} onClick={() => onPick(w.symbol)}>
                <b>{w.name}</b>
                <b>{price(w.price)}</b>
                <small className={w.error ? "down" : st.tone}>{w.error || st.text}</small>
                <small className={w.changePct >= 0 ? "up" : "down"}>{signedPct(w.changePct)}</small>
              </button>
            );
          })}
        </div>
      )}
    </Card>
  );
}
