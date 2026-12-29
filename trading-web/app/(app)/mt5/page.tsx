"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// MT5: every account signs in to its own MetaTrader 5 account here. It runs on
// the site's Windows VPS with the trading program in it (lib/mt5host.ts); how
// it stands, whether the bot's new trades go there, how they are sized, and the
// history of the MT5 account with its figures.
import { useCallback, useEffect, useState } from "react";
import { Mt5History } from "@/components/Mt5History";
import { OTHER, useMt5Login } from "@/components/mt5login";
import { useApp } from "@/components/StateProvider";
import { Card, Notices, NumberField, Setting, SideBadge, Switch, TopBar } from "@/components/ui";
import { BASE_PATH } from "@/lib/base";
import { money, price, signedMoney, stamp } from "@/lib/format";
import { BROKERS } from "@/lib/mt5brokers";
import type { Mt5Account, Mt5Settings, OwnMt5 } from "@/lib/mt5host";

const POLL_MS = 4000;
const LIGHT: Record<Mt5Account["health"], string> = { none: "", waiting: "warn", working: "accent", running: "up", problem: "down" };
const WORD: Record<Mt5Account["health"], string> = { none: "Not connected", waiting: "Waiting", working: "Starting", running: "Connected", problem: "Needs attention" };
type Post = (body: Record<string, unknown>, done?: string) => Promise<string>;

const sizeText = (s: Mt5Settings) => s.sizeBy === "risk" ? `each loses ${s.riskPct} % of its equity if the stop loss is hit` : s.sizeBy === "fixed" ? `${s.fixedLots} lots each` : `the website's size times ${s.multiplier}`;

export default function Mt5Page() {
  const { toast } = useApp();
  const [data, setData] = useState<OwnMt5 | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);

  const load = useCallback(async () => {
    const r = await fetch(`${BASE_PATH}/api/mt5account`, { cache: "no-store" }).catch(() => null);
    const body = r?.ok ? await r.json().catch(() => null) : null;
    setFailed(!body);
    if (body?.mt5) setData(body.mt5);
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => { if (document.visibilityState === "visible") void load(); }, POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  // "" when done, else why not (shown too).
  const post: Post = async (body, done = "Saved.") => {
    setBusy(true);
    const r = await fetch(`${BASE_PATH}/api/mt5account`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    const got = (r ? await r.json().catch(() => ({})) : {}) as { error?: string; mt5?: OwnMt5 };
    setBusy(false);
    if (got.mt5) setData(got.mt5);
    const wrong = got.error || (r?.ok ? "" : "That did not work; try again.");
    toast(wrong || done, wrong ? "error" : "success");
    return wrong;
  };

  if (!data) return (<><TopBar title="MT5" /><div className="page"><div className="empty">{failed ? "Your MT5 could not be loaded; trying again…" : <span className="spin" />}</div></div></>);
  const a = data.account;
  return (
    <>
      <TopBar title="MT5" />
      <div className="page">
        <Notices />
        {!data.ready && <div className="notice">MetaTrader 5 cannot be connected here yet: the site&apos;s owner has to set up its server first.</div>}
        {data.ready && !!a.login && !data.online && <div className="notice">The server that runs MetaTrader 5 is not answering now. No new trades are placed until it is back; open trades keep their stop loss and take profit at your broker.</div>}
        {!a.login ? (
          <Card title="Connect your MT5 account">
            <p className="small muted" style={{ lineHeight: 1.6, maxWidth: 720 }}>
              Sign in with your own MetaTrader 5 account. The site then runs MetaTrader 5 for it, day and night: your computer does not
              have to be on, and there is nothing to install. Start with a demo account until you have seen it trade.
            </p>
            <LoginForm a={a} post={post} off={!data.ready} />
          </Card>
        ) : (
          <>
            <div className="grid grid-2">
              <Account a={a} online={data.online} busy={busy} post={post} edit={() => setEditing(!editing)} />
              <Trading a={a} busy={busy} post={post} />
            </div>
            {editing && (
              <Card title="Change the MT5 login">
                {!!a.status?.positions.length && <p className="small down" style={{ lineHeight: 1.6 }}>Trades are open on {a.login}. With another MT5 account they stay at your broker with their stop loss and take profit, but nothing moves or closes them any more.</p>}
                <LoginForm key={`${a.login} ${a.server}`} a={a} post={post} off={!data.ready} close={() => setEditing(false)} />
              </Card>
            )}
            <Trades a={a} />
            <Mt5History key={`${a.login} ${a.server}`} src="/api/mt5account/history" account={a.login} currency={a.status?.currency ?? ""} />
            <Card title="What it did last">
              {!a.status?.said.length ? <div className="empty">Nothing yet.</div> : (
                <ul className="col small" style={{ gap: 6, listStyle: "none", padding: 0, margin: 0 }}>
                  {[...a.status.said].reverse().map((x, i) => <li key={`${x.time}-${i}`} style={{ overflowWrap: "anywhere" }}><span className="muted mono">{stamp(x.time)}</span> {x.text}</li>)}
                </ul>
              )}
            </Card>
          </>
        )}
      </div>
    </>
  );
}

function LoginForm({ a, post, off, close }: { a: Mt5Account; post: Post; off: boolean; close?: () => void }) {
  const { f, broker, known, typed, same, set, pickBroker, pickServer, ready, given } = useMt5Login(a);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <form className="mt5-form" onSubmit={async (e) => {
      e.preventDefault();
      if (busy || off || !ready) return;
      setBusy(true);
      const wrong = await post({ action: "login", ...given }, "Saved. Your MetaTrader 5 is being started: this takes a few minutes.");
      setBusy(false);
      setError(wrong);
      if (!wrong) close?.();
    }}>
      <label className="mt5-field"><span>Broker</span>
        <select className="select" value={broker} disabled={off} onChange={(e) => { setError(""); pickBroker(e.target.value); }}>
          {!broker && <option value="">Choose the broker</option>}
          {BROKERS.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          <option value={OTHER}>Another broker</option>
        </select></label>
      <label className="mt5-field"><span>Server</span>
        {known && !typed
          ? <select className="select" value={f.server} onChange={(e) => pickServer(e.target.value)}>
              {!f.server && <option value="">Choose the server</option>}
              {known.servers.map((s) => <option key={s} value={s}>{s}</option>)}
              <option value={OTHER}>Another server…</option>
            </select>
          : <input className="input" autoComplete="off" spellCheck={false} disabled={off || !broker} placeholder={known ? known.servers[0] : broker ? "Exness-MT5Trial7" : ""} value={f.server} onChange={set("server")} />}
        <small>As in your broker&apos;s e-mail with the login.</small></label>
      <label className="mt5-field"><span>MT5 login</span>
        <input className="input" inputMode="numeric" autoComplete="off" disabled={off} placeholder="50123456" value={f.login} onChange={set("login")} /></label>
      <label className="mt5-field"><span>MT5 password</span>
        <input className="input" type="password" autoComplete="new-password" disabled={off} placeholder={same ? "Unchanged" : ""} value={f.password} onChange={set("password")} />
        <small>The main password, not the investor one. It is kept encrypted and never shown again.</small></label>
      {broker === OTHER && (
        <label className="mt5-field wide"><span>Your broker&apos;s MT5 download link</span>
          <input className="input" autoComplete="off" spellCheck={false} placeholder="https://download.mql5.com/cdn/web/…/mt5/…setup.exe" value={f.installer} onChange={set("installer")} />
          <small>On your broker&apos;s website, copy the link of its MT5 for Windows. Without it MT5 does not know most brokers&apos; servers.</small></label>
      )}
      {error && <p className="down small mt5-wide" role="alert">{error}</p>}
      <div className="row wrap mt5-wide">
        <button type="submit" className="btn primary" disabled={busy || off || !ready}>{busy ? "Saving…" : a.login ? "Save" : "Connect MT5"}</button>
        {close && <button type="button" className="btn" onClick={close}>Cancel</button>}
      </div>
    </form>
  );
}

function Account({ a, online, busy, post, edit }: { a: Mt5Account; online: boolean; busy: boolean; post: Post; edit: () => void }) {
  const s = a.status, open = s?.positions.length ?? 0;
  return (
    <Card title="Your MT5 account" right={<span className={`badge ${LIGHT[a.health]}`}><span className="dot" /> {WORD[a.health]}</span>}>
      <p className={`small ${a.health === "problem" ? "down" : "muted"}`} style={{ lineHeight: 1.6, overflowWrap: "anywhere" }}>{online ? `${a.text.replace(/\.$/, "")}.` : "Waiting for the server that runs MetaTrader 5."}</p>
      <dl className="kv" style={{ marginTop: 10 }}>
        <dt>Login</dt><dd>{a.login}</dd>
        <dt>Server</dt><dd>{a.server}</dd>
        {s?.company && <><dt>Broker</dt><dd>{s.company}</dd></>}
        {s?.kind && <><dt>Account</dt><dd>{s.kind === "real" ? "Real money" : s.kind === "demo" ? "Demo" : "Contest"}</dd></>}
        {s?.currency && <>
          <dt>Balance</dt><dd>{money(s.balance)} {s.currency}</dd>
          <dt>Equity</dt><dd>{money(s.equity)} {s.currency}</dd>
          <dt>Free margin</dt><dd>{money(s.freeMargin)} {s.currency}</dd>
        </>}
      </dl>
      <div className="row wrap" style={{ marginTop: 14 }}>
        <button className="btn" disabled={busy} onClick={edit}>Change login</button>
        <button className="btn" disabled={busy} onClick={() => void post({ action: "change", name: "restart", value: true }, "Your MetaTrader 5 is started again.")}>Restart MT5</button>
        <button className="btn danger" disabled={busy} onClick={() => {
          if (window.confirm(`Disconnect MT5 account ${a.login}? The bot stops trading it and the site forgets the login.${open ? ` Its ${open} open trade${open === 1 ? " stays" : "s stay"} at your broker with the stop loss and take profit, but nothing moves or closes ${open === 1 ? "it" : "them"} any more.` : ""}`)) void post({ action: "remove" }, "Disconnected.");
        }}>Disconnect</button>
      </div>
    </Card>
  );
}

function Trading({ a, busy, post }: { a: Mt5Account; busy: boolean; post: Post }) {
  const s = a.settings;
  const save = (name: keyof Mt5Settings | "trading", value: unknown, done?: string) => post({ action: "change", name, value }, done);
  const trading = (on: boolean) => {
    if (!on) return void save("trading", false, "No new trades on MT5. Open ones are still looked after.");
    const kind = a.status?.kind === "real" ? "REAL MONEY account" : a.status?.kind === "demo" ? "demo account" : "account";
    if (window.confirm(`Place the bot's new trades on your MT5 ${kind} ${a.login}? Size: ${sizeText(s)}. Trades that are open now are not copied. Trading can lose money.`)) void save("trading", true, "The bot's new trades go to your MT5.");
  };
  return (
    <Card title="The bot's trades" right={<Switch label="Place the bot's new trades on MT5" checked={a.trading} disabled={busy} onChange={trading} />}>
      <p className="small muted" style={{ lineHeight: 1.6 }}>
        {a.trading ? "On: every new trade of this account is placed on your MT5 with its stop loss and take profit." : "Off: no new trade is placed on your MT5. Switch it on when the account says Connected."}
      </p>
      <Setting title="Trade size" sub="A change starts your MT5 again within a minute; your broker keeps the stops meanwhile.">
        <div className="tabs">
          {([["risk", "Risk %"], ["fixed", "Fixed lots"], ["site", "As the website"]] as const).map(([v, name]) => (
            <button key={v} className={s.sizeBy === v ? "on" : ""} disabled={busy} onClick={() => s.sizeBy !== v && void save("sizeBy", v)}>{name}</button>
          ))}
        </div>
      </Setting>
      {s.sizeBy === "risk" && <Setting title="Risk per trade" sub="Of this MT5 account's equity, lost when the stop loss is hit."><NumberField label="Risk per trade" value={s.riskPct} step={0.1} min={0.01} max={10} unit="%" onSave={(v) => save("riskPct", v)} /></Setting>}
      {s.sizeBy === "fixed" && <Setting title="Lots per trade"><NumberField label="Lots per trade" value={s.fixedLots} step={0.01} min={0.01} max={100} unit="lots" onSave={(v) => save("fixedLots", v)} /></Setting>}
      {s.sizeBy === "site" && <Setting title="Times the website's size" sub="1: the same size as this account on the website."><NumberField label="Times the website's size" value={s.multiplier} step={0.1} min={0.01} max={100} unit="×" onSave={(v) => save("multiplier", v)} /></Setting>}
      <Setting title="Move the stops" sub="Break-even and trailing stop, as on the website."><Switch label="Move the stops" checked={s.manageStops} disabled={busy} onChange={(on) => void save("manageStops", on)} /></Setting>
      <Setting title="Close with the website" sub="A trade the website closes is closed on MT5."><Switch label="Close with the website" checked={s.closeWithSite} disabled={busy} onChange={(on) => void save("closeWithSite", on)} /></Setting>
    </Card>
  );
}

function Trades({ a }: { a: Mt5Account }) {
  const list = a.status?.positions ?? [];
  return (
    <Card title={`Open on MT5 (${list.length})`}>
      {!list.length ? <div className="empty">No trade is open.</div> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Market</th><th>Side</th><th className="num">Lots</th><th className="num">Entry</th><th className="num">Stop</th><th className="num">Target</th><th className="num">Now</th><th className="num">Profit</th></tr></thead>
            <tbody>
              {list.map((p) => (
                <tr key={p.ticket}>
                  <td>{p.symbol}</td>
                  <td><SideBadge side={p.side} /></td>
                  <td className="num">{p.lots.toFixed(2)}</td>
                  <td className="num">{price(p.open)}</td>
                  <td className="num">{p.sl ? price(p.sl) : "—"}</td>
                  <td className="num">{p.tp ? price(p.tp) : "—"}</td>
                  <td className="num">{price(p.price)}</td>
                  <td className={`num ${p.profit > 0 ? "up" : p.profit < 0 ? "down" : ""}`}>{signedMoney(p.profit)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
