"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Small building blocks shared by the pages.
import { useEffect, useState, type ReactNode } from "react";
import { useApp } from "./StateProvider";
import { offeredTimeframes, TIMEFRAMES } from "@/lib/market/types";
import { displayName } from "@/lib/market/types";
import { price, signedPct, stamp } from "@/lib/format";
import { CountUp, useTilt } from "./fx";

export function Card({ title, right, children, className = "" }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card ${className}`}>
      {(title || right) && (
        <div className="card-title">
          {title}
          {right && <span className="spacer" />}
          {right}
        </div>
      )}
      {children}
    </section>
  );
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <label className="switch" title={label}>
      <input type="checkbox" role="switch" aria-label={label} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span />
    </label>
  );
}

export function Setting({ title, sub, children }: { title: ReactNode; sub?: ReactNode; children?: ReactNode }) {
  return (
    <div className="setting">
      <div className="setting-text">
        <div className="setting-title">{title}</div>
        {sub && <div className="setting-sub">{sub}</div>}
      </div>
      {children}
    </div>
  );
}

// A number that is saved when the field loses focus or Enter is pressed.
export function NumberField({ value, onSave, step = 1, min, max, unit, label }: {
  value: number; onSave: (v: number) => unknown; step?: number; min?: number; max?: number; unit?: string; label: string;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const save = () => {
    const n = Number(text);
    if (!Number.isFinite(n) || n === value) return setText(String(value));
    // A value the server refuses (its reason is shown) does not stay in the field.
    void Promise.resolve(onSave(n)).then((error) => { if (error) setText(String(value)); });
  };
  return (
    <div className="row" style={{ gap: 6 }}>
      <input className="input mono" type="number" inputMode="decimal" step={step} min={min} max={max} value={text} aria-label={label}
             onChange={(e) => setText(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
      {unit && <span className="muted small" style={{ minWidth: 32 }}>{unit}</span>}
    </div>
  );
}

// A time of day ("22:00"), saved when the field loses focus or Enter is pressed.
export function TimeField({ value, onSave, label }: { value: string; onSave: (v: string) => unknown; label: string }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const save = () => {
    if (!/^\d{2}:\d{2}$/.test(text) || text === value) return setText(value);
    void Promise.resolve(onSave(text)).then((error) => { if (error) setText(value); });
  };
  return (
    <input className="input mono" type="time" step={60} value={text} aria-label={label}
           onChange={(e) => setText(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
  );
}

// A readout: its label, a large number that counts to each new value, a line
// under it; 'aside' goes on its right (a gauge), 'children' under it (a line).
export function Stat({ label, value, tone, sub, aside, children }: {
  label: string; value: ReactNode; tone?: "up" | "down" | ""; sub?: ReactNode; aside?: ReactNode; children?: ReactNode;
}) {
  const tilt = useTilt<HTMLDivElement>(8);
  return (
    <div ref={tilt} className={`card stat tilt${aside ? " with-aside" : ""}`}>
      <span className={`stat-glow ${tone ?? ""}`} aria-hidden />
      <div className="stat-main">
        <div className="stat-label">{label}</div>
        <div className={`stat-value ${tone ?? ""}`}>{typeof value === "string" ? <CountUp text={value} /> : value}</div>
        {sub && <div className="stat-sub">{sub}</div>}
        {children}
      </div>
      {aside}
    </div>
  );
}

export function SideBadge({ side, model }: { side: "buy" | "sell" | "hold"; model?: string }) {
  if (side === "hold") return <span className="badge">HOLD</span>;
  return <span className={`badge ${side === "buy" ? "up" : "down"}`}>{side === "buy" ? "BUY" : "SELL"}{model ? ` ${model}` : ""}</span>;
}

// The page header: title, the market and interval on the chart, the source.
export function TopBar({ title, children }: { title: string; children?: ReactNode }) {
  const { state, setSetting, setChart } = useApp();
  // A market not in the watchlist is added to it (the markets the bot reads),
  // then charted here; the market and timeframe on the chart are this
  // browser's own.
  const chartMarket = async (symbol: string) => {
    const listed = state?.watchlist.some((w) => w.symbol === symbol);
    if (!listed && (await setSetting("market", "add", symbol))) return;
    await setChart({ symbol });
  };
  return (
    <header className="topbar">
      <div className="topbar-title">
        <span className="crumb">Apex Forex // {title}</span>
        <h1>{title}</h1>
      </div>
      <span className="spacer" />
      {children}
      {state && (
        <>
          <select className="select" aria-label="Market" value={state.chart.symbol} onChange={(e) => void chartMarket(e.target.value)}>
            {state.markets.map((m) => <option key={m} value={m}>{displayName(m)}</option>)}
          </select>
          <div className="tabs" role="tablist" aria-label="Interval">
            {offeredTimeframes(state.settings).map((i) => (
              <button key={i} role="tab" aria-selected={state.chart.interval === i} className={state.chart.interval === i ? "on" : ""}
                      title={i === state.settings.interval ? "The strategy's timeframe" : undefined}
                      onClick={() => void setChart({ interval: i })}>{i}</button>
            ))}
          </div>
          <span className={`badge ${state.quote.changePct >= 0 ? "up" : "down"}`} title="The price now and its change today">
            <span className="mono">{price(state.quote.price)}</span> {signedPct(state.quote.changePct)}
          </span>
          <span className={`badge ${state.settings.autoTrade ? "accent" : ""}`} title="Auto trade: the strategy's entries are placed on the paper account">
            <span className="dot" /> Auto trade {state.settings.autoTrade ? "on" : "off"}
          </span>
        </>
      )}
    </header>
  );
}

// Five candles that rise and fall while something loads.
export function Loader() {
  return <span className="loader" aria-hidden><i /><i /><i /><i /><i /></span>;
}

export function Notices() {
  const { state, error } = useApp();
  if (!state) return error ? <div className="notice error">The server could not be reached: {error}</div> : <div className="empty"><Loader /> Loading…</div>;
  return (
    <>
      {error && <div className="notice error">The server could not be reached: {error}</div>}
      {state.dataError && <div className="notice error">{state.dataError}</div>}
      {state.source.demo && <div className="notice">Demo prices: made up by the site, not a real market. Choose another price service under Settings for real prices.</div>}
      {state.database === "temporary" && (
        <div className="notice info">
          The database is a JSON file in the server&apos;s temporary folder: the paper account, the settings and the log last only as long as this server
          instance (Vercel keeps no files between instances). To keep them for good, connect a Blob store to this project in Vercel (Storage → Create →
          Blob, connected to Production) and redeploy; see the README.{" "}
          {state.databaseStatus.variables.length
            ? <>The server sees {state.databaseStatus.variables.join(", ")} but no Blob store&apos;s token or id in them.</>
            : <>The server sees no BLOB_READ_WRITE_TOKEN or BLOB_STORE_ID variable: the store is not connected to this project&apos;s Production environment yet, or the site was not redeployed since.</>}
        </div>
      )}
      {state.databaseStatus.error && <div className="notice error">{state.databaseStatus.error}</div>}
      {state.bot.timer.state === "stopped" && (
        <div className="notice error">
          The timer that runs the bot with no page open has not called since {stamp(state.bot.timer.last)}: the bot runs only while a page like
          this one is open. Check the job at the timer service (cron-job.org switches a job off after repeated errors) and enable it again;
          Settings → Automation shows when it calls.
        </div>
      )}
      {state.account.halted && <div className="notice error">Trading is halted: {state.mt5 ? "the website's own account" : "the account"} fell past its drawdown limit. Resume on the Risk Manager page.</div>}
      {state.mt5?.limits.why === "halt" && <div className="notice error">No new trades on MT5 account {state.mt5.login}: it fell past its drawdown limit. Resume on the Risk Manager page.</div>}
      {state.mt5?.limits.why === "day" && <div className="notice">No more new trades on MT5 account {state.mt5.login} today: it reached its daily loss limit. Open trades keep their stops.</div>}
      {state.settings.news.enabled && state.news.error && state.news.read === 0 && (
        <div className="notice">
          The news calendar could not be read ({state.news.error}), and no copy of it is kept yet: until it can be read, no trade is held back
          around news. The server tries again every ten minutes.
        </div>
      )}
    </>
  );
}

export const interval = TIMEFRAMES;
