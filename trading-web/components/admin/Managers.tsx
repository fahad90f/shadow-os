"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// The managers: people the admin lets in to do a few things here and nothing
// else (lib/managers.ts), with what each may do and what they did.
import { useCallback, useEffect, useState } from "react";
import { stamp } from "@/lib/format";
import type { ManagerAct, ManagerView } from "@/lib/managers";
import { POWER_ABOUT, POWER_NAME, POWERS, USUAL_POWERS, type Power } from "@/lib/powers";
import { Ask, callAdmin, Dialog, Empty, Panel, RowMenu, type Question, type Say } from "./parts";

const MIN_PASSWORD = 12;

export function Managers({ expired, toast }: { expired: () => void; toast: Say }) {
  const [data, setData] = useState<{ managers: ManagerView[]; acts: ManagerAct[] } | null>(null);
  const [error, setError] = useState("");
  const [form, setForm] = useState<ManagerView | "new" | null>(null);
  const [ask, setAsk] = useState<Question | null>(null);
  const call = useCallback(async (body?: Record<string, unknown>): Promise<string> => {
    const a = await callAdmin("managers", body);
    if (a.status === 401) { expired(); return "Sign in again."; }
    if (Array.isArray(a.body.managers)) setData({ managers: a.body.managers as ManagerView[], acts: a.body.acts as ManagerAct[] });
    return a.error;
  }, [expired]);
  useEffect(() => { void call().then(setError); }, [call]);
  const act = async (body: Record<string, unknown>, done: string) => {
    const wrong = await call(body);
    if (!wrong) toast(done, "success");
    return wrong;
  };
  const menu = (m: ManagerView) => [
    { label: "Change what they may do", run: () => setForm(m) },
    { label: "Set a new password", run: () => setAsk({
      title: `New password for ${m.username}`, text: "The manager is signed out everywhere and signs in with the new password.", yes: "Set password",
      input: { label: "New password", type: "password", min: MIN_PASSWORD, hint: `At least ${MIN_PASSWORD} characters.` },
      run: (password) => act({ action: "password", username: m.username, password }, `The password of ${m.username} was changed.`),
    }) },
    ...(m.mfa ? [{ label: "Reset two-step sign-in", run: () => setAsk({
      title: `Reset two-step sign-in of ${m.username}?`, text: "For a lost phone. The manager is signed out everywhere and sets the second step up again at the next sign-in.", yes: "Reset",
      run: () => act({ action: "reset-mfa", username: m.username }, `The two-step sign-in of ${m.username} was reset.`),
    }) }] : []),
    m.isAdmin
      ? { label: "Take away co-admin", danger: true, run: () => setAsk({
          title: `Take co-admin away from ${m.username}?`, text: "It goes back to only what is ticked below (May do). It keeps its password and its sign-in; nothing it already did is undone.", yes: "Take it away", danger: true,
          run: () => act({ action: "admin", username: m.username, admin: false }, `${m.username} is a manager again, not a co-admin.`),
        }) }
      : { label: "Make co-admin", run: () => setAsk({
          title: `Make ${m.username} a co-admin?`, text: "It may then do everything you can here: the VPS and its key, every account's password, deleting, trade history, other managers — the ticks below stop mattering. It signs in with its own password and authenticator, never yours. What it changes is written down by its name below, the same as a manager's; a few things were never written down for anyone, even you (deleting an account, managing other managers, a VPS command).", yes: "Make co-admin",
          run: () => act({ action: "admin", username: m.username, admin: true }, `${m.username} is a co-admin now.`),
        }) },
    { label: "Remove manager", danger: true, run: () => setAsk({
      title: `Remove ${m.username}?`, text: "The manager is signed out at once and cannot sign in any more. The trading accounts are not touched.", yes: "Remove manager", danger: true,
      run: () => act({ action: "remove", username: m.username }, `The manager ${m.username} was removed.`),
    }) },
  ];
  return (
    <>
      <Panel flush title="Managers" sub="People who sign in to this dashboard with a password of their own and may do only what you tick."
             right={<button type="button" className="adm-btn primary" onClick={() => setForm("new")}>New manager</button>}>
        {error ? <Empty title="The managers could not be read">{error}</Empty> : !data ? <div className="adm-empty"><span className="spin" /></div>
          : !data.managers.length ? <Empty title="No managers yet">Make one with New manager.</Empty> : (
            <div className="adm-scroll">
              <table className="adm-table">
                <thead><tr><th>Manager</th><th>May do</th><th>Two-step sign-in</th><th>Last sign-in</th><th /></tr></thead>
                <tbody>
                  {data.managers.map((m) => (
                    <tr key={m.username}>
                      <td data-label="Manager"><strong>{m.username}</strong>{m.isAdmin && <span className="adm-chip gold" style={{ marginLeft: 8 }}>Co-admin</span>}</td>
                      <td data-label="May do">{m.isAdmin ? <span className="dim">Everything</span> : <span className="adm-chips">{m.can.map((p) => <span key={p} className="adm-chip">{POWER_NAME[p]}</span>)}</span>}</td>
                      <td data-label="Two-step sign-in">{m.mfa ? "On" : <span className="dim">Not set up</span>}</td>
                      <td data-label="Last sign-in" className="dim">{m.lastLogin ? stamp(m.lastLogin) : "Never"}</td>
                      <td className="end"><RowMenu label={`Actions for ${m.username}`} items={menu(m)} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </Panel>
      {data && data.acts.length > 0 && (
        <Panel flush title="What managers did" sub={`The last ${data.acts.length}, the newest first.`}>
          <div className="adm-scroll adm-acts">
            <table className="adm-table dense">
              <thead><tr><th>Time</th><th>What</th></tr></thead>
              <tbody>{data.acts.map((a, i) => <tr key={`${a.time}${i}`}><td data-label="Time" className="dim">{stamp(a.time)}</td><td data-label="What">{a.text}</td></tr>)}</tbody>
            </table>
          </div>
        </Panel>
      )}
      {form && <ManagerForm of={form === "new" ? null : form} act={act} onClose={() => setForm(null)} />}
      {ask && <Ask q={ask} onClose={() => setAsk(null)} />}
    </>
  );
}

// A new manager, or what one may do.
function ManagerForm({ of, act, onClose }: { of: ManagerView | null; act: (body: Record<string, unknown>, done: string) => Promise<string>; onClose: () => void }) {
  const [username, setUsername] = useState(of?.username ?? "");
  const [password, setPassword] = useState("");
  const [can, setCan] = useState<Power[]>(of?.can ?? USUAL_POWERS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ready = can.length > 0 && (of !== null || (username.trim() && password.length >= MIN_PASSWORD));
  const name = username.trim().toLowerCase();
  return (
    <Dialog title={of ? `What ${of.username} may do` : "New manager"} sub={of ? "It counts at once, also where the manager is signed in now." : "Give this username and password to the person yourself. They set up their own authenticator app at the first sign-in."} onClose={onClose}>
      <form className="adm-form" onSubmit={async (e) => {
        e.preventDefault();
        if (!ready || busy) return;
        setBusy(true);
        const wrong = await act(of ? { action: "powers", username, can } : { action: "create", username, password, can }, of ? `What ${name} may do was changed.` : `The manager ${name} can sign in now.`);
        setBusy(false);
        if (wrong) setError(wrong); else onClose();
      }}>
        {!of && (
          <div className="adm-fields">
            <label className="adm-field"><span>Username</span><input className="adm-input" autoFocus autoComplete="off" value={username} onChange={(e) => setUsername(e.target.value)} /></label>
            <label className="adm-field"><span>Password</span><input className="adm-input" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
              <small>At least {MIN_PASSWORD} characters. Not the admin password.</small></label>
          </div>
        )}
        <fieldset className="adm-ticks">
          <legend className="adm-field-name">May do</legend>
          {POWERS.map((p) => (
            <label key={p}>
              <input type="checkbox" className="adm-check" checked={can.includes(p)} onChange={() => setCan(can.includes(p) ? can.filter((x) => x !== p) : [...can, p])} />
              <span><b>{POWER_NAME[p]}</b><small>{POWER_ABOUT[p]}</small></span>
            </label>
          ))}
        </fieldset>
        <p className="adm-text small">Everything else stays yours: passwords, deleting, trade history, stops, strategy, the VPS and its key, and Discord. (A manager can be made a co-admin instead, with everything: Make co-admin, in its own menu.)</p>
        {error && <p className="adm-error" role="alert">{error}</p>}
        <div className="adm-actions">
          <button type="button" className="adm-btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="adm-btn primary" disabled={!ready || busy}>{busy ? <span className="spin" /> : of ? "Save" : "Create manager"}</button>
        </div>
      </form>
    </Dialog>
  );
}
