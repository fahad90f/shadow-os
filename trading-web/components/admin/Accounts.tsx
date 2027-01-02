"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// The accounts: there is no sign-up, the admin makes every one here, sets its
// password, resets its second sign-in step, and deletes it. A manager only
// makes new ones; the managers themselves are under it, for the admin.
import { useEffect, useState } from "react";
import { stamp } from "@/lib/format";
import { TIMEFRAMES } from "@/lib/market/types";
import type { Staff } from "@/lib/powers";
import { Managers } from "./Managers";
import { Ask, callAdmin, Dialog, Empty, Panel, RowMenu, type AdminAccount, type Question, type Say } from "./parts";
import { status } from "./Overview";

const OWNER = "fahad"; // new accounts are a copy of it (app/api/admin/accounts)
const MIN_PASSWORD = 12;
const DATABASE: Record<string, string> = { postgres: "PostgreSQL on this server", supabase: "Supabase", blob: "Vercel Blob" };

export function Accounts({ me, accounts, now, expired, changed, openTrades, openSettings, toast }: {
  me: Staff; accounts: AdminAccount[]; now: number; expired: () => void; changed: () => void;
  openTrades: (who: string) => void; openSettings: (who: string) => void; toast: Say;
}) {
  const [creating, setCreating] = useState(false);
  const [ask, setAsk] = useState<Question | null>(null);
  const [about, setAbout] = useState("");
  useEffect(() => {
    if (me.admin) void callAdmin("accounts").then((a) => {
      if (a.status === 401) return expired();
      if (!a.ok) return;
      const from = a.body.imported as { state?: string; from?: string; values?: number; logLines?: number; users?: string[] } | null;
      const kind = String(a.body.database);
      setAbout(`Stored in ${DATABASE[kind] ?? kind}.${from?.state === "done" && from.from && from.from !== "none"
        ? ` Imported from ${from.from === "vercel-blob" ? "Vercel Blob" : "the local file"}: ${from.values ?? 0} values and ${from.logLines ?? 0} log lines.` : ""}`);
    });
  }, [expired, me.admin]);

  const act = async (body: Record<string, string>, done: string): Promise<string> => {
    const a = await callAdmin("accounts", body);
    if (a.status === 401) { expired(); return "Sign in again."; }
    if (a.error) return a.error;
    toast(done, "success");
    changed();
    return "";
  };
  const menu = (a: AdminAccount) => [
    { label: "Trade history", run: () => openTrades(a.username) },
    { label: "Settings", run: () => openSettings(a.username) },
    { label: "Set a new password", run: () => setAsk({
      title: `New password for ${a.username}`, text: "The account is signed out everywhere and signs in with the new password.", yes: "Set password",
      input: { label: "New password", type: "password", min: MIN_PASSWORD, hint: `At least ${MIN_PASSWORD} characters.` },
      run: (password) => act({ action: "password", username: a.username, password }, `The password of ${a.username} was changed.`),
    }) },
    ...(a.mfa ? [{ label: "Reset two-step sign-in", run: () => setAsk({
      title: `Reset two-step sign-in of ${a.username}?`, text: "For a lost phone. The account is signed out everywhere and sets the second step up again at its next sign-in.", yes: "Reset",
      run: () => act({ action: "reset-mfa", username: a.username }, `The two-step sign-in of ${a.username} was reset.`),
    }) }] : []),
    { label: "Delete account", danger: true, run: () => setAsk({
      title: `Delete ${a.username}?`, text: "The account and all its data go: settings, paper account, trades and log. This cannot be undone.", yes: "Delete account", danger: true, typed: a.username,
      run: (typed) => act({ action: "delete", username: a.username, confirm: typed }, `The account ${a.username} was deleted.`),
    }) },
  ];

  return (
    <>
      <Panel flush title="Accounts" sub={`Every account is made here; there is no sign-up. ${about}`}
             right={<button type="button" className="adm-btn primary" onClick={() => setCreating(true)}>New account</button>}>
        {!accounts.length ? <Empty title="No accounts yet">Make the first one with New account.</Empty> : (
          <div className="adm-scroll">
            <table className="adm-table">
              <thead><tr><th>Account</th><th>Status</th><th>Timeframes</th><th className="num">Risk per trade</th><th>Two-step sign-in</th><th>Last sign-in</th><th>Created</th><th /></tr></thead>
              <tbody>
                {accounts.map((a) => {
                  const s = status(a, now);
                  return (
                    <tr key={a.username}>
                      <td data-label="Account"><strong>{a.username}</strong></td>
                      <td data-label="Status"><span className={`adm-status ${s.kind}`}>{s.text}</span></td>
                      <td data-label="Timeframes">{a.timeframes.join(", ") || "any"}</td>
                      <td data-label="Risk per trade" className="num">{a.riskFixed ? `$${a.riskFixed}` : `${a.riskPct} %`}</td>
                      <td data-label="Two-step sign-in">{a.mfa ? "On" : <span className="dim">Not set up</span>}</td>
                      <td data-label="Last sign-in" className="dim">{a.lastLogin ? stamp(a.lastLogin) : "Never"}</td>
                      <td data-label="Created" className="dim">{a.createdAt ? stamp(a.createdAt) : "—"}</td>
                      <td className="end">{me.admin && <RowMenu label={`Actions for ${a.username}`} items={menu(a)} />}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      {me.admin && <Managers expired={expired} toast={toast} />}
      {creating && <NewAccount act={act} onClose={() => setCreating(false)} />}
      {ask && <Ask q={ask} onClose={() => setAsk(null)} />}
    </>
  );
}

function NewAccount({ act, onClose }: { act: (body: Record<string, string>, done: string) => Promise<string>; onClose: () => void }) {
  const [f, setF] = useState({ username: "", password: "", balance: "", risk: "", dailyLoss: "", maxDrawdown: "", timeframe: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (name: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [name]: e.target.value });
  const number = (name: "balance" | "risk" | "dailyLoss" | "maxDrawdown", label: string) => (
    <label className="adm-field"><span>{label}</span>
      <input className="adm-input" type="number" inputMode="decimal" step="any" placeholder={`As ${OWNER}`} value={f[name]} onChange={set(name)} /></label>
  );
  const ready = f.username.trim() && f.password.length >= MIN_PASSWORD;
  return (
    <Dialog title="New account" sub={`A copy of ${OWNER}: the same markets, prices and strategy rules, trading at once.`} onClose={onClose}>
      <form className="adm-form" onSubmit={async (e) => {
        e.preventDefault();
        if (!ready || busy) return;
        setBusy(true);
        const wrong = await act({ action: "create", ...f }, `The account ${f.username.trim().toLowerCase()} is made and trading.`);
        setBusy(false);
        if (wrong) setError(wrong); else onClose();
      }}>
        <div className="adm-fields">
          <label className="adm-field"><span>Username</span><input className="adm-input" autoFocus autoComplete="off" value={f.username} onChange={set("username")} /></label>
          <label className="adm-field"><span>Password</span><input className="adm-input" type="password" autoComplete="new-password" value={f.password} onChange={set("password")} />
            <small>At least {MIN_PASSWORD} characters.</small></label>
        </div>
        <p className="adm-field-name">Different from {OWNER} (optional)</p>
        <div className="adm-fields">
          {number("balance", "Starting balance ($)")}
          {number("risk", "Risk per trade (%)")}
          {number("dailyLoss", "Daily loss limit (%)")}
          {number("maxDrawdown", "Max drawdown (%)")}
          <label className="adm-field"><span>Timeframe</span>
            <select className="adm-input" value={f.timeframe} onChange={set("timeframe")}>
              <option value="">As {OWNER}</option>
              {TIMEFRAMES.map((t) => <option key={t} value={t}>{t} only</option>)}
            </select></label>
        </div>
        {error && <p className="adm-error" role="alert">{error}</p>}
        <div className="adm-actions">
          <button type="button" className="adm-btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="adm-btn primary" disabled={!ready || busy}>{busy ? <span className="spin" /> : "Create account"}</button>
        </div>
      </form>
    </Dialog>
  );
}
