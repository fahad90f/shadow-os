"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// MetaTrader 5 on the Windows VPS (lib/mt5host.ts): connecting the VPS, each
// account's MT5 login, how its MT5 stands, and how it trades there.
import { useCallback, useEffect, useState } from "react";
import { BASE_PATH } from "@/lib/base";
import { stamp } from "@/lib/format";
import { BROKERS, brokerById, brokerOfLink, brokerOfServer } from "@/lib/mt5brokers";
import type { Mt5Account, Mt5Settings, Mt5View } from "@/lib/mt5host";
import { Switch } from "../ui";
import { Line, PickLine, SwitchLine } from "./lines";
import { Ask, callAdmin, Dialog, Empty, Metric, Panel, RowMenu, Side, tone, type Question, type Say } from "./parts";

const POLL_MS = 4000;
type Run = (body?: Record<string, unknown>) => Promise<{ error: string; key?: string }>;

const money = (v: number, currency: string) => `${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${currency ? ` ${currency}` : ""}`;
const LIGHT: Record<Mt5Account["health"], string> = { none: "off", waiting: "off", working: "", running: "ok", problem: "bad" };

export function Mt5Host({ expired, toast }: { expired: () => void; toast: Say }) {
  const [v, setV] = useState<Mt5View | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState("");
  const [ask, setAsk] = useState<Question | null>(null);
  const [open, setOpen] = useState<{ what: "login" | "settings" | "details"; user: string } | null>(null);

  const run: Run = useCallback(async (body) => {
    if (body) setBusy(true);
    const a = await callAdmin("mt5", body);
    if (body) setBusy(false);
    if (a.status === 401) { expired(); return { error: a.error }; }
    if (a.body.mt5) setV(a.body.mt5 as Mt5View);
    return { error: a.error, key: a.body.key as string | undefined };
  }, [expired]);
  useEffect(() => {
    void run().then((a) => setError(a.error));
    const timer = setInterval(() => { if (document.visibilityState === "visible") void run(); }, POLL_MS);
    return () => clearInterval(timer);
  }, [run]);

  const save = async (user: string, name: string, value: unknown, done = "Saved.") => {
    const { error: wrong } = await run({ action: "change", user, name, value });
    toast(wrong || done, wrong ? "error" : "success");
  };
  const connect = async () => {
    const made = await run({ action: "key" });
    if (made.key) setKey(made.key); else toast(made.error, "error");
  };
  const trading = (a: Mt5Account, on: boolean) => {
    if (!on) return void save(a.user, "trading", false, `${a.user}: no new trades. Open ones are still looked after.`);
    setAsk({
      title: `Trade ${a.user} on MT5?`, yes: "Switch on",
      text: <>Every new trade of {a.user} is placed on MT5 account <b>{a.login}</b>{a.status?.kind ? <> (<b>{a.status.kind === "real" ? "real money" : a.status.kind}</b>)</> : null}, {sizeText(a.settings)}. Trades that are open now are not copied.</>,
      run: async () => (await run({ action: "change", user: a.user, name: "trading", value: true })).error,
    });
  };
  if (!v) return error ? <p className="adm-error" role="alert">{error}</p> : <Panel><div className="adm-empty"><span className="spin" /></div></Panel>;

  const h = v.host, m = h.machine;
  const running = v.accounts.filter((a) => a.health === "running").length, logins = v.accounts.filter((a) => a.login).length;
  const menu = (a: Mt5Account) => a.login ? [
    { label: "Details", run: () => setOpen({ what: "details", user: a.user }) },
    { label: "Trade settings", run: () => setOpen({ what: "settings", user: a.user }) },
    { label: "Change MT5 login", run: () => setOpen({ what: "login", user: a.user }) },
    { label: "Restart MT5", run: () => void save(a.user, "restart", true, `${a.user}: its MT5 is started again.`) },
    { label: "Remove from VPS", danger: true, run: () => setAsk({
      title: `Remove ${a.user}'s MT5?`, text: "Its MetaTrader 5 is closed and taken off the VPS, and the login is forgotten here. Trades that are open stay at the broker with their stop loss and take profit, but nothing moves or closes them any more.",
      yes: "Remove", danger: true, run: async () => (await run({ action: "remove", user: a.user })).error,
    }) },
  ] : [{ label: "Add MT5 login", run: () => setOpen({ what: "login", user: a.user }) }];
  const at = open && v.accounts.find((a) => a.user === open.user);
  return (
    <>
      {!v.ready && <p className="adm-error" role="alert">MT5 passwords cannot be kept yet: SESSION_SECRET is not set on the server.</p>}
      <Panel title="Windows VPS" flush={h.set && !!m}
             sub={!h.set ? "Not connected" : h.online ? `Connected${m ? `: ${m.name}, ${m.os}` : ""}` : h.lastSeen ? `Not answering since ${stamp(h.lastSeen)}` : "Waiting for the VPS: run the setup on it"}
             right={h.set && (
               <>
                 <button type="button" className="adm-btn" disabled={busy} onClick={() => setAsk({ title: "Make a new key?", text: "The VPS keeps its MetaTraders, but gets no new alerts until you run the setup on it again with the new key.", yes: "New key", run: async () => { await connect(); return ""; } })}>New key</button>
                 <button type="button" className="adm-btn" disabled={busy} onClick={() => setAsk({ title: "Disconnect the VPS?", text: "Its key stops working: no new trades are placed there. The MetaTraders go on looking after their open trades until you uninstall them on the VPS.", yes: "Disconnect", danger: true, run: async () => (await run({ action: "revoke" })).error })}>Disconnect</button>
               </>
             )}>
        {!h.set ? (
          <div className="adm-form">
            <p className="adm-text">Your VPS runs a MetaTrader 5 of its own for every account, with the trading program already in it. Connect the VPS once; after that you only enter an account&apos;s MT5 login here.</p>
            <div><button type="button" className="adm-btn primary" disabled={busy || !v.ready} onClick={() => void connect()}>{busy ? <span className="spin" /> : "Connect the VPS"}</button></div>
          </div>
        ) : m && (
          <div className="adm-metrics four">
            <Metric label="MetaTraders running" value={`${running} of ${logins}`} sub={h.online ? "Up to date" : "As last seen"} />
            <Metric label="Memory free" value={`${(m.freeRamMb / 1024).toFixed(1)} GB`} sub={`of ${(m.ramMb / 1024).toFixed(0)} GB`} tone={m.freeRamMb < 700 ? "down" : ""} />
            <Metric label="Processor" value={`${m.cpuPct} %`} sub={`${m.cpus} ${m.cpus === 1 ? "core" : "cores"}`} tone={m.cpuPct > 90 ? "down" : ""} />
            <Metric label="Disk free" value={`${m.freeDiskGb} GB`} tone={m.freeDiskGb < 3 ? "down" : ""} />
          </div>
        )}
      </Panel>
      {h.set && h.online && h.version !== h.latest && <p className="adm-error" role="alert">The program on the VPS is version {h.version}; the newest is {h.latest}. Run the setup command on the VPS again.</p>}
      <Panel flush title="Accounts" sub="Each account trades in a MetaTrader 5 of its own on the VPS">
        {!v.accounts.length ? <Empty title="No accounts yet" /> : (
          <div className="adm-scroll">
            <table className="adm-table">
              <thead><tr><th>Account</th><th>MT5 account</th><th>Status</th><th className="num">Balance</th><th className="num">Open trades</th><th>New trades</th><th /></tr></thead>
              <tbody>
                {v.accounts.map((a) => (
                  <tr key={a.user}>
                    <td data-label="Account"><strong>{a.user}</strong></td>
                    <td data-label="MT5 account">{a.login ? <>{a.login}<small className="adm-under dim">{a.server}{a.status?.kind === "demo" ? ", demo" : ""}</small></> : <button type="button" className="adm-link" disabled={!v.ready} onClick={() => setOpen({ what: "login", user: a.user })}>Add MT5 login</button>}</td>
                    <td data-label="Status" className="why"><span className={`adm-status ${LIGHT[a.health]}`}>{a.text}</span></td>
                    <td data-label="Balance" className="num">{a.status?.currency ? <>{money(a.status.balance, a.status.currency)}<small className={`adm-under ${tone(a.status.equity - a.status.balance) || "dim"}`}>Equity {money(a.status.equity, "")}</small></> : <span className="dim">—</span>}</td>
                    <td data-label="Open trades" className="num">{a.status?.positions.length ? <button type="button" className="adm-name" onClick={() => setOpen({ what: "details", user: a.user })}>{a.status.positions.length}</button> : <span className="dim">{a.login ? 0 : "—"}</span>}</td>
                    <td data-label="New trades">{a.login ? <Switch label={`New trades of ${a.user}`} checked={a.trading} disabled={busy} onChange={(on) => trading(a, on)} /> : <span className="dim">—</span>}</td>
                    <td className="end"><RowMenu label={`Actions for ${a.user}`} items={menu(a)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      {key && <Connect secret={key} toast={toast} onClose={() => setKey("")} />}
      {at && open.what === "login" && <LoginForm a={at} run={run} onClose={() => setOpen(null)} done={() => toast(h.online ? `${at.user}: its MetaTrader 5 is being made on the VPS.` : "Saved.", "success")} />}
      {at && open.what === "settings" && <TradeSettings a={at} busy={busy} save={(name, value) => void save(at.user, name, value)} onClose={() => setOpen(null)} />}
      {at && open.what === "details" && <Details a={at} onClose={() => setOpen(null)} />}
      {ask && <Ask q={ask} onClose={() => setAsk(null)} />}
    </>
  );
}

const sizeText = (s: Mt5Settings) => s.sizeBy === "risk" ? `sized to lose ${s.riskPct} % of its equity at the stop` : s.sizeBy === "fixed" ? `${s.fixedLots} lots each` : `the website's size times ${s.multiplier}`;

function Copy({ label, text, secret, toast }: { label: string; text: string; secret?: boolean; toast: Say }) {
  return (
    <label className="adm-field"><span>{label}</span>
      <span className="adm-copy">
        <input className="adm-input" readOnly type={secret ? "password" : "text"} value={text} onFocus={(e) => e.target.select()} />
        <button type="button" className="adm-btn" onClick={() => void navigator.clipboard.writeText(text).then(() => toast("Copied.", "success"), () => toast("It could not be copied: select it and press Ctrl+C.", "error"))}>Copy</button>
      </span></label>
  );
}

function Connect({ secret, toast, onClose }: { secret: string; toast: Say; onClose: () => void }) {
  return (
    <Dialog wide title="Connect the VPS" sub="Do this once, on the VPS itself" onClose={onClose}>
      <ol className="adm-steps">
        <li>Open the VPS with Remote Desktop. Right-click the Start button and choose <b>Windows PowerShell (Admin)</b> or <b>Terminal (Admin)</b>.</li>
        <li>Copy this command, paste it there with a right-click, and press Enter.
          <Copy label="Command" text={`irm ${window.location.origin}${BASE_PATH}/api/mt5host | iex`} toast={toast} /></li>
        <li>When it asks for the key, paste this one. It is shown only now; whoever has it can read your MT5 logins, so give it to nobody.
          <Copy label="Key" text={secret} secret toast={toast} /></li>
        <li>Wait until it says <b>Done</b> (it installs MetaTrader 5, a few minutes). Then add each account&apos;s MT5 login on this page.</li>
      </ol>
      <div className="adm-actions"><button type="button" className="adm-btn primary" onClick={onClose}>I have pasted the key</button></div>
    </Dialog>
  );
}

const OTHER = "other"; // a broker, or a server, that is not in the list

function LoginForm({ a, run, done, onClose }: { a: Mt5Account; run: Run; done: () => void; onClose: () => void }) {
  const [f, setF] = useState({ login: a.login, server: a.server, password: "", installer: a.installer });
  const [broker, setBroker] = useState(() => !a.login ? "" : ((brokerOfServer(a.server) ?? brokerOfLink(a.installer))?.id ?? OTHER));
  const known = brokerById(broker);
  const [typed, setTyped] = useState(!!known && !known.servers.includes(a.server)); // a server that is not in the list
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (name: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [name]: e.target.value });
  const same = !!a.login && f.login.trim() === a.login && f.server.trim() === a.server;
  // Another broker: what belongs to the one before goes.
  const pick = (id: string) => {
    const b = brokerById(id);
    setBroker(id);
    setTyped(false);
    setError("");
    setF({ ...f, server: b ? (b.servers.includes(f.server) ? f.server : "") : (known ? "" : f.server), installer: b?.link ?? (known ? "" : f.installer) });
  };
  return (
    <Dialog title={a.login ? `MT5 login of ${a.user}` : `Add MT5 for ${a.user}`} sub="A demo account first, until you have seen it trade" onClose={onClose}>
      <form className="adm-form" onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        const { error: wrong } = await run({ action: "login", user: a.user, ...f, installer: known?.link ?? f.installer });
        setBusy(false);
        if (wrong) setError(wrong); else { done(); onClose(); }
      }}>
        <div className="adm-fields">
          <label className="adm-field"><span>Broker</span>
            <select className="adm-input" autoFocus value={broker} onChange={(e) => pick(e.target.value)}>
              {!broker && <option value="">Choose the broker</option>}
              {BROKERS.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              <option value={OTHER}>Another broker</option>
            </select></label>
          <label className="adm-field"><span>Server</span>
            {known && !typed
              ? <select className="adm-input" value={f.server} onChange={(e) => { if (e.target.value === OTHER) { setTyped(true); setF({ ...f, server: "" }); } else setF({ ...f, server: e.target.value }); }}>
                  {!f.server && <option value="">Choose the server</option>}
                  {known.servers.map((s) => <option key={s} value={s}>{s}</option>)}
                  <option value={OTHER}>Another server…</option>
                </select>
              : <input className="adm-input" autoComplete="off" spellCheck={false} disabled={!broker} placeholder={known ? known.servers[0] : broker ? "Exness-MT5Trial7" : ""} value={f.server} onChange={set("server")} />}
            <small>As in the broker&apos;s e-mail with the login.</small></label>
        </div>
        <div className="adm-fields">
          <label className="adm-field"><span>MT5 login</span><input className="adm-input" inputMode="numeric" autoComplete="off" placeholder="50123456" value={f.login} onChange={set("login")} /></label>
          <label className="adm-field"><span>Password</span><input className="adm-input" type="password" autoComplete="new-password" placeholder={same ? "Unchanged" : ""} value={f.password} onChange={set("password")} />
            <small>The main password, not the investor one.</small></label>
        </div>
        {broker === OTHER && <label className="adm-field"><span>Broker&apos;s MT5 download link</span><input className="adm-input" autoComplete="off" spellCheck={false} placeholder="https://download.mql5.com/cdn/web/…/mt5/…setup.exe" value={f.installer} onChange={set("installer")} />
          <small>On the broker&apos;s website, copy the link of its MT5 for Windows. Without it MT5 does not know most brokers&apos; servers.</small></label>}
        {error && <p className="adm-error" role="alert">{error}</p>}
        <div className="adm-actions">
          <button type="button" className="adm-btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="adm-btn primary" disabled={busy || !broker || !f.login.trim() || !f.server.trim() || (!same && !f.password)}>{busy ? <span className="spin" /> : "Save"}</button>
        </div>
      </form>
    </Dialog>
  );
}

function NumberLine({ name, hint, unit, value, busy, save }: { name: string; hint?: string; unit: string; value: number; busy: boolean; save: (v: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const done = () => { if (text.trim() && Number(text) !== value) save(Number(text)); else setText(String(value)); };
  return (
    <Line name={name} hint={hint}>
      <span className="adm-inline"><input className="adm-input" type="number" inputMode="decimal" step="any" aria-label={name} value={text} disabled={busy} onChange={(e) => setText(e.target.value)} onBlur={done} onKeyDown={(e) => { if (e.key === "Enter") done(); }} /><span className="unit">{unit}</span></span>
    </Line>
  );
}

function TextLine({ name, hint, place, value, busy, save }: { name: string; hint: string; place: string; value: string; busy: boolean; save: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const done = () => { if (text.trim() !== value) save(text.trim()); };
  return <Line name={name} hint={hint}><input className="adm-input" aria-label={name} placeholder={place} spellCheck={false} value={text} disabled={busy} onChange={(e) => setText(e.target.value)} onBlur={done} onKeyDown={(e) => { if (e.key === "Enter") done(); }} /></Line>;
}

function TradeSettings({ a, busy, save, onClose }: { a: Mt5Account; busy: boolean; save: (name: keyof Mt5Settings, value: unknown) => void; onClose: () => void }) {
  const s = a.settings;
  return (
    <Dialog wide title={`How ${a.user} trades on MT5`} sub="A change makes the account's program anew: its MT5 restarts within a minute. The broker keeps the stops meanwhile." onClose={onClose}>
      <div>
        <PickLine name="Trade size" value={s.sizeBy} busy={busy} save={(v) => save("sizeBy", v)}
                  options={[["risk", "Risk % of this MT5 account"], ["fixed", "Fixed lots"], ["site", "The website's size"]]} />
        {s.sizeBy === "risk" && <NumberLine name="Risk per trade" hint="What a trade loses of this MT5 account's equity when its stop loss is hit." unit="%" value={s.riskPct} busy={busy} save={(v) => save("riskPct", v)} />}
        {s.sizeBy === "fixed" && <NumberLine name="Lots" unit="lots" value={s.fixedLots} busy={busy} save={(v) => save("fixedLots", v)} />}
        {s.sizeBy === "site" && <NumberLine name="Multiplier" hint="1: the same size as the website's paper account." unit="times" value={s.multiplier} busy={busy} save={(v) => save("multiplier", v)} />}
        <SwitchLine name="Move the stops" hint="Break-even, the 1:1 lock and the trailing stop, by the account's own rule on the website." on={s.manageStops} busy={busy} save={(v) => save("manageStops", v)} />
        {s.manageStops && <NumberLine name="1:1 lock and trailing at" hint="0: the website's setting." unit="R" value={s.trailR} busy={busy} save={(v) => save("trailR", v)} />}
        <SwitchLine name="Follow stops changed by hand" hint="A stop you change on the dashboard is changed on MT5 too." on={s.followStops} busy={busy} save={(v) => save("followStops", v)} />
        <SwitchLine name="Close with the website" hint="A trade the website closes is closed on MT5." on={s.closeWithSite} busy={busy} save={(v) => save("closeWithSite", v)} />
        <NumberLine name="Oldest alert to trade" hint="A new trade that reaches MT5 later than this is left out." unit="seconds" value={s.maxAge} busy={busy} save={(v) => save("maxAge", v)} />
        <NumberLine name="Slippage allowed" unit="points" value={s.slippage} busy={busy} save={(v) => save("slippage", v)} />
        <TextLine name="Ending of the broker's names" hint="Found by itself in most cases. For EURUSD.r write .r" place=".r" value={s.suffix} busy={busy} save={(v) => save("suffix", v)} />
        <TextLine name="Own names" hint="For a market the broker calls something else." place="NAS100=USTEC,US30=DJ30" value={s.names} busy={busy} save={(v) => save("names", v)} />
      </div>
    </Dialog>
  );
}

function Details({ a, onClose }: { a: Mt5Account; onClose: () => void }) {
  const s = a.status;
  return (
    <Dialog wide title={`${a.user} on MT5`} sub={`${a.login} at ${s?.server || a.server}${s?.company ? `, ${s.company}` : ""}`} onClose={onClose}>
      <span className={`adm-status ${LIGHT[a.health]}`}>{a.text}</span>
      {s?.currency && (
        <dl className="adm-facts">
          <div><dt>Balance</dt><dd>{money(s.balance, s.currency)}</dd></div>
          <div><dt>Equity</dt><dd>{money(s.equity, s.currency)}</dd></div>
          <div><dt>Free margin</dt><dd>{money(s.freeMargin, s.currency)}</dd></div>
          <div><dt>Size</dt><dd>{a.settings.sizeBy === "risk" ? `${a.settings.riskPct} % risk` : a.settings.sizeBy === "fixed" ? `${a.settings.fixedLots} lots` : `Website × ${a.settings.multiplier}`}</dd></div>
        </dl>
      )}
      {!!s?.positions.length && (
        <div className="adm-scroll adm-plan">
          <table className="adm-table compact">
            <thead><tr><th>Trade</th><th className="num">Lots</th><th className="num">Entry</th><th className="num">Stop</th><th className="num">Target</th><th className="num">Profit</th></tr></thead>
            <tbody>
              {s.positions.map((p) => (
                <tr key={p.ticket}>
                  <td data-label="Trade"><span className="adm-trade"><strong>{p.symbol}</strong><Side side={p.side} /></span></td>
                  <td data-label="Lots" className="num">{p.lots}</td><td data-label="Entry" className="num">{p.open}</td><td data-label="Stop" className="num">{p.sl || "—"}</td><td data-label="Target" className="num">{p.tp || "—"}</td>
                  <td data-label="Profit" className={`num ${tone(p.profit)}`}>{money(p.profit, "")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div>
        <p className="adm-field-name">What it did last</p>
        {s?.said.length ? <ul className="adm-said">{[...s.said].reverse().map((x, i) => <li key={`${x.time}-${i}`}><time>{stamp(x.time)}</time><span>{x.text}</span></li>)}</ul> : <p className="adm-text">Nothing yet.</p>}
      </div>
    </Dialog>
  );
}
