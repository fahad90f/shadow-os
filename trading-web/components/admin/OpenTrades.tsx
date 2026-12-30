"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// The open trades of every account, the same trade on several accounts under
// one heading: changing where their stops are, and closing them by hand; and
// the entries the bot left, to open by hand. A manager opens and closes, and
// closes only what was opened today.
import { useMemo, useState } from "react";
import { ago, price, signedMoney, stamp } from "@/lib/format";
import { dayStart, may, type Staff } from "@/lib/powers";
import type { PositionView } from "@/lib/view";
import { Entries } from "./Entries";
import { AccountSelect, Ask, callAdmin, Empty, Panel, Side, tone, type AdminAccount, type OpenTrade, type Question, type Say } from "./parts";
import { StopDialog } from "./StopDialog";
import { MODE_NAME, rOf, rText, sameTrade } from "./stops";

export const tradesOf = (accounts: AdminAccount[]) => accounts.flatMap((account) => account.positions.map((p): OpenTrade => ({ user: account.username, account, p })));
// The same trade on several accounts together, the newest first.
export function grouped(trades: OpenTrade[]): OpenTrade[][] {
  const by = new Map<string, OpenTrade[]>();
  for (const t of trades) by.set(sameTrade(t.p), [...(by.get(sameTrade(t.p)) ?? []), t]);
  const opened = (list: OpenTrade[]) => Math.max(...list.map((t) => t.p.openedAt));
  return [...by.values()].sort((a, b) => opened(b) - opened(a));
}
// "5m · Model 7B".
export const kindOf = (p: PositionView) => [p.interval, /^\d/.test(p.model) ? `Model ${p.model}` : p.model].filter(Boolean).join(" · ");
const keyOf = (t: OpenTrade) => `${t.user}#${t.p.id}`;

export function OpenTrades({ me, accounts, who, setWho, now, update, expired, toast }: {
  me: Staff; accounts: AdminAccount[]; who: string; setWho: (who: string) => void; now: number;
  update: (body: Record<string, unknown>) => void; expired: () => void; toast: Say;
}) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [changing, setChanging] = useState<OpenTrade[] | null>(null);
  const [ask, setAsk] = useState<Question | null>(null);
  const all = useMemo(() => tradesOf(accounts), [accounts]);
  const shown = who ? all.filter((t) => t.user === who) : all;
  const groups = useMemo(() => grouped(shown), [shown]);
  const chosen = shown.filter((t) => picked.has(keyOf(t)));
  const toggle = (list: OpenTrade[]) => {
    const next = new Set(picked);
    const on = list.every((t) => next.has(keyOf(t)));
    for (const t of list) if (on) next.delete(keyOf(t)); else next.add(keyOf(t));
    setPicked(next);
  };
  const closable = (t: OpenTrade) => may(me, "trades") && (me.admin || t.p.openedAt >= dayStart(now));
  const close = (list: OpenTrade[]) => {
    const p = list[0].p, on = list.map((t) => t.user).join(", ");
    setAsk({
      title: list.length > 1 ? `Close ${p.name} on ${list.length} accounts?` : `Close ${p.name} on ${on}?`,
      text: `The ${p.side} trade is closed at the price now, on ${on}. Its copy on MT5 or cTrader is closed too. This cannot be undone.`,
      yes: "Close now", danger: true,
      run: async () => {
        const a = await callAdmin("positions", { action: "close", trades: list.map((t) => ({ user: t.user, id: t.p.id })) });
        if (a.status === 401) { expired(); return "Sign in again."; }
        update(a.body);
        if (a.error) return a.error;
        const left = (a.body.results as { user: string; error: string }[]).filter((x) => x.error);
        toast(left.length ? `Not closed on ${left.map((x) => `${x.user}: ${x.error}`).join(" ")}` : list.length > 1 ? `${p.name} was closed on ${list.length} accounts.` : `${p.name} was closed on ${on}.`, left.length ? "error" : "success");
        return "";
      },
    });
  };
  const checked = Math.max(0, ...accounts.map((a) => a.lastRun));
  return (
    <>
      <div className="adm-toolbar">
        <AccountSelect accounts={accounts} value={who} onChange={setWho} all="All accounts" />
        <span className="adm-note">Prices as of the bot&apos;s last look, {ago(checked, now)}.</span>
        <span className="adm-space" />
        {chosen.length > 0 && (
          <div className="adm-chosen">
            <span>{chosen.length} chosen</span>
            <button type="button" className="adm-btn" onClick={() => setPicked(new Set())}>Clear</button>
            <button type="button" className="adm-btn primary" onClick={() => setChanging(chosen)}>Change stop</button>
          </div>
        )}
      </div>
      <Entries who={who} update={update} expired={expired} toast={toast} />
      {!groups.length && <Panel><Empty title="No open trades">{who ? `${who} has nothing open now.` : "When the bot opens a trade, it is listed here."}</Empty></Panel>}
      {groups.map((list) => {
        const p = list[0].p;
        const on = list.every((t) => picked.has(keyOf(t)));
        const mine = list.filter(closable);
        return (
          <Panel key={sameTrade(p)} flush
                 title={<span className="adm-trade">{me.admin && <input type="checkbox" className="adm-check" aria-label={`Choose ${p.name} on every account shown`} checked={on} onChange={() => toggle(list)} />}
                   {p.name} <Side side={p.side} /> <span className="adm-tag">{kindOf(p)}</span></span>}
                 right={list.length > 1 ? <>
                   {me.admin && <button type="button" className="adm-btn" onClick={() => setChanging(list)}>Change stop on all {list.length}</button>}
                   {mine.length > 1 && <button type="button" className="adm-btn" onClick={() => close(mine)}>Close on all {mine.length}</button>}
                 </> : undefined}>
            <div className="adm-scroll">
              <table className="adm-table dense">
                <thead><tr>
                  <th className="check" /><th>Account</th><th className="num">Entry</th><th className="num">Price</th><th className="num">Stop loss</th><th>Stop is</th>
                  <th className="num">Take profit</th><th>Progress</th><th className="num">Profit</th><th>Opened</th><th />
                </tr></thead>
                <tbody>
                  {list.map((t) => (
                    <tr key={keyOf(t)} className={picked.has(keyOf(t)) ? "on" : ""}>
                      <td className="check">{me.admin && <input type="checkbox" className="adm-check" aria-label={`Choose ${t.p.name} on ${t.user}`} checked={picked.has(keyOf(t))} onChange={() => toggle([t])} />}</td>
                      <td data-label="Account"><strong>{t.user}</strong></td>
                      <td data-label="Entry" className="num">{price(t.p.entry)}</td>
                      <td data-label="Price" className="num">{price(t.p.price)}</td>
                      <td data-label="Stop loss" className="num">{price(t.p.stop)} <small>{rText(rOf(t.p, t.p.stop))}</small></td>
                      <td data-label="Stop is"><StopState t={t} /></td>
                      <td data-label="Take profit" className="num">{price(t.p.takeProfit)}</td>
                      <td data-label="Progress"><Track t={t} /></td>
                      <td data-label="Profit" className={`num ${tone(t.p.pnl)}`}>{signedMoney(t.p.pnl)} <small>{rText(rOf(t.p, t.p.price))}</small></td>
                      <td data-label="Opened" className="dim">{stamp(t.p.openedAt)}</td>
                      <td className="end adm-stay"><span className="adm-hand">
                        {me.admin && <button type="button" className="adm-btn" onClick={() => setChanging([t])}>Change stop</button>}
                        {closable(t) ? <button type="button" className="adm-btn" onClick={() => close([t])}>Close</button> : <span className="dim">Not opened today</span>}
                      </span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        );
      })}
      {ask && <Ask q={ask} onClose={() => setAsk(null)} />}
      {changing && (
        <StopDialog trades={changing} others={changing.every((t) => sameTrade(t.p) === sameTrade(changing[0].p))
          ? all.filter((t) => sameTrade(t.p) === sameTrade(changing[0].p) && !changing.some((c) => keyOf(c) === keyOf(t))) : []}
                    update={update} expired={expired} toast={toast} onClose={(done) => { setChanging(null); if (done) setPicked(new Set()); }} />
      )}
    </>
  );
}

// How the stop of a trade is set, and where it stands.
export function StopState({ t }: { t: OpenTrade }) {
  const { p } = t;
  const by = p.stopMode;
  // Trailing by hand and then given back to the rules, a stop can stand anywhere.
  const moved = p.locked === null && Math.abs(p.stop - p.firstStop) > 1e-9 * p.entry;
  const where = moved ? "Stop moved" : p.locked === null ? "First stop" : p.locked === 0 ? "Break-even" : `+${p.locked}R locked`;
  if (by === "trail") return <span className="adm-chip gold" title={`Follows the price ${p.trail?.r ?? 1}R behind (set by hand)`}>Trailing {p.trail?.r ?? 1}R</span>;
  if (by === "auto") return <span className={`adm-chip ${p.locked === null ? "" : "up"}`} title={moved ? "Between the first stop and break-even; the account's own rules move it on" : "Moved by the account's own rules"}>{where}</span>;
  return <span className="adm-chip gold" title="Set by hand; the account's rules leave it alone">{MODE_NAME[by]}, by hand</span>;
}

// Where the price stands between the stop and the target.
function Track({ t: { p } }: { t: OpenTrade }) {
  const buy = p.side === "buy";
  const from = buy ? Math.min(p.firstStop, p.stop) : Math.max(p.firstStop, p.stop);
  const span = p.takeProfit - from;
  if (!(p.takeProfit > 0) || !span) return <span className="dim">—</span>;
  const at = (x: number) => `${Math.min(100, Math.max(0, (100 * (x - from)) / span)).toFixed(1)}%`;
  const left = Math.min(parseFloat(at(p.entry)), parseFloat(at(p.price))), right = Math.max(parseFloat(at(p.entry)), parseFloat(at(p.price)));
  return (
    <span className="adm-track" role="img" aria-label={`From the stop to the target, the price is at ${at(p.price)}; the entry at ${at(p.entry)}`} title="Stop, entry and price on the way to the target">
      <i className={p.pnl >= 0 ? "fill up" : "fill down"} style={{ left: `${left}%`, width: `${right - left}%` }} />
      <i className="stop" style={{ left: at(p.stop) }} /><i className="entry" style={{ left: at(p.entry) }} /><i className="now" style={{ left: at(p.price) }} />
    </span>
  );
}
