"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Alerts: every trade the bot opens or closes on this account (pair, buy or
// sell, lots, entry, stop loss, take profit), and the MT5 bridge that copies
// them to MetaTrader 5 (lib/alerts.ts, public/mt5/ApexForexBridge.mq5).
import { useCallback, useEffect, useState } from "react";
import { useApp } from "@/components/StateProvider";
import { Card, Notices, SideBadge } from "@/components/ui";
import { BASE_PATH } from "@/lib/base";
import { ago, price, signedMoney, stamp } from "@/lib/format";
import { displayName } from "@/lib/market/types";
import type { Alert, BridgeSeen, KeyInfo } from "@/lib/alerts";

interface Data { alerts: Alert[]; key: KeyInfo; bridge: BridgeSeen | null; now: number }

const REASON: Record<string, string> = { take_profit: "target", stop_loss: "stop", break_even: "break-even", trailing_stop: "trailing stop", manual: "by hand", signal_flip: "reversed", risk_halt: "halt" };
// A stop set by hand (lib/bot.ts changeStop), by its mode.
const STOP_SET: Record<string, string> = { sl: "to the first stop", be: "to break-even", trail: "trailing", auto: "by the account's rules again" };
const EA_FILE = "ApexForexBridge.mq5";

export default function AlertsPage() {
  const { toast } = useApp();
  const [data, setData] = useState<Data | null>(null);
  const [shown, setShown] = useState(""); // a new key, shown once
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const r = await fetch(`${BASE_PATH}/api/alerts`, { cache: "no-store" }).catch(() => null);
    if (r?.ok) setData(await r.json());
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [load]);
  const post = async (action: string) => {
    setBusy(true);
    const r = await fetch(`${BASE_PATH}/api/alerts`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) }).catch(() => null);
    const body = r ? await r.json().catch(() => ({})) : {};
    setBusy(false);
    if (!r?.ok) { toast(body.error || "That did not work; try again.", "error"); return; }
    if (action === "new-key") setShown(body.key ?? "");
    else setShown("");
    toast(action === "new-key" ? "New bridge key made: copy it into the EA now, it is shown once." : "Bridge key removed: the EA stops reading alerts.", "success");
    await load();
  };
  // Read after the first render: the server does not know the address, and
  // the first render must match what the server sent (React hydration).
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);
  const site = origin ? `${origin}${BASE_PATH}` : "";
  const bridge = data?.bridge;
  const now = data?.now ?? Date.now();
  const live = bridge && now - bridge.lastSeen < 60_000;

  return (
    <>
      <div className="page">
        <Notices />
        <div className="grid grid-2">
          <Card title="MT5 bridge" right={<span className={`badge ${live ? "up" : ""}`}><span className="dot" /> {live ? "Connected" : bridge ? "Not polling" : "Not set up"}</span>}>
            <p className="small muted" style={{ lineHeight: 1.6 }}>
              The Expert Advisor reads this account&apos;s alerts every few seconds and places the same trades on your MT5 account, with the
              same stop loss and take profit. It closes its copy when the website closes the trade, and moves the stop by the website&apos;s
              rule: at 1R the stop goes to +1R (the full 1:1), then 1R behind the best price (Risk Manager). A stop changed by hand on the
              admin dashboard is followed too (EA 1.03 or newer; break-even at a share of the way to the target: 1.04).
            </p>
            {bridge && (
              <p className="small" style={{ marginTop: 8 }}>
                Last read {ago(bridge.lastSeen, now)}{bridge.account ? ` by MT5 account ${bridge.account}` : ""}{bridge.server ? ` (${bridge.server})` : ""}.
              </p>
            )}
            <ol className="small" style={{ lineHeight: 1.8, paddingLeft: 18, marginTop: 10 }}>
              <li>
                Download the EA: <a className="link" href={`${BASE_PATH}/mt5/${EA_FILE}`} download>{EA_FILE}</a>. In MT5: File → Open Data Folder → MQL5 → Experts,
                put the file there, then open it in MetaEditor and press Compile (F7).
              </li>
              <li>
                In MT5: Tools → Options → Expert Advisors: tick <b>Allow algorithmic trading</b> and <b>Allow WebRequest for listed URL</b>, and add{" "}
                <code className="mono">{origin}</code>.
              </li>
              <li>
                Make a bridge key below and paste it into the EA&apos;s <b>AlertKey</b> input. <b>SiteUrl</b> is <code className="mono">{site}</code>.
              </li>
              <li>Drag the EA onto any one chart (one chart is enough for every pair) and turn on Algo Trading.</li>
            </ol>
            <div className="row wrap" style={{ marginTop: 10 }}>
              <button className="btn small primary" disabled={busy} onClick={() => void post("new-key")}>{data?.key.set ? "Make a new key" : "Make a bridge key"}</button>
              {data?.key.set && <button className="btn small danger" disabled={busy} onClick={() => void post("revoke")}>Remove the key</button>}
              {data?.key.set && !shown && <span className="small muted">A key is set (ends in …{data.key.hint}, made {stamp(data.key.createdAt)}).</span>}
            </div>
            {shown && (
              <div className="card" style={{ marginTop: 10, padding: 12 }}>
                <div className="small muted">Your bridge key, shown only now (a new one replaces it; the old one stops working):</div>
                <div className="row wrap" style={{ marginTop: 6 }}>
                  <code className="mono" style={{ wordBreak: "break-all" }}>{shown}</code>
                  <button className="btn small" onClick={() => { void navigator.clipboard?.writeText(shown); toast("Copied.", "success"); }}>Copy</button>
                </div>
              </div>
            )}
          </Card>
          <Card title="The EA's settings">
            <ul className="small" style={{ lineHeight: 1.8, paddingLeft: 18 }}>
              <li><b>SizeBy</b>: <i>the risk per trade of this MT5 account</i> (default: <b>RiskPercent</b> of your MT5 account&apos;s equity is what a trade loses at its stop loss, whatever the website&apos;s paper account risks; never more than your free margin covers), <i>a fixed amount at risk</i> (<b>RiskMoney</b> in your account&apos;s currency is lost at the stop, at most 10 % of its equity), <i>same size as the website</i> (its position in units, turned into your broker&apos;s lots by its contract size, times <b>LotMultiplier</b>), or <i>fixed lots</i>. The Experts tab says what every trade risks.</li>
              <li><b>StopsMode</b>: the website&apos;s SL and TP prices (default), or the same distances from your fill. Broker prices differ a little from the website&apos;s.</li>
              <li><b>ManageBreakEven</b>: the 1:1 lock and the trailing stop as on the website (on). <b>CloseWithSite</b>: close when the website closes the trade (on). <b>FollowSiteStops</b>: follow a stop changed by hand on the website (on).</li>
              <li><b>MaxAlertAgeSec</b>: an alert older than this (120 s) is not traded late. A new EA starts from the newest alert: it never places old trades.</li>
              <li><b>SymbolSuffix</b> / <b>SymbolMap</b>: when your broker names a market differently, e.g. suffix <code className="mono">.m</code>, or <code className="mono">NAS100=USTEC,US30=DJ30</code>. Common names are found by themselves.</li>
            </ul>
            <p className="tiny muted" style={{ marginTop: 8 }}>Try it on a demo account first. Real-money trading carries real risk; the website&apos;s results are paper trades.</p>
          </Card>
        </div>
        <Card title={`Alerts (${data?.alerts.length ?? 0})`}>
          {!data ? <div className="empty">Loading…</div> : !data.alerts.length ? (
            <div className="empty">No alerts yet: one is made for every trade the bot opens or closes on this account.</div>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr><th>Time</th><th>Alert</th><th>Pair</th><th>Side</th><th className="num">Lots</th><th className="num">Entry</th>
                    <th className="num">Stop loss</th><th className="num">Take profit</th><th>Model</th><th className="num">Result</th></tr>
                </thead>
                <tbody>
                  {data.alerts.map((a) => (
                    <tr key={a.id}>
                      <td className="small muted">{stamp(a.time)}</td>
                      <td><span className={`badge ${a.type === "open" ? "accent" : a.type === "stop" ? "warn" : ""}`}>{a.type === "open" ? "OPEN" : a.type === "stop" ? "STOP MOVED" : "CLOSE"}</span></td>
                      <td>{displayName(a.symbol)}</td>
                      <td><SideBadge side={a.side} /></td>
                      <td className="num">{a.lots.toFixed(2)}</td>
                      <td className="num">{price(a.entry)}</td>
                      <td className="num">{price(a.sl)}</td>
                      <td className="num">{price(a.tp)}</td>
                      <td className="small">{a.model.replace("ATM Model ", "")} <span className="muted">{a.interval}</span></td>
                      <td className={`num ${(a.pnl ?? 0) >= 0 ? "up" : "down"}`}>
                        {a.type === "close" ? <>{signedMoney(a.pnl ?? 0)} <span className="small muted">{REASON[a.reason ?? ""] ?? a.reason} at {price(a.exit)}</span></>
                          : a.type === "stop" ? <span className="small muted">{STOP_SET[a.reason ?? ""] ?? "set by hand"}{a.reason === "trail" ? ` (${a.trailR}R)` : ""}</span>
                          : <span className="small muted">risk {a.riskUsd.toFixed(2)} ({a.riskPct} %)</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </>
  );
}
