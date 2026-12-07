"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Admin dashboard (/admin/dashboard): edit the trade history. It has its own
// password, ADMIN_PASSWORD in the server's environment; a removed trade goes
// as if it had not been made (the balance gives back its profit or gets back
// its loss). Not linked from the menu.
import { useCallback, useEffect, useMemo, useState } from "react";
import { useApp } from "@/components/StateProvider";
import { Card, SideBadge, Stat } from "@/components/ui";
import { BASE_PATH } from "@/lib/base";
import { duration, money, price, signedMoney, signedPct, stamp } from "@/lib/format";
import type { TradeView } from "@/lib/view";

interface History { trades: TradeView[]; balance: number; currency: string; wins: number; losses: number }
type Phase = { kind: "loading" } | { kind: "login"; note?: string } | { kind: "unset"; note: string } | { kind: "ready"; data: History };

const REASON: Record<string, string> = { take_profit: "target", stop_loss: "stop", manual: "by hand", signal_flip: "reversed", risk_halt: "halt" };
const API = `${BASE_PATH}/api/admin`;
const named = (t: TradeView) => `${t.name}${t.interval ? ` ${t.interval}` : ""} ${t.side === "buy" ? "BUY" : "SELL"}${t.model ? ` ${t.model}` : ""} (${signedMoney(t.pnl)})`;

export default function AdminDashboard() {
  const { refresh, toast } = useApp();
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);

  // 'acting': the answer to a change (a sign-in that has ended is then said).
  const answer = useCallback(async (r: Response, acting = false): Promise<string> => {
    const body = await r.json().catch(() => ({}));
    if (r.status === 503) setPhase({ kind: "unset", note: body.error || "The admin password is not set." });
    else if (r.status === 401) setPhase({ kind: "login", note: acting ? "Your admin sign-in has ended; sign in again. Nothing was removed." : undefined });
    else if (Array.isArray(body.trades)) {
      setPhase({ kind: "ready", data: body as History });
      setPicked((p) => new Set([...p].filter((id) => (body.trades as TradeView[]).some((t) => t.id === id))));
    }
    return r.ok ? "" : body.error || "Something went wrong.";
  }, []);

  const load = useCallback(async () => {
    try { await answer(await fetch(`${API}/trades`, { cache: "no-store" })); }
    catch { setPhase({ kind: "login", note: "The server did not answer; try again." }); }
  }, [answer]);
  useEffect(() => { void load(); }, [load]);

  const remove = async (ids: number[], what: string) => {
    if (!ids.length || !window.confirm(`Remove ${what} from the history? The balance will be as if ${ids.length === 1 ? "it" : "they"} had not been made. This cannot be undone.`)) return;
    setBusy(true);
    try {
      const error = await answer(await fetch(`${API}/trades`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "remove", ids }) }), true);
      toast(error || (ids.length === 1 ? "Removed from the history." : `${ids.length} trades removed from the history.`), error ? "error" : "success");
      if (!error) { setPicked(new Set()); void refresh(); }
    } catch { toast("The server did not answer; nothing was removed.", "error"); }
    setBusy(false);
  };

  const signOut = async () => {
    await fetch(`${API}/login`, { method: "DELETE" }).catch(() => undefined);
    setPicked(new Set());
    setPhase({ kind: "login" });
  };

  return (
    <>
      <header className="topbar">
        <h1>Admin · Trade history</h1>
        {phase.kind === "ready" && <button className="btn" onClick={() => void signOut()}>Sign out</button>}
      </header>
      <div className="page">
        {phase.kind === "loading" && <div className="empty"><span className="spin" /></div>}
        {phase.kind === "unset" && <Card title="The admin dashboard is shut"><p className="small">{phase.note}</p></Card>}
        {phase.kind === "login" && <AdminLogin note={phase.note} onDone={load} />}
        {phase.kind === "ready" && (
          <Ready data={phase.data} picked={picked} setPicked={setPicked} filter={filter} setFilter={setFilter} busy={busy} remove={remove} />
        )}
      </div>
    </>
  );
}

function AdminLogin({ note, onDone }: { note?: string; onDone: () => Promise<void> }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form className="card col" style={{ width: "min(380px, 100%)", gap: 14, padding: 24 }} onSubmit={async (e) => {
      e.preventDefault();
      setBusy(true);
      setError("");
      try {
        const r = await fetch(`${API}/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password }) });
        if (r.ok) { setPassword(""); await onDone(); }
        else setError((await r.json().catch(() => ({}))).error || "That is not the admin password.");
      } catch { setError("The server did not answer; try again."); }
      setBusy(false);
    }}>
      <h2 style={{ fontSize: 16 }}>Admin sign-in</h2>
      <p className="small muted">The trade history is edited here. Sign in with the admin password (ADMIN_PASSWORD on the server).</p>
      <input className="input" type="password" autoFocus autoComplete="current-password" placeholder="Admin password" aria-label="Admin password"
             value={password} onChange={(e) => setPassword(e.target.value)} />
      {(error || note) && <p className="small down">{error || note}</p>}
      <button className="btn primary" type="submit" disabled={busy || !password}>{busy ? <span className="spin" /> : "Sign in"}</button>
    </form>
  );
}

function Ready({ data, picked, setPicked, filter, setFilter, busy, remove }: {
  data: History; picked: Set<number>; setPicked: (s: Set<number>) => void; filter: string; setFilter: (s: string) => void;
  busy: boolean; remove: (ids: number[], what: string) => Promise<void>;
}) {
  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return data.trades;
    return data.trades.filter((t) => `${t.name} ${t.symbol} ${t.interval} ${t.side} ${t.model} ${REASON[t.reason] ?? t.reason}`.toLowerCase().includes(q));
  }, [data.trades, filter]);
  const net = data.trades.reduce((a, t) => a + t.pnl, 0);
  const chosen = data.trades.filter((t) => picked.has(t.id));
  const chosenPnl = chosen.reduce((a, t) => a + t.pnl, 0);
  const allShown = shown.length > 0 && shown.every((t) => picked.has(t.id));
  const toggle = (id: number) => { const next = new Set(picked); if (next.has(id)) next.delete(id); else next.add(id); setPicked(next); };
  const toggleShown = () => {
    const next = new Set(picked);
    for (const t of shown) if (allShown) next.delete(t.id); else next.add(t.id);
    setPicked(next);
  };
  return (
    <>
      <div className="grid grid-4">
        <Stat label="Closed trades" value={String(data.trades.length)} sub={`${data.wins} won · ${data.losses} lost`} />
        <Stat label="Net profit" value={signedMoney(net)} tone={net >= 0 ? "up" : "down"} sub={data.currency} />
        <Stat label="Balance" value={money(data.balance)} sub={data.currency} />
        <Stat label="Chosen" value={String(chosen.length)} sub={chosen.length ? `${signedMoney(chosenPnl)} would leave the balance` : "tick trades to remove them together"} />
      </div>
      <Card title={`Closed trades (${shown.length}${shown.length !== data.trades.length ? ` of ${data.trades.length}` : ""})`} right={
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <input className="input" placeholder="Filter: market, timeframe, model…" aria-label="Filter the trades" value={filter} onChange={(e) => setFilter(e.target.value)} style={{ width: 220 }} />
          <button className="btn danger" disabled={busy || !chosen.length}
                  onClick={() => void remove(chosen.map((t) => t.id), chosen.length === 1 ? `the ${named(chosen[0])} trade` : `these ${chosen.length} trades (${signedMoney(chosenPnl)} in all)`)}>
            {busy ? <span className="spin" /> : `Remove selected${chosen.length ? ` (${chosen.length})` : ""}`}
          </button>
        </div>
      }>
        {!shown.length ? <div className="empty">{data.trades.length ? "No trade matches the filter." : "No closed trades yet."}</div> : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th><input type="checkbox" aria-label="Choose every trade shown" checked={allShown} onChange={toggleShown} /></th>
                  <th>Closed</th><th>Market</th><th>Side</th><th className="num">Entry</th><th className="num">Exit</th>
                  <th>Why</th><th className="num">Duration</th><th className="num">P&amp;L</th><th />
                </tr>
              </thead>
              <tbody>
                {shown.map((t) => (
                  <tr key={t.id} className="click" onClick={() => toggle(t.id)}>
                    <td><input type="checkbox" aria-label={`Choose ${named(t)}`} checked={picked.has(t.id)} onChange={() => toggle(t.id)} onClick={(e) => e.stopPropagation()} /></td>
                    <td className="small muted">{stamp(t.closedAt)}</td>
                    <td>{t.name} <span className="muted small">{t.interval}</span></td>
                    <td><SideBadge side={t.side} model={t.model} /></td>
                    <td className="num">{price(t.entry)}</td>
                    <td className="num">{price(t.exit)}</td>
                    <td className="small">{REASON[t.reason] ?? t.reason}</td>
                    <td className="num small">{duration((t.closedAt - t.openedAt) / 60000)}</td>
                    <td className={`num ${t.pnl >= 0 ? "up" : "down"}`}>{signedMoney(t.pnl)} <span className="small">({signedPct(t.pnlPct)})</span></td>
                    <td>
                      <button className="btn small danger" disabled={busy} title="Take this trade off the history: the balance is as if it had not been made"
                              onClick={(e) => { e.stopPropagation(); void remove([t.id], `the ${named(t)} trade`); }}>Remove</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <p className="small muted">
        A removed trade goes as if it had not been made: the balance gives back what it made, or gets back what it lost, and the log
        says what was removed. Open positions are not listed here; close them on the Dashboard or Trade History first.
      </p>
    </>
  );
}
