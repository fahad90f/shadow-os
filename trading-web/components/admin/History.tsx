"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// One account's closed trades; changing a trade's result (ResultDialog.tsx);
// and taking trades off it: a removed trade goes as if it had not been made
// (the balance gives back its profit or gets back its loss).
import { useCallback, useEffect, useMemo, useState } from "react";
import { duration, money, price, signedMoney, signedPct, stamp } from "@/lib/format";
import type { TradeView } from "@/lib/view";
import { ruleText } from "@/lib/edited";
import { AccountSelect, Ask, callAdmin, Empty, Metric, Panel, REASON, Side, tone, type AdminAccount, type Question, type Say } from "./parts";
import { ResultDialog } from "./ResultDialog";

interface Trades { user: string; trades: TradeView[]; balance: number; currency: string; wins: number; losses: number }
const PAGE = 50;
const named = (t: TradeView) => `${t.name}${t.interval ? ` ${t.interval}` : ""} ${t.side}, ${signedMoney(t.pnl)}`;

export function History({ accounts, who, setWho, expired, changed, toast }: {
  accounts: AdminAccount[]; who: string; setWho: (who: string) => void; expired: () => void; changed: () => void; toast: Say;
}) {
  const [data, setData] = useState<Trades | null>(null);
  const [error, setError] = useState("");
  const [find, setFind] = useState("");
  const [why, setWhy] = useState("");
  const [page, setPage] = useState(0);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [ask, setAsk] = useState<Question | null>(null);
  const [changing, setChanging] = useState<TradeView[] | null>(null);
  const user = accounts.some((a) => a.username === who) ? who : accounts[0]?.username ?? "";

  const load = useCallback(async (alive: () => boolean) => {
    if (!user) return;
    const a = await callAdmin(`trades?user=${encodeURIComponent(user)}`);
    if (!alive()) return;
    if (a.status === 401) return expired();
    setError(a.error);
    if (a.ok) setData(a.body as unknown as Trades);
  }, [user, expired]);
  useEffect(() => {
    let on = true;
    setData(null);
    setPicked(new Set());
    setPage(0);
    void load(() => on);
    return () => { on = false; };
  }, [load]);

  const shown = useMemo(() => {
    const q = find.trim().toLowerCase();
    return (data?.trades ?? []).filter((t) => (!why || t.reason === why)
      && (!q || `${t.name} ${t.symbol} ${t.interval} ${t.side} ${t.model} ${REASON[t.reason] ?? t.reason}`.toLowerCase().includes(q)));
  }, [data, find, why]);
  const pages = Math.max(1, Math.ceil(shown.length / PAGE)), at = Math.min(page, pages - 1);
  const rows = shown.slice(at * PAGE, (at + 1) * PAGE);
  const chosen = (data?.trades ?? []).filter((t) => picked.has(t.id));
  const chosenPnl = chosen.reduce((s, t) => s + t.pnl, 0);
  const net = (data?.trades ?? []).reduce((s, t) => s + t.pnl, 0);
  const reasons = [...new Set((data?.trades ?? []).map((t) => t.reason))];
  const allOn = rows.length > 0 && rows.every((t) => picked.has(t.id));
  const toggle = (list: TradeView[]) => {
    const next = new Set(picked);
    const on = list.every((t) => next.has(t.id));
    for (const t of list) if (on) next.delete(t.id); else next.add(t.id);
    setPicked(next);
  };
  const remove = (list: TradeView[]) => setAsk({
    title: list.length === 1 ? "Remove this trade?" : `Remove ${list.length} trades?`,
    text: <>{list.length === 1 ? <b>{named(list[0])}</b> : <b>{signedMoney(list.reduce((s, t) => s + t.pnl, 0))} in all</b>} on {user}. The balance will be as if {list.length === 1 ? "it" : "they"} had not been made. This cannot be undone.</>,
    yes: list.length === 1 ? "Remove trade" : `Remove ${list.length} trades`, danger: true,
    run: async () => {
      const a = await callAdmin(`trades?user=${encodeURIComponent(user)}`, { action: "remove", ids: list.map((t) => t.id) });
      if (a.status === 401) { expired(); return "Sign in again; nothing was removed."; }
      if (Array.isArray(a.body.trades)) setData(a.body as unknown as Trades);
      if (a.error) return a.error;
      setPicked(new Set());
      changed();
      toast(list.length === 1 ? "The trade was removed." : `${list.length} trades were removed.`, "success");
      return "";
    },
  });

  return (
    <>
      <div className="adm-toolbar">
        <AccountSelect accounts={accounts} value={user} onChange={setWho} />
        <input className="adm-input grow" type="search" placeholder="Find a market, timeframe or model" aria-label="Find trades" value={find} onChange={(e) => { setFind(e.target.value); setPage(0); }} />
        <select className="adm-input" aria-label="How the trade closed" value={why} onChange={(e) => { setWhy(e.target.value); setPage(0); }}>
          <option value="">Every close</option>
          {reasons.map((r) => <option key={r} value={r}>{REASON[r] ?? r}</option>)}
        </select>
      </div>
      {error && <p className="adm-error" role="alert">{error}</p>}
      {data && (
        <div className="adm-metrics four">
          <Metric label="Balance" value={money(data.balance)} sub={data.currency} />
          <Metric label="Net profit" value={signedMoney(net)} tone={tone(net)} sub={`${data.trades.length} closed trades`} />
          <Metric label="Won" value={String(data.wins)} sub="targets, profits and break-evens" />
          <Metric label="Lost" value={String(data.losses)} sub={data.trades.length ? `${((100 * data.wins) / data.trades.length).toFixed(1)} % win rate` : "no trades yet"} />
        </div>
      )}
      <Panel flush title="Closed trades" sub={data ? `${shown.length}${shown.length !== data.trades.length ? ` of ${data.trades.length}` : ""} ${shown.length === 1 ? "trade" : "trades"}, newest first` : undefined}
             right={chosen.length > 0 && (
               <div className="adm-chosen">
                 <span>{chosen.length} chosen, {signedMoney(chosenPnl)}</span>
                 <button type="button" className="adm-btn" onClick={() => setPicked(new Set())}>Clear</button>
                 <button type="button" className="adm-btn danger" onClick={() => remove(chosen)}>Remove</button>
                 <button type="button" className="adm-btn primary" disabled={chosen.length > 50} title={chosen.length > 50 ? "At most 50 trades at a time" : undefined} onClick={() => setChanging(chosen)}>Change result</button>
               </div>
             )}>
        {!data ? (error ? null : <div className="adm-empty"><span className="spin" /></div>) : !rows.length ? (
          <Empty title={data.trades.length ? "No trade matches" : "No closed trades yet"}>{data.trades.length ? "Change the search or the filter." : `When ${user} closes a trade, it is listed here.`}</Empty>
        ) : (
          <>
            <div className="adm-scroll">
              <table className="adm-table dense">
                <thead><tr>
                  <th className="check"><input type="checkbox" className="adm-check" aria-label="Choose every trade on this page" checked={allOn} onChange={() => toggle(rows)} /></th>
                  <th>Closed</th><th>Market</th><th>Side</th><th>Model</th><th className="num">Entry</th><th className="num">Exit</th><th>Closed by</th><th className="num">Held</th><th className="num">Profit</th><th />
                </tr></thead>
                <tbody>
                  {rows.map((t) => (
                    <tr key={t.id} className={picked.has(t.id) ? "on" : ""}>
                      <td className="check"><input type="checkbox" className="adm-check" aria-label={`Choose ${named(t)}`} checked={picked.has(t.id)} onChange={() => toggle([t])} /></td>
                      <td data-label="Closed" className="dim">{stamp(t.closedAt)}</td>
                      <td data-label="Market"><strong>{t.name}</strong> <small>{t.interval}</small></td>
                      <td data-label="Side"><Side side={t.side} /></td>
                      <td data-label="Model">{t.model || "—"}</td>
                      <td data-label="Entry" className="num">{price(t.entry)}</td>
                      <td data-label="Exit" className="num">{price(t.exit)}</td>
                      <td data-label="Closed by">{REASON[t.reason] ?? t.reason}{t.edited && <span className="adm-edited" title={`${ruleText(t.edited.mode, t.edited.value)}. Really: ${REASON[t.edited.reason] ?? t.edited.reason}, ${signedMoney(t.edited.pnl)}`}>Edited</span>}</td>
                      <td data-label="Held" className="num dim">{duration((t.closedAt - t.openedAt) / 60000)}</td>
                      <td data-label="Profit" className={`num ${tone(t.pnl)}`}>{signedMoney(t.pnl)} <small>{signedPct(t.pnlPct)}</small></td>
                      <td className="end"><span className="adm-links"><button type="button" className="adm-link" onClick={() => setChanging([t])}>Change</button><button type="button" className="adm-link danger" onClick={() => remove([t])}>Remove</button></span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {pages > 1 && (
              <div className="adm-pages">
                <button type="button" className="adm-btn" disabled={at === 0} onClick={() => setPage(at - 1)}>Newer</button>
                <span>Page {at + 1} of {pages}</span>
                <button type="button" className="adm-btn" disabled={at >= pages - 1} onClick={() => setPage(at + 1)}>Older</button>
              </div>
            )}
          </>
        )}
      </Panel>
      {changing && <ResultDialog user={user} trades={changing} expired={expired} toast={toast}
                                  update={(body) => { setData(body as unknown as Trades); changed(); }}
                                  onClose={(done) => { setChanging(null); if (done) setPicked(new Set()); }} />}
      {ask && <Ask q={ask} onClose={() => setAsk(null)} />}
    </>
  );
}
