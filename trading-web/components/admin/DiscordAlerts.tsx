"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// The setup alerts of the Discord channel (lib/discord.ts): connecting the
// channel's webhook, which account's setups are posted, and which messages.
import { useCallback, useEffect, useState } from "react";
import type { DiscordView } from "@/lib/discord";
import { stamp } from "@/lib/format";
import { Line, PickLine, SwitchLine } from "./lines";
import { Ask, callAdmin, Panel, type AdminAccount, type Say } from "./parts";

const MESSAGES = [
  ["made", "Setup made", "A new setup, with its testing point, stop and target. Once for a structure, whichever models read it."],
  ["test", "Be ready", "The price is at the setup's testing point."],
  ["executed", "Trade executed", "The bot placed the trade: entry, stop and target."],
  ["stop", "Stop moved", "Break-even: the stop is at the entry. Trailing stop: each whole R it locks. Also when you move it by hand."],
  ["closed", "Trade closed", "Take profit, stop loss, break-even, trailing stop, or closed by hand, with the result in R."],
  ["everyone", "Ping @everyone", "Each of these messages notifies the whole server."],
] as const;

type View = DiscordView & { offered: string[] };

export function DiscordAlerts({ accounts, expired, toast }: { accounts: AdminAccount[]; expired: () => void; toast: Say }) {
  const [d, setD] = useState<View | null>(null);
  const [error, setError] = useState("");
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);

  const run = useCallback(async (body?: Record<string, unknown>): Promise<string> => {
    setBusy(true);
    const a = await callAdmin("discord", body);
    setBusy(false);
    if (a.status === 401) { expired(); return a.error; }
    if (a.body.discord) setD(a.body.discord as View);
    return a.error;
  }, [expired]);
  useEffect(() => { void run().then(setError); }, [run]);

  const change = async (name: string, value: unknown) => {
    const wrong = await run({ action: "change", name, value });
    toast(wrong || "Saved.", wrong ? "error" : "success");
  };
  if (!d) return error ? <p className="adm-error" role="alert">{error}</p> : <Panel><div className="adm-empty"><span className="spin" /></div></Panel>;
  return (
    <div className="adm-lines-wrap">
      <Panel title="Discord channel" sub={d.connected ? `Connected to channel ${d.channel}${d.name ? ` as ${d.name}` : ""}` : "Not connected"}
             right={d.connected && (
               <>
                 <button type="button" className="adm-btn" disabled={busy} onClick={async () => { const wrong = await run({ action: "test" }); toast(wrong || "Test message sent. Look in the channel.", wrong ? "error" : "success"); }}>Send a test</button>
                 <button type="button" className="adm-btn" disabled={busy} onClick={() => setAsking(true)}>Disconnect</button>
               </>
             )}>
        {d.connected ? (
          <>
            <p className="adm-text">{d.sentAt > 0 ? `${d.sent} ${d.sent === 1 ? "alert" : "alerts"} sent, the last one ${stamp(d.sentAt)}.` : "No alert sent yet."}</p>
            {d.error && <p className="adm-error" role="alert">{d.error}</p>}
          </>
        ) : (
          <form className="adm-form" onSubmit={async (e) => {
            e.preventDefault();
            const wrong = await run({ action: "connect", url: address });
            setError(wrong);
            if (!wrong) { setAddress(""); toast("Connected.", "success"); }
          }}>
            <p className="adm-text">In Discord open the channel&apos;s settings, then Integrations, Webhooks, New Webhook, Copy Webhook URL, and paste it here. Keep it to yourself: whoever has it can post in the channel.</p>
            <label className="adm-field"><span>Webhook URL</span>
              <input className="adm-input" type="password" autoComplete="off" spellCheck={false} value={address} onChange={(e) => setAddress(e.target.value)} /></label>
            {error && <p className="adm-error" role="alert">{error}</p>}
            <div className="adm-actions"><button type="submit" className="adm-btn primary" disabled={busy || !address.trim()}>{busy ? <span className="spin" /> : "Connect"}</button></div>
          </form>
        )}
      </Panel>
      <Panel title="Messages">
        <PickLine name="Setups of" hint="One account, so that a setup is posted once: its markets, timeframes and models." value={d.account}
                  options={(accounts.some((a) => a.username === d.account) ? accounts.map((a) => a.username) : [d.account, ...accounts.map((a) => a.username)]).map((u): [string, string] => [u, u])}
                  busy={busy} save={(v) => void change("account", v)} />
        <Line name="Timeframes" hint="Fewer timeframes, fewer messages. None chosen: all of the account's.">
          <div className="adm-seg" role="group" aria-label="Timeframes">
            {[...new Set([...d.offered, ...d.timeframes])].map((t) => {
              const on = d.timeframes.includes(t);
              return <button key={t} type="button" aria-pressed={on} className={on ? "on" : ""} disabled={busy} onClick={() => void change("timeframes", on ? d.timeframes.filter((x) => x !== t) : [...d.timeframes, t])}>{t}</button>;
            })}
          </div>
        </Line>
        {MESSAGES.map(([k, name, hint]) => <SwitchLine key={k} name={name} hint={hint} on={d[k]} busy={busy} save={(v) => void change(k, v)} />)}
      </Panel>
      {asking && <Ask q={{ title: "Disconnect the channel?", text: "No more alerts are posted. To connect it again you need the webhook URL.", yes: "Disconnect", danger: true, run: () => run({ action: "disconnect" }) }} onClose={() => setAsking(false)} />}
    </div>
  );
}
