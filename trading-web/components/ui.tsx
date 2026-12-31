"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Small building blocks shared by the pages.
import { useEffect, useState, type ReactNode } from "react";
import { useApp } from "./StateProvider";
import { offeredTimeframes, TIMEFRAMES } from "@/lib/market/types";
import { displayName } from "@/lib/market/types";
import { stamp } from "@/lib/format";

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
    <div className="number">
      <input className="input mono" type="number" inputMode="decimal" step={step} min={min} max={max} value={text} aria-label={label}
             style={unit ? { paddingRight: `calc(${unit.length}ch + 18px)` } : undefined}
             onChange={(e) => setText(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
      {unit && <span className="unit">{unit}</span>}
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

// A key figure: its label, the number, a line under it; 'aside' goes on its
// right. Several of them stand in one panel (.stats).
export function Stat({ label, value, tone = "", sub, aside }: {
  label: string; value: ReactNode; tone?: "up" | "down" | ""; sub?: ReactNode; aside?: ReactNode;
}) {
  return (
    <div className="stat">
      <div className="stat-main">
        <div className="stat-label">{label}</div>
        <div className={`stat-value ${tone}`}>{value}</div>
        {sub && <div className="stat-sub">{sub}</div>}
      </div>
      {aside}
    </div>
  );
}

// A small line of values (the account value over time).
export function Sparkline({ values, tone = "" }: { values: number[]; tone?: "up" | "down" | "" }) {
  if (values.length < 2) return null;
  const w = 160, h = 40;
  const lo = Math.min(...values), hi = Math.max(...values);
  const span = hi - lo || 1;
  const d = values.map((v, i) => `${i ? "L" : "M"}${((i / (values.length - 1)) * w).toFixed(1)} ${(h - 3 - ((v - lo) / span) * (h - 6)).toFixed(1)}`).join(" ");
  return <svg className={`spark ${tone}`} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden><path d={d} className="spark-line" /></svg>;
}

export function SideBadge({ side, model }: { side: "buy" | "sell" | "hold"; model?: string }) {
  if (side === "hold") return <span className="badge">HOLD</span>;
  return <span className={`badge ${side === "buy" ? "up" : "down"}`}>{side === "buy" ? "BUY" : "SELL"}{model ? ` ${model}` : ""}</span>;
}

// The controls on top of a page that is about one market: which market and which
// interval the chart shows; 'children' go on the right.
export function MarketBar({ children }: { children?: ReactNode }) {
  const { state, setSetting, setChart } = useApp();
  if (!state) return null;
  // A market not in the watchlist is added to it (the markets the bot reads),
  // then charted here; the market and timeframe on the chart are this
  // browser's own.
  const chartMarket = async (symbol: string) => {
    const listed = state.watchlist.some((w) => w.symbol === symbol);
    if (!listed && (await setSetting("market", "add", symbol))) return;
    await setChart({ symbol });
  };
  return (
    <div className="toolbar">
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
      <span className="spacer" />
      {children}
    </div>
  );
}

export function Notices() {
  const { state, error } = useApp();
  if (!state) return error ? <div className="notice error">The server could not be reached: {error}</div> : <div className="empty"><span className="spin" /> Loading…</div>;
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
