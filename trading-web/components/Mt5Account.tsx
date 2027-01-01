"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// The connected MT5 account on the pages (state.mt5, lib/mt5book.ts): which
// account a page shows (the MT5, or the website's own), and its tables.
import { useSyncExternalStore } from "react";
import Link from "next/link";
import { useApp } from "./StateProvider";
import { BASE_PATH } from "@/lib/base";
import { Card, SideBadge } from "./ui";
import { money, price, signedMoney, stamp } from "@/lib/format";
import { brokerOfServer } from "@/lib/mt5brokers";
import type { Mt5Book } from "@/lib/mt5book";
import type { Mt5Position } from "@/lib/mt5host";
import { REASONS, type Mt5Trade } from "@/lib/mt5trades";

// This browser's choice to look at the website's own account; the MT5 otherwise.
const KEY = "apex-show-website-account";
const listeners = new Set<() => void>();
let chosen: boolean | null = null; // of this page, where the browser keeps nothing
const read = () => { if (chosen === null) try { chosen = localStorage.getItem(KEY) === "1"; } catch { chosen = false; } return chosen; };
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
function choose(website: boolean) {
  chosen = website;
  try { if (website) localStorage.setItem(KEY, "1"); else localStorage.removeItem(KEY); } catch { /* for this page only */ }
  listeners.forEach((f) => f());
}

// The MT5 account the pages show; null: none is connected, or the website's own was chosen.
export function useMt5(): Mt5Book | null {
  const { state } = useApp();
  const website = useSyncExternalStore(subscribe, read, () => false);
  return website ? null : state?.mt5 ?? null;
}

// Above a page's figures: whose they are, by the broker's name. Nothing without an MT5
// account. Which one it is (number, server, demo or real money) is told on the MT5 page.
export function AccountStrip() {
  const { state } = useApp();
  const shown = useMt5(), m = state?.mt5;
  if (!m) return null;
  const broker = brokerOfServer(m.server);
  return (
    <div className="account-strip">
      <span className={`badge ${!shown ? "" : m.live ? "up" : "warn"}`}><span className="dot" /> {!shown ? "Website account" : m.live ? "MT5 connected" : "MT5 not answering"}</span>
      <span className="small muted">
        {!shown ? "The website's own account, on which the bot decides its trades. No real money."
          : <><Link className="link" href="/mt5">{broker ? `${broker.name} MT5` : "Account details"}</Link>{m.live ? "" : ` These are its figures of ${stamp(m.at)}.`}{m.reading ? " Its history is still being read." : ""}</>}
      </span>
      <span className="spacer" />
      <div className="tabs" role="group" aria-label="Which account the page shows">
        <button className={shown ? "on" : ""} aria-pressed={!!shown} onClick={() => choose(false)}>MT5 account</button>
        <button className={shown ? "" : "on"} aria-pressed={!shown} onClick={() => choose(true)}>Website account</button>
      </div>
    </div>
  );
}

// A setting of the account's MT5 (/api/mt5account), or 'resume' after a drawdown halt. "" when done, else why not (shown too).
export function useMt5Change(): (name: string, value: unknown, done: string) => Promise<string> {
  const { refresh, toast } = useApp();
  return async (name, value, done) => {
    const r = await fetch(`${BASE_PATH}/api/mt5account`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "change", name, value }) }).catch(() => null);
    const got = (r ? await r.json().catch(() => ({})) : {}) as { error?: string };
    const wrong = got.error || (r?.ok ? "" : "That did not work; try again.");
    toast(wrong || done, wrong ? "error" : "success");
    if (!wrong) await refresh();
    return wrong;
  };
}

const tone = (v: number) => (v > 0 ? "up" : v < 0 ? "down" : "");

export function Mt5Open({ positions, title = "Open positions" }: { positions: Mt5Position[]; title?: string }) {
  const { state, act, toast } = useApp();
  // One the bot also has open here can be closed from here: the MT5 closes it with the website.
  const here = (p: Mt5Position) => !!state?.mt5?.closeWithSite && p.bot && p.ref > 0 && state.positions.some((x) => x.id === p.ref && x.side === p.side);
  const closable = positions.some(here);
  return (
    <Card title={`${title} (${positions.length})`}>
      {!positions.length ? <div className="empty">No trade is open.</div> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Market</th><th>Side</th><th className="num">Lots</th><th className="num">Entry</th><th className="num">Stop</th><th className="num">Target</th><th className="num">Now</th><th className="num">Profit</th>{closable && <th />}</tr></thead>
            <tbody>
              {positions.map((p) => (
                <tr key={p.ticket}>
                  <td>{p.symbol}{!p.bot && <span className="muted small"> own trade</span>}</td>
                  <td><SideBadge side={p.side} /></td>
                  <td className="num">{p.lots.toFixed(2)}</td>
                  <td className="num">{price(p.open)}</td>
                  <td className="num">{p.sl ? price(p.sl) : "—"}</td>
                  <td className="num">{p.tp ? price(p.tp) : "—"}</td>
                  <td className="num">{price(p.price)}</td>
                  <td className={`num ${tone(p.profit)}`}>{signedMoney(p.profit)}</td>
                  {closable && <td>{here(p) && <button className="btn small danger" onClick={async () => {
                    const error = await act("close", { id: p.ref });
                    toast(error || "Closed on the website; your MT5 closes it in a few seconds.", error ? "error" : "success");
                  }}>Close</button>}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

export function Mt5Recent({ trades }: { trades: Mt5Trade[] }) {
  if (!trades.length) return <div className="empty">No trade has been closed yet.</div>;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead><tr><th>Closed</th><th>Market</th><th>Side</th><th className="num">Lots</th><th className="num">Entry</th><th className="num">Exit</th><th>Closed by</th><th className="num">Net</th></tr></thead>
        <tbody>
          {trades.map((t) => (
            <tr key={t.id}>
              <td className="small muted">{stamp(t.closedAt)}</td>
              <td>{t.symbol}{!t.bot && <span className="muted small"> own trade</span>}</td>
              <td><SideBadge side={t.side} model={t.model} /></td>
              <td className="num">{t.lots.toFixed(2)}</td>
              <td className="num">{price(t.open)}</td>
              <td className="num">{price(t.close)}</td>
              <td className="small">{REASONS[t.reason]}</td>
              <td className={`num ${tone(t.net)}`}>{signedMoney(t.net)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// "at risk now", with what it leaves out: trades without a stop, and stops whose loss
// is not known yet (an MT5 program of before, in the minutes until it is replaced).
export function riskNote(m: Mt5Book): string {
  const unknown = m.positions.filter((p) => p.sl > 0 && p.atStop === null).length, trades = (n: number) => `${n} open trade${n === 1 ? "" : "s"}`;
  const without = [m.noStop && `${trades(m.noStop)} without a stop`, unknown && `${trades(unknown)} not told yet`].filter(Boolean);
  return `${m.currency} if every open stop is hit${without.length ? `; not in it: ${without.join(", ")}` : ""}`;
}
export const plusMinus = (v: number) => (v ? signedMoney(v) : money(0));
