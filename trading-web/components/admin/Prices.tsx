"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Where the site's prices come from (lib/capital.ts): connecting Capital.com's
// API key, the markets found with it, and the switch that moves every account
// to its prices, or back.
import { useCallback, useEffect, useState } from "react";
import type { CapitalView } from "@/lib/capital";
import { stamp } from "@/lib/format";
import { Line, SwitchLine } from "./lines";
import { Ask, callAdmin, Panel, type Question, type Say } from "./parts";

const EMPTY = { login: "", key: "", password: "" };

export function Prices({ expired, toast }: { expired: () => void; toast: Say }) {
  const [p, setP] = useState<CapitalView | null>(null);
  const [error, setError] = useState("");
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [question, setQuestion] = useState<Question | null>(null);

  const run = useCallback(async (body?: Record<string, unknown>): Promise<string> => {
    setBusy(true);
    const a = await callAdmin("prices", body);
    setBusy(false);
    if (a.status === 401) { expired(); return a.error; }
    if (a.body.prices) setP(a.body.prices as CapitalView);
    return a.error;
  }, [expired]);
  useEffect(() => { void run().then(setError); }, [run]);

  if (!p) return error ? <p className="adm-error" role="alert">{error}</p> : <Panel><div className="adm-empty"><span className="spin" /></div></Panel>;
  const field = (name: keyof typeof EMPTY, text: string, type: string) => (
    <label className="adm-field"><span>{text}</span>
      <input className="adm-input" type={type} autoComplete="off" spellCheck={false} autoCapitalize="none" value={form[name]} onChange={(e) => setForm({ ...form, [name]: e.target.value })} /></label>
  );
  const move = (on: boolean) => setQuestion(on ? {
    title: "Move the site to Capital.com's prices?", yes: "Move to Capital.com",
    text: `Every account at once: its charts, setups and trades. Each market's history is read again there, so a setup in play on ${p.other}'s candles is not carried over. Open trades go on with their stops and targets.${p.missing.some((m) => m.watched.length) ? ` Not offered there, and taken off the accounts' lists: ${p.missing.filter((m) => m.watched.length).map((m) => m.name).join(", ")}.` : ""}`,
    run: () => run({ action: "switch", on }),
  } : {
    title: `Go back to ${p.other}'s prices?`, yes: `Go back to ${p.other}`,
    text: "Every account at once. Each market's history is read again there, and open trades go on with their stops and targets.", run: () => run({ action: "switch", on }),
  });
  return (
    <div className="adm-lines-wrap">
      <Panel title="Capital.com" sub={p.connected ? `Connected with a ${p.account} account key${p.checkedAt ? `, checked ${stamp(p.checkedAt)}` : ""}` : "Not connected"}
             right={p.connected && (
               <>
                 <button type="button" className="adm-btn" disabled={busy} onClick={async () => { const wrong = await run({ action: "check" }); toast(wrong || "Capital.com answers, and its candles can be read.", wrong ? "error" : "success"); }}>{busy ? <span className="spin" /> : "Check now"}</button>
                 <button type="button" className="adm-btn" disabled={busy || p.on} title={p.on ? "Switch it off first" : undefined}
                         onClick={() => setQuestion({ title: "Disconnect Capital.com?", text: "The login is deleted from this server. To connect again you need the e-mail, the API key and its password.", yes: "Disconnect", danger: true, run: () => run({ action: "disconnect" }) })}>Disconnect</button>
               </>
             )}>
        {p.connected ? (
          <>
            {p.error && <p className="adm-error" role="alert">{p.error}</p>}
            <SwitchLine name="Take the site's prices from Capital.com" hint={`For every account: the charts, the setups and the bot's trades. Off: ${p.other}.`} on={p.on} busy={busy} save={move} />
          </>
        ) : (
          <form className="adm-form" onSubmit={async (e) => {
            e.preventDefault();
            const wrong = await run({ action: "connect", ...form });
            setError(wrong);
            if (!wrong) { setForm(EMPTY); toast("Connected.", "success"); }
          }}>
            <p className="adm-text">On capital.com turn on two-factor sign-in, then open Settings, API integrations, Generate new key, and give the key a password of its own. A demo account is enough: the site only reads prices and never places an order there. The three are kept encrypted on this server and are not shown again.</p>
            {field("login", "Login e-mail of the Capital.com account", "email")}
            {field("key", "API key", "password")}
            {field("password", "Custom password of the key", "password")}
            {error && <p className="adm-error" role="alert">{error}</p>}
            <div className="adm-actions"><button type="submit" className="adm-btn primary" disabled={busy || !form.login.trim() || !form.key.trim() || !form.password}>{busy ? <span className="spin" /> : "Connect"}</button></div>
          </form>
        )}
      </Panel>
      {p.connected && (
        <Panel title="Markets" sub={`${p.markets.length} of ${p.markets.length + p.missing.length} found on Capital.com`}>
          {p.markets.map((m) => <Line key={m.symbol} name={m.name}><span className="mono">{m.epic}</span></Line>)}
          {p.missing.map((m) => <Line key={m.symbol} name={m.name} hint={m.watched.length ? `Traded by ${m.watched.join(", ")}` : undefined}><span>{m.why.replace(/^./, (c) => c.toUpperCase())}</span></Line>)}
        </Panel>
      )}
      {question && <Ask q={question} onClose={() => setQuestion(null)} />}
    </div>
  );
}
