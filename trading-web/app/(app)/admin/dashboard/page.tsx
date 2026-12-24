"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Admin dashboard (/admin/dashboard): the accounts (there is no sign-up: the
// admin creates every account here) and each account's trade history. It has
// its own password, ADMIN_PASSWORD in the server's environment; a removed
// trade goes as if it had not been made (the balance gives back its profit or
// gets back its loss). Not linked from the menu.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useApp } from "@/components/StateProvider";
import { Card, SideBadge, Stat } from "@/components/ui";
import { BASE_PATH } from "@/lib/base";
import { duration, money, price, signedMoney, signedPct, stamp } from "@/lib/format";
import { TIMEFRAMES } from "@/lib/market/types";
import type { TradeView } from "@/lib/view";

interface History { user: string; trades: TradeView[]; balance: number; currency: string; wins: number; losses: number }
interface Account { username: string; createdAt: number; lastLogin: number }
interface Accounts { accounts: Account[]; mfa?: Record<string, boolean>; database: string; imported: Record<string, unknown> | null }
type Phase = { kind: "loading" } | { kind: "login"; note?: string } | { kind: "unset"; note: string } | { kind: "ready"; data: History };

const REASON: Record<string, string> = { take_profit: "target", stop_loss: "stop", break_even: "break-even", trailing_stop: "trailing stop", manual: "by hand", signal_flip: "reversed", risk_halt: "halt" };
const API = `${BASE_PATH}/api/admin`;
const named = (t: TradeView) => `${t.name}${t.interval ? ` ${t.interval}` : ""} ${t.side === "buy" ? "BUY" : "SELL"}${t.model ? ` ${t.model}` : ""} (${signedMoney(t.pnl)})`;

export default function AdminDashboard() {
  const { refresh, toast } = useApp();
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [accounts, setAccounts] = useState<Accounts | null>(null);
  const [user, setUser] = useState("");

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

  const loadAccounts = useCallback(async () => {
    const r = await fetch(`${API}/accounts`, { cache: "no-store" }).catch(() => null);
    if (r?.ok) setAccounts(await r.json());
  }, []);
  const load = useCallback(async (who = user) => {
    try {
      await answer(await fetch(`${API}/trades${who ? `?user=${encodeURIComponent(who)}` : ""}`, { cache: "no-store" }));
      await loadAccounts();
    }
    catch { setPhase({ kind: "login", note: "The server did not answer; try again." }); }
  }, [answer, loadAccounts, user]);
  useEffect(() => { void load(); }, [load]);
  // Another account's trades: loaded by the effect above (load follows 'user').
  const pickUser = (who: string) => { setUser(who); setPicked(new Set()); };

  // An account change (create, password, delete): "" when done, else why not.
  const accountAction = async (body: Record<string, string>): Promise<string> => {
    try {
      const r = await fetch(`${API}/accounts`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const out = await r.json().catch(() => ({}));
      if (r.status === 401) { setPhase({ kind: "login", note: "Your admin sign-in has ended; sign in again." }); return "Sign in again."; }
      if (Array.isArray(out.accounts)) setAccounts(out as Accounts);
      return r.ok ? "" : out.error || "Something went wrong.";
    } catch { return "The server did not answer; try again."; }
  };

  const remove = async (ids: number[], what: string) => {
    if (!ids.length || !window.confirm(`Remove ${what} from the history? The balance will be as if ${ids.length === 1 ? "it" : "they"} had not been made. This cannot be undone.`)) return;
    setBusy(true);
    try {
      const error = await answer(await fetch(`${API}/trades${user ? `?user=${encodeURIComponent(user)}` : ""}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "remove", ids }) }), true);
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
        <h1>Admin · Accounts and trade history</h1>
        {phase.kind === "ready" && <button className="btn" onClick={() => void signOut()}>Sign out</button>}
      </header>
      <div className="page">
        {phase.kind === "loading" && <div className="empty"><span className="spin" /></div>}
        {phase.kind === "unset" && <Card title="The admin dashboard is shut"><p className="small">{phase.note}</p></Card>}
        {phase.kind === "login" && <AdminLogin note={phase.note} onDone={load} />}
        {phase.kind === "ready" && accounts && (
          <AccountsCard data={accounts} current={phase.data.user} act={accountAction} toast={toast} view={pickUser} />
        )}
        {phase.kind === "ready" && accounts && accounts.accounts.length > 0 && (
          <SettingsCard accounts={accounts.accounts} current={phase.data.user} toast={toast}
                        onLogin={() => setPhase({ kind: "login", note: "Your admin sign-in has ended; sign in again." })} />
        )}
        {phase.kind === "ready" && (
          <Ready data={phase.data} picked={picked} setPicked={setPicked} filter={filter} setFilter={setFilter} busy={busy} remove={remove}
                 accounts={accounts?.accounts ?? []} pickUser={pickUser} />
        )}
      </div>
    </>
  );
}

function AdminLogin({ note, onDone }: { note?: string; onDone: () => Promise<void> }) {
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"password" | "code" | "setup">("password");
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (codes)
    return (
      <div className="card col" style={{ width: "min(420px, 100%)", gap: 12, padding: 24 }}>
        <h2 style={{ fontSize: 16 }}>Admin two-step sign-in is on</h2>
        <p className="small">Keep these recovery codes somewhere safe (a password manager). Each one signs the admin in once without the phone. They are shown only now.</p>
        <pre className="mono" style={{ columns: 2, background: "rgba(255,255,255,.06)", padding: 12, borderRadius: 8 }}>{codes.join("\n")}</pre>
        <button className="btn" onClick={() => navigator.clipboard?.writeText(codes.join("\n"))}>Copy the codes</button>
        <button className="btn primary" onClick={async () => { setCodes(null); await onDone(); }}>Continue</button>
      </div>
    );
  return (
    <form className="card col" style={{ width: "min(380px, 100%)", gap: 14, padding: 24 }} onSubmit={async (e) => {
      e.preventDefault();
      setBusy(true);
      setError("");
      try {
        const body = step === "code" ? { password, code } : step === "setup" ? { password, setupCode: code } : { password };
        const r = await fetch(`${API}/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        const j = await r.json().catch(() => ({}));
        if (r.ok && j.mfa === "code") { setStep("code"); setCode(""); }
        else if (r.ok && j.mfaSetup) { setSetup({ secret: j.secret, qr: j.qr }); setStep("setup"); setCode(""); }
        else if (r.ok) {
          setPassword(""); setCode("");
          if (Array.isArray(j.recoveryCodes)) setCodes(j.recoveryCodes);
          else await onDone();
        } else setError(j.error || "That is not the admin password.");
      } catch { setError("The server did not answer; try again."); }
      setBusy(false);
    }}>
      <h2 style={{ fontSize: 16 }}>Admin sign-in</h2>
      {step === "password" && <p className="small muted">The accounts and their trade history are managed here. Sign in with the admin password (ADMIN_PASSWORD on the server), then a code from the admin's authenticator app.</p>}
      <input className="input" type="password" autoFocus={step === "password"} autoComplete="current-password" placeholder="Admin password" aria-label="Admin password"
             value={password} onChange={(e) => setPassword(e.target.value)} disabled={step !== "password"} />
      {step === "setup" && setup && (
        <>
          <p className="small muted">First admin sign-in: set up the second step. Scan this with an authenticator app, then type its 6-digit code.</p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={setup.qr} alt="QR code for the authenticator app" width={190} height={190} style={{ background: "#fff", borderRadius: 8, alignSelf: "center" }} />
          <p className="tiny muted" style={{ wordBreak: "break-all" }}>Or type this key: <code className="mono">{setup.secret.replace(/(.{4})/g, "$1 ").trim()}</code></p>
        </>
      )}
      {step !== "password" && (
        <input className="input mono" autoFocus inputMode="text" autoComplete="one-time-code" maxLength={11} aria-label="Authenticator code"
               placeholder={step === "setup" ? "123456" : "123456 or a recovery code"} value={code} onChange={(e) => setCode(e.target.value.trim())} />
      )}
      {(error || note) && <p className="small down">{error || note}</p>}
      <button className="btn primary" type="submit" disabled={busy || !password || (step !== "password" && code.length < 6)}>
        {busy ? <span className="spin" /> : step === "password" ? "Sign in" : step === "setup" ? "Turn on and sign in" : "Verify"}
      </button>
    </form>
  );
}

function AccountsCard({ data, current, act, toast, view }: {
  data: Accounts; current: string; act: (body: Record<string, string>) => Promise<string>;
  toast: (text: string, kind?: "info" | "success" | "error") => void; view: (who: string) => void;
}) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [balance, setBalance] = useState("");
  const [risk, setRisk] = useState("");
  const [dailyLoss, setDailyLoss] = useState("");
  const [maxDrawdown, setMaxDrawdown] = useState("");
  const [timeframe, setTimeframe] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (body: Record<string, string>, done: string) => {
    setBusy(true);
    const error = await act(body);
    setBusy(false);
    toast(error || done, error ? "error" : "success");
    return error;
  };
  const imported = data.imported as { state?: string; from?: string; values?: number; logLines?: number; users?: string[] } | null;
  return (
    <Card title={`Accounts (${data.accounts.length})`} right={<span className="small muted">Database: {data.database === "postgres" ? "PostgreSQL (this server)" : data.database === "supabase" ? "Supabase" : data.database === "blob" ? "Vercel Blob" : data.database}</span>}>
      <p className="small muted" style={{ lineHeight: 1.5, marginBottom: 8 }}>
        There is no sign-up: every account is made here, with a username and a password you give its user. A new account is a copy of
        <strong> fahad</strong> — the same markets, price service, charts and strategy rules — with auto-trade on, so it starts trading
        straight away. Set a balance, risk per trade, daily loss limit, max drawdown or timeframe below to change just those; leave a box
        blank to keep fahad&apos;s value. The first account, fahad, signs in with the site&apos;s old password (APP_PASSWORD) and has the
        data from before accounts.
        {imported?.state === "done" && imported.from && imported.from !== "none" &&
          ` Imported into Supabase from ${imported.from === "vercel-blob" ? "Vercel Blob" : "the local file"}: ${imported.values ?? 0} values and ${imported.logLines ?? 0} log lines${imported.users?.length ? ` (${imported.users.join(", ")})` : ""}.`}
      </p>
      <form className="row wrap" style={{ gap: 8, marginBottom: 10, alignItems: "flex-end" }} onSubmit={async (e) => {
        e.preventDefault();
        const ok = await run({ action: "create", username, password, balance, risk, dailyLoss, maxDrawdown, timeframe }, `Account ${username.trim().toLowerCase()} created — trading on ${timeframe || "fahad's timeframe"}.`);
        if (!ok) { setUsername(""); setPassword(""); setBalance(""); setRisk(""); setDailyLoss(""); setMaxDrawdown(""); setTimeframe(""); }
      }}>
        <label className="col small muted" style={{ gap: 3 }}>Username
          <input className="input" placeholder="e.g. account120" aria-label="New account's username" autoComplete="off" value={username} onChange={(e) => setUsername(e.target.value)} style={{ width: 160 }} /></label>
        <label className="col small muted" style={{ gap: 3 }}>Password
          <input className="input" type="password" placeholder="12 or more" aria-label="New account's password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} style={{ width: 150 }} /></label>
        <label className="col small muted" style={{ gap: 3 }}>Balance ($)
          <input className="input" type="number" inputMode="decimal" placeholder="fahad's" aria-label="Starting balance" value={balance} onChange={(e) => setBalance(e.target.value)} style={{ width: 100 }} /></label>
        <label className="col small muted" style={{ gap: 3 }}>Risk / trade (%)
          <input className="input" type="number" inputMode="decimal" placeholder="fahad's" aria-label="Risk per trade percent" value={risk} onChange={(e) => setRisk(e.target.value)} style={{ width: 95 }} /></label>
        <label className="col small muted" style={{ gap: 3 }}>Daily loss (%)
          <input className="input" type="number" inputMode="decimal" placeholder="fahad's" aria-label="Daily loss limit percent" value={dailyLoss} onChange={(e) => setDailyLoss(e.target.value)} style={{ width: 95 }} /></label>
        <label className="col small muted" style={{ gap: 3 }}>Max drawdown (%)
          <input className="input" type="number" inputMode="decimal" placeholder="fahad's" aria-label="Max drawdown percent" value={maxDrawdown} onChange={(e) => setMaxDrawdown(e.target.value)} style={{ width: 110 }} /></label>
        <label className="col small muted" style={{ gap: 3 }}>Timeframe
          <select className="input" aria-label="Timeframe" value={timeframe} onChange={(e) => setTimeframe(e.target.value)} style={{ width: 110 }}>
            <option value="">fahad&apos;s</option>
            {TIMEFRAMES.map((tf) => <option key={tf} value={tf}>{tf} only</option>)}
          </select></label>
        <button className="btn primary" type="submit" disabled={busy || !username.trim() || password.length < 12}>{busy ? <span className="spin" /> : "Create account"}</button>
      </form>
      {!data.accounts.length ? <div className="empty">No accounts yet.</div> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Username</th><th>Created</th><th>Last sign-in</th><th>2-step</th><th /></tr></thead>
            <tbody>
              {data.accounts.map((a) => (
                <tr key={a.username}>
                  <td><strong>{a.username}</strong>{a.username === current && <span className="badge" style={{ marginLeft: 8 }}>trades shown below</span>}</td>
                  <td className="small muted">{a.createdAt ? stamp(a.createdAt) : "—"}</td>
                  <td className="small muted">{a.lastLogin ? stamp(a.lastLogin) : "never"}</td>
                  <td className="small">{data.mfa?.[a.username] ? <span className="up">on</span> : <span className="muted">not set up</span>}</td>
                  <td className="row" style={{ gap: 6, justifyContent: "flex-end" }}>
                    <button className="btn small" disabled={a.username === current} onClick={() => view(a.username)}>Trades</button>
                    <button className="btn small" disabled={busy} onClick={() => {
                      const pw = window.prompt(`New password for ${a.username} (12 or more characters):`);
                      if (pw) void run({ action: "password", username: a.username, password: pw }, `Password of ${a.username} changed.`);
                    }}>Set password</button>
                    {data.mfa?.[a.username] && (
                      <button className="btn small" disabled={busy} onClick={() => {
                        if (window.confirm(`Reset the two-step sign-in of ${a.username} (a lost phone)? The account is signed out everywhere and sets it up again at its next sign-in.`))
                          void run({ action: "reset-mfa", username: a.username }, `Two-step sign-in of ${a.username} reset.`);
                      }}>Reset 2-step</button>
                    )}
                    <button className="btn small danger" disabled={busy} onClick={() => {
                      const typed = window.prompt(`Delete the account ${a.username} and ALL its data (settings, paper account, trades, log)? This cannot be undone. Type the username to confirm:`);
                      if (typed !== null) void run({ action: "delete", username: a.username, confirm: typed }, `Account ${a.username} deleted.`);
                    }}>Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function Ready({ data, picked, setPicked, filter, setFilter, busy, remove, accounts, pickUser }: {
  data: History; picked: Set<number>; setPicked: (s: Set<number>) => void; filter: string; setFilter: (s: string) => void;
  busy: boolean; remove: (ids: number[], what: string) => Promise<void>; accounts: Account[]; pickUser: (who: string) => void;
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
      <Card title={`Closed trades of ${data.user} (${shown.length}${shown.length !== data.trades.length ? ` of ${data.trades.length}` : ""})`} right={
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          {accounts.length > 1 && (
            <select className="select" aria-label="Whose trades" value={data.user} onChange={(e) => pickUser(e.target.value)}>
              {accounts.map((a) => <option key={a.username} value={a.username}>{a.username}</option>)}
            </select>
          )}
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

// ---- per-account settings editor ------------------------------------------

type Ranges = Record<string, [number, number, boolean]>;
interface Meta { risk: Ranges; paper: Ranges; sbt: Ranges; news: Ranges; sources: string[]; timeframes: string[] }
interface USettings {
  source: string; timeframes: string[]; autoTrade: boolean; strategy: string;
  news: { enabled: boolean; impact: string; before_minutes: number; after_minutes: number };
  hours: { enabled: boolean; currencies_from: string; all_from: string; until: string };
  risk: Record<string, number>; paper: Record<string, number>; sbt: Record<string, number | boolean | string>;
}

const LABEL: Record<string, string> = {
  risk_per_trade_pct: "Risk per trade (%)", max_daily_loss_pct: "Daily loss limit (%)", max_drawdown_pct: "Max drawdown (%)",
  min_reward_risk: "Min reward / risk", min_confidence: "Min AI confidence", min_agreeing: "Min agreeing analysts",
  max_open_positions: "Max open trades", cooldown_minutes: "Cooldown (min)", trail_r: "Trailing stop (R)", breakeven_pct: "Break-even (% of the way to TP)",
  starting_balance: "Starting balance ($)", fee_pct: "Fee (%)", slippage_pct: "Slippage (%)", leverage: "Leverage (1:N)",
  before_minutes: "Before news (min)", after_minutes: "After news (min)",
  swing_strength: "Swing strength", stop_buffer_atr: "Stop buffer (ATR)", pd_distance_atr: "PD distance (ATR)",
  max_wait_candles: "Max wait (candles)", min_correction_atr: "Min correction (ATR)", sl_pips: "Stop (pips, 0 = auto)", tp_pips: "Target (pips, 0 = auto)",
  qml_filter: "QML filter (no opposite-QML trade)", two_candle_shift: "Two-candle structure shift", stop_ends_structure: "A stop ends the structure",
  pd_first_test: "Mitigated PD array not traded again (9, 10)", five_waves: "5 waves rule",
  model_order: "Models in order (1 → 10)", next_after_close: "Next model at once after a close", conditions: "Model conditions",
  strict_impulse: "Strict impulse", wick_test: "Wick counts as the test", test_after_leave: "Test only after price leaves the zone",
  touch_entry: "Enter on first touch", require_pd_array: "Require a PD array", validation: "Shared validation",
  sl_far_edge: "Stop beyond the far edge", area_full_wick: "Area to the full wick",
};
function human(k: string): string {
  if (/^model\d/.test(k)) return "Model " + k.slice(5).toUpperCase();
  return k.replace(/_/g, " ").replace(/\b(pd|qml|atr|sl|tp|ai)\b/gi, (m) => m.toUpperCase()).replace(/^./, (c) => c.toUpperCase());
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="col" style={{ gap: 8 }}>
      <h3 style={{ fontSize: 13, textTransform: "uppercase", letterSpacing: 1, color: "var(--muted)", margin: 0 }}>{title}</h3>
      {children}
    </div>
  );
}
function Num({ label, value, range, onCommit, busy }: { label: string; value: number; range: [number, number, boolean]; onCommit: (n: number) => void; busy: boolean }) {
  const [low, high, whole] = range;
  return (
    <label className="col small muted" style={{ gap: 3 }}>{label} <span className="tiny" style={{ opacity: .7 }}>({low}–{high})</span>
      <input className="input" type="number" inputMode="decimal" step={whole ? 1 : "any"} min={low} max={high} defaultValue={value} key={value} disabled={busy} style={{ width: 150 }}
             onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
             onBlur={(e) => { const n = Number(e.target.value); if (e.target.value !== "" && Number.isFinite(n) && n !== value) onCommit(n); else e.target.value = String(value); }} />
    </label>
  );
}
function Toggle({ label, on, onChange, busy }: { label: string; on: boolean; onChange: (v: boolean) => void; busy: boolean }) {
  return (
    <label className="row small" style={{ gap: 8, alignItems: "center" }}>
      <input type="checkbox" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} /> {label}
    </label>
  );
}
function Pick({ label, value, options, onChange, busy }: { label: string; value: string; options: [string, string][]; onChange: (v: string) => void; busy: boolean }) {
  return (
    <label className="col small muted" style={{ gap: 3 }}>{label}
      <select className="input" value={value} disabled={busy} onChange={(e) => onChange(e.target.value)} style={{ width: 160 }}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );
}
function Time({ label, value, onChange, busy }: { label: string; value: string; onChange: (v: string) => void; busy: boolean }) {
  return (
    <label className="col small muted" style={{ gap: 3 }}>{label}
      <input className="input" type="time" value={value} disabled={busy} onChange={(e) => e.target.value && onChange(e.target.value)} style={{ width: 120 }} />
    </label>
  );
}

function SettingsCard({ accounts, current, toast, onLogin }: {
  accounts: Account[]; current: string; toast: (text: string, kind?: "info" | "success" | "error") => void; onLogin: () => void;
}) {
  const [who, setWho] = useState(current);
  const [data, setData] = useState<{ settings: USettings; meta: Meta } | null>(null);
  const [busy, setBusy] = useState(false);
  const url = `${API}/settings?user=${encodeURIComponent(who)}`;
  const load = useCallback(async (user: string) => {
    setData(null);
    const r = await fetch(`${API}/settings?user=${encodeURIComponent(user)}`, { cache: "no-store" }).catch(() => null);
    if (r?.status === 401) { onLogin(); return; }
    if (r?.ok) { const j = await r.json(); setData({ settings: j.settings, meta: j.meta }); }
  }, [onLogin]);
  useEffect(() => { void load(who); }, [who, load]);
  const change = async (group: string, name: string, value: unknown) => {
    setBusy(true);
    try {
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ group, name, value }) });
      const j = await r.json().catch(() => ({}));
      if (r.status === 401) { onLogin(); return; }
      if (j.settings && j.meta) setData({ settings: j.settings, meta: j.meta });
      if (j.error) toast(j.error, "error");
    } catch { toast("The server did not answer; try again.", "error"); }
    setBusy(false);
  };

  const picker = accounts.length > 1 ? (
    <select className="select" value={who} onChange={(e) => setWho(e.target.value)} aria-label="Whose settings to edit">
      {accounts.map((a) => <option key={a.username} value={a.username}>{a.username}</option>)}
    </select>
  ) : null;

  if (!data) return <Card title="Account settings" right={picker}><div className="empty"><span className="spin" /></div></Card>;
  const { settings: s, meta } = data;
  const boolKeys = Object.keys(s.sbt).filter((k) => typeof s.sbt[k] === "boolean");
  return (
    <Card title="Account settings" right={picker}>
      <p className="small muted" style={{ lineHeight: 1.5, marginBottom: 12 }}>
        Change any setting of <strong>{who}</strong>. These are the same settings, with the same limits, as the account&apos;s own
        Settings page; each change is saved at once and the account&apos;s bot uses it on its next look at the market. The starting
        balance applies when the account is reset, not to the balance it already has.
      </p>
      <div className="col" style={{ gap: 18, opacity: busy ? 0.6 : 1 }}>
        <Section title="Risk">
          <div className="row wrap" style={{ gap: 10 }}>
            {Object.entries(meta.risk).map(([k, r]) => (
              <Num key={k} label={LABEL[k] ?? human(k)} value={Number(s.risk[k])} range={r} busy={busy} onCommit={(n) => void change("risk", k, n)} />
            ))}
          </div>
        </Section>

        <Section title="Trading">
          <div className="row wrap" style={{ gap: 14, alignItems: "flex-end" }}>
            <Toggle label="Auto-trade" on={s.autoTrade} busy={busy} onChange={(v) => void change("engine", "autoTrade", v)} />
            <Pick label="Strategy" value={s.strategy} options={[["sbt", "ATM models"], ["qml", "QML model"]]} busy={busy} onChange={(v) => void change("engine", "strategy", v)} />
            <Pick label="Price source" value={s.source} options={meta.sources.map((x) => [x, x.toUpperCase()] as [string, string])} busy={busy} onChange={(v) => void change("market", "source", v)} />
            <Num label={LABEL.starting_balance} value={Number(s.paper.starting_balance)} range={meta.paper.starting_balance} busy={busy} onCommit={(n) => void change("paper", "starting_balance", n)} />
            <Num label={LABEL.leverage} value={Number(s.paper.leverage)} range={meta.paper.leverage} busy={busy} onCommit={(n) => void change("paper", "leverage", n)} />
          </div>
          <div className="col small muted" style={{ gap: 6, marginTop: 10 }}>
            <span>Bot timeframes <span className="tiny" style={{ opacity: .7 }}>(none ticked: each browser&apos;s chosen timeframe)</span></span>
            <div className="row wrap" style={{ gap: 12 }}>
              {meta.timeframes.map((tf) => {
                const on = s.timeframes.includes(tf);
                return (
                  <label key={tf} className="row small" style={{ gap: 6, alignItems: "center" }}>
                    <input type="checkbox" checked={on} disabled={busy} onChange={() => void change("market", "timeframes", on ? s.timeframes.filter((x) => x !== tf) : [...s.timeframes, tf])} /> {tf}
                  </label>
                );
              })}
            </div>
          </div>
        </Section>

        <Section title="No trades around news">
          <div className="row wrap" style={{ gap: 14, alignItems: "flex-end" }}>
            <Toggle label="On" on={s.news.enabled} busy={busy} onChange={(v) => void change("news", "enabled", v)} />
            <Pick label="Impact" value={s.news.impact} options={[["medium", "Medium & high"], ["high", "High only"]]} busy={busy} onChange={(v) => void change("news", "impact", v)} />
            <Num label={LABEL.before_minutes} value={s.news.before_minutes} range={meta.news.before_minutes} busy={busy} onCommit={(n) => void change("news", "before_minutes", n)} />
            <Num label={LABEL.after_minutes} value={s.news.after_minutes} range={meta.news.after_minutes} busy={busy} onCommit={(n) => void change("news", "after_minutes", n)} />
          </div>
        </Section>

        <Section title="Trading hours (Pakistan time)">
          <div className="row wrap" style={{ gap: 14, alignItems: "flex-end" }}>
            <Toggle label="On" on={s.hours.enabled} busy={busy} onChange={(v) => void change("hours", "enabled", v)} />
            <Time label="Currencies from" value={s.hours.currencies_from} busy={busy} onChange={(v) => void change("hours", "currencies_from", v)} />
            <Time label="All markets from" value={s.hours.all_from} busy={busy} onChange={(v) => void change("hours", "all_from", v)} />
            <Time label="Until" value={s.hours.until} busy={busy} onChange={(v) => void change("hours", "until", v)} />
          </div>
        </Section>

        <details>
          <summary className="small" style={{ cursor: "pointer", color: "var(--muted)" }}>Strategy rules (advanced)</summary>
          <div className="col" style={{ gap: 14, marginTop: 12 }}>
            <div className="row wrap" style={{ gap: 10 }}>
              {Object.entries(meta.sbt).map(([k, r]) => (
                <Num key={k} label={LABEL[k] ?? human(k)} value={Number(s.sbt[k])} range={r} busy={busy} onCommit={(n) => void change("sbt", k, n)} />
              ))}
              <Pick label="Zone" value={String(s.sbt.zone)} options={[["body", "Low to body"], ["wick", "Whole candle"]]} busy={busy} onChange={(v) => void change("sbt", "zone", v)} />
            </div>
            <div className="row wrap" style={{ gap: "8px 20px" }}>
              {boolKeys.map((k) => <Toggle key={k} label={LABEL[k] ?? human(k)} on={Boolean(s.sbt[k])} busy={busy} onChange={(v) => void change("sbt", k, v)} />)}
            </div>
          </div>
        </details>
      </div>
    </Card>
  );
}
