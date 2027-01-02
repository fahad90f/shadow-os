"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Broker: connect a cTrader ID (any broker that offers cTrader), choose one of
// its trading accounts, and copy the bot's trades there (lib/ctrader).
import { useCallback, useEffect, useState } from "react";
import { useApp } from "@/components/StateProvider";
import { Card, Notices, Setting, SideBadge, Switch } from "@/components/ui";
import { BASE_PATH } from "@/lib/base";
import { ago, money, price, stamp } from "@/lib/format";
import { displayName } from "@/lib/market/types";
import type { CtidAccount } from "@/lib/ctrader/proto";
import type { AccountInfo, Activity, Copy, Sizing } from "@/lib/ctrader/store";

interface Data {
  configured: boolean;
  redirectUri: string;
  connected: boolean;
  connectedAt: number;
  accounts: CtidAccount[];
  accountId: number;
  copy: boolean;
  sizing: Sizing;
  symbols: Record<string, string>;
  info: AccountInfo | null;
  open: Copy[];
  activity: Activity[];
  lastSync: number;
  now: number;
  error?: string;
  matches?: Record<string, string>;
}

const accountLabel = (a: CtidAccount) => `${a.broker || "Broker"} · ${a.login || a.id}`;

export default function BrokerPage() {
  const { state, toast } = useApp();
  const [data, setData] = useState<Data | null>(null);
  const [matches, setMatches] = useState<Record<string, string>>({});
  const [names, setNames] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    const r = await fetch(`${BASE_PATH}/api/ctrader`, { cache: "no-store" }).catch(() => null);
    if (r?.ok) setData(await r.json());
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 10_000);
    return () => clearInterval(t);
  }, [load]);

  // Back from cTrader: say how it went, once.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get("connected")) toast("cTrader connected. Choose the account the bot should trade.", "success");
    else if (q.get("error")) toast(q.get("error") || "cTrader sign-in failed.", "error");
    if (q.get("connected") || q.get("error")) window.history.replaceState(null, "", window.location.pathname);
  }, [toast]);

  const post = async (action: string, extra: Record<string, unknown> = {}, done = "") => {
    setBusy(action);
    const r = await fetch(`${BASE_PATH}/api/ctrader`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...extra }) }).catch(() => null);
    const body = (r ? await r.json().catch(() => ({})) : {}) as Data;
    setBusy("");
    if (body.configured !== undefined) setData(body);
    if (body.matches) setMatches(body.matches);
    if (!r?.ok || body.error) {
      toast(body.error || "That did not work; try again.", "error");
      return false;
    }
    if (done) toast(done, "success");
    return true;
  };

  const account = data?.accounts.find((a) => a.id === data.accountId) ?? null;
  const markets = [...new Set(state ? state.settings.watchlist[state.settings.source] ?? [state.settings.symbol] : [])];
  const risk = state?.settings.risk, fixed = risk?.risk_per_trade_usd ?? 0;
  const atRisk = fixed > 0 ? `${fixed} of the account's currency` : `${risk?.risk_per_trade_pct ?? 1} % of the balance`;

  const toggleCopy = async (on: boolean) => {
    if (on && account?.isLive && !window.confirm(`${accountLabel(account)} is a LIVE account: the bot will trade it with real money, ${atRisk} at risk on every trade. Copy the bot's trades there?`)) return;
    await post("copy", { on }, on ? "The bot's next trades will be copied to cTrader." : "Copying turned off.");
  };

  if (!data) return <div className="page"><div className="empty"><span className="spin" /></div></div>;

  return (
    <>
      <div className="page">
        <Notices />
        {!data.configured && (
          <Card title="Set up the cTrader application (once, for the whole site)">
            <p className="small muted" style={{ lineHeight: 1.6 }}>
              The site signs in to cTrader as an Open API application of yours. Until its keys are on the server, nobody can connect.
            </p>
            <ol className="small" style={{ lineHeight: 1.8, paddingLeft: 18, marginTop: 8 }}>
              <li>Open <b>openapi.ctrader.com</b>, sign in with your cTrader ID and add an application (Applications → Add new app).</li>
              <li>In the application&apos;s <b>Redirect URIs</b>, add exactly: <code className="mono" style={{ wordBreak: "break-all" }}>{data.redirectUri}</code></li>
              <li>Wait until cTrader shows the application as active (Spotware reviews new applications).</li>
              <li>
                Copy its <b>Client ID</b> and <b>Secret</b> (Credentials → View) into the Vercel project&apos;s environment variables as{" "}
                <code className="mono">CTRADER_CLIENT_ID</code> and <code className="mono">CTRADER_CLIENT_SECRET</code> (Production), then redeploy.
                Never paste the secret anywhere else.
              </li>
            </ol>
          </Card>
        )}

        <div className="grid grid-2">
          <Card title="cTrader" right={<span className={`badge ${data.connected ? "up" : ""}`}><span className="dot" /> {data.connected ? "Connected" : "Not connected"}</span>}>
            <p className="small muted" style={{ lineHeight: 1.6 }}>
              Sign in with your cTrader ID and allow this site to trade: every broker that offers cTrader works (IC Markets, Pepperstone,
              FxPro, Fusion and others), demo and live. The site keeps the sign-in encrypted on its server and never sees your password.
            </p>
            {data.connected && <p className="small" style={{ marginTop: 8 }}>Connected {ago(data.connectedAt, data.now)} · {data.accounts.length} account{data.accounts.length === 1 ? "" : "s"} allowed.</p>}
            <div className="row wrap" style={{ gap: 8, marginTop: 12 }}>
              {data.configured && (
                <a className="btn primary" href={`${BASE_PATH}/api/ctrader/connect`}>{data.connected ? "Connect again (add accounts)" : "Connect cTrader"}</a>
              )}
              {data.connected && <button className="btn" disabled={!!busy} onClick={() => post("accounts", {}, "Accounts read again.")}>Refresh accounts</button>}
              {data.connected && (
                <button className="btn danger" disabled={!!busy} onClick={() => window.confirm("Disconnect cTrader? The bot stops copying; open copies stay open on the broker.") && post("disconnect", {}, "Disconnected.")}>Disconnect</button>
              )}
            </div>
          </Card>

          <Card title="Trading account" right={data.info && <span className="small muted">checked {ago(data.info.checkedAt, data.now)}</span>}>
            {!data.accounts.length ? (
              <div className="empty">{data.connected ? "This cTrader ID allowed no account. Connect again and tick the accounts." : "Connect cTrader to see your accounts."}</div>
            ) : (
              <div className="col" style={{ gap: 6 }}>
                {data.accounts.map((a) => (
                  <label key={a.id} className="row" style={{ gap: 10, cursor: "pointer" }}>
                    <input type="radio" name="ctrader-account" checked={a.id === data.accountId} disabled={!!busy}
                           onChange={() => post("select", { accountId: a.id }, `${accountLabel(a)} chosen.`)} />
                    <span>{accountLabel(a)}</span>
                    <span className={`badge ${a.isLive ? "down" : "accent"}`}>{a.isLive ? "LIVE" : "DEMO"}</span>
                  </label>
                ))}
              </div>
            )}
            {data.info && account && (
              <dl className="kv" style={{ marginTop: 12 }}>
                <dt>Balance</dt><dd>{money(data.info.balance)} {data.info.currency}</dd>
                <dt>Broker</dt><dd>{data.info.broker || account.broker}</dd>
                <dt>Leverage</dt><dd>{data.info.leverage ? `1:${data.info.leverage}` : "—"}</dd>
              </dl>
            )}
            {account && <button className="btn" style={{ marginTop: 12 }} disabled={!!busy} onClick={() => post("check", {}, "Account checked.")}>{busy === "check" ? "Checking…" : "Check the account"}</button>}
          </Card>
        </div>

        <Card title="Copy the bot's trades" right={<Switch checked={data.copy} disabled={!account || !!busy} onChange={toggleCopy} label="Copy the bot's trades to cTrader" />}>
          <p className="small muted" style={{ lineHeight: 1.6 }}>
            On: every trade the bot opens from now on is placed on {account ? <b>{accountLabel(account)} ({account.isLive ? "live, real money" : "demo"})</b> : "the chosen account"} at
            market, with the same stop and target distances. When the website closes the trade, the copy is closed; when its trailing stop moves,
            the copy&apos;s stop moves to the same price. A trade the bot opened before copying was on is not copied, and an entry seen more than
            three minutes late is skipped rather than placed at a worse price.
          </p>
          <Setting title="Size" sub={data.sizing === "risk"
            ? `The Risk per trade (Risk Manager) is lost at the stop: ${atRisk}${fixed > 0 ? ", at most 5 % of the cTrader account's balance" : " of the cTrader account"}.`
            : "The same lots as the website's paper account (its balance, not the broker's)."}>
            <div className="tabs">
              <button className={data.sizing === "risk" ? "on" : ""} disabled={!!busy} onClick={() => post("sizing", { sizing: "risk" })}>Risk % of cTrader balance</button>
              <button className={data.sizing === "same" ? "on" : ""} disabled={!!busy} onClick={() => post("sizing", { sizing: "same" })}>Same lots as the website</button>
            </div>
          </Setting>
          {data.lastSync > 0 && <p className="small muted" style={{ marginTop: 8 }}>Last copy run {ago(data.lastSync, data.now)}.</p>}
        </Card>

        <div className="grid grid-2">
          <Card title="Markets at this broker">
            <p className="small muted" style={{ lineHeight: 1.6 }}>
              Brokers name markets their own way (GOLD for XAUUSD, US100 for NAS100). Check the account to see what each of your watchlist&apos;s
              markets is matched to; type the broker&apos;s name to change it.
            </p>
            <div className="table-wrap" style={{ marginTop: 8 }}>
              <table className="table">
                <thead><tr><th>Market</th><th>At the broker</th><th>Your name for it</th></tr></thead>
                <tbody>
                  {markets.map((m) => (
                    <tr key={m}>
                      <td>{displayName(m)}</td>
                      <td>{matches[m] === undefined ? <span className="muted">—</span> : matches[m] || <span className="down">not found</span>}</td>
                      <td>
                        <input className="input" style={{ width: 110 }} placeholder="automatic" value={names[m] ?? data.symbols[m] ?? ""}
                               onChange={(e) => setNames({ ...names, [m]: e.target.value })}
                               onBlur={() => names[m] !== undefined && names[m] !== (data.symbols[m] ?? "") && post("symbol", { symbol: m, name: names[m] }, "Saved.")} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <Card title={`Open copies (${data.open.length})`}>
            {!data.open.length ? <div className="empty">No copy is open.</div> : (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>Market</th><th>Side</th><th className="num">Lots</th><th className="num">Entry</th><th className="num">Stop</th><th className="num">Target</th><th>Opened</th></tr></thead>
                  <tbody>
                    {data.open.map((c) => (
                      <tr key={c.positionId}>
                        <td>{c.brokerSymbol}</td>
                        <td><SideBadge side={c.side} /></td>
                        <td className="num">{c.lots.toFixed(2)}</td>
                        <td className="num">{price(c.entry)}</td>
                        <td className="num">{price(c.sl)}</td>
                        <td className="num">{price(c.tp)}</td>
                        <td className="small muted">{stamp(c.openedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>

        <Card title="Activity">
          {!data.activity.length ? <div className="empty">Nothing yet.</div> : (
            <ul className="col small" style={{ gap: 6, listStyle: "none", padding: 0, margin: 0 }}>
              {data.activity.map((a, i) => (
                <li key={i}>
                  <span className="muted mono">{stamp(a.time)}</span>{" "}
                  <span className={a.kind === "error" ? "down" : a.kind === "trade" ? "up" : ""}>{a.text}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <p className="small muted">
          Trading carries risk and copies can differ from the website&apos;s paper trades (the broker&apos;s prices, spread and fills). Try a demo account first.
        </p>
      </div>
    </>
  );
}
