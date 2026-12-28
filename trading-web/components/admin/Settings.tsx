"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// One account's settings, with the limits of its own Settings page: each
// change is saved at once, and its bot uses it on its next look at the market.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Switch } from "../ui";
import { AccountSelect, callAdmin, Panel, type AdminAccount, type Say } from "./parts";

type Range = [number, number, boolean];
type Ranges = Record<string, Range>;
interface Meta { risk: Ranges; paper: Ranges; sbt: Ranges; news: Ranges; sources: string[]; timeframes: string[] }
interface UserSettings {
  source: string; timeframes: string[]; autoTrade: boolean; strategy: string;
  news: { enabled: boolean; impact: string; before_minutes: number; after_minutes: number };
  hours: { enabled: boolean; currencies_from: string; all_from: string; until: string };
  risk: Record<string, number>; paper: Record<string, number>; sbt: Record<string, number | boolean | string>;
}
type Change = (group: string, name: string, value: unknown) => void;

const TABS = [["trading", "Trading"], ["risk", "Risk"], ["times", "News and hours"], ["strategy", "Strategy rules"]] as const;
type Tab = (typeof TABS)[number][0];

// The name of each setting, its unit, and a line on what it does.
const ABOUT: Record<string, [string, string?, string?]> = {
  risk_per_trade_pct: ["Risk per trade", "%", "Lost when a trade is stopped at its first stop."],
  max_daily_loss_pct: ["Daily loss limit", "%", "No new trade after losing this much in a day."],
  max_drawdown_pct: ["Max drawdown", "%", "Trading halts this far under the highest equity."],
  min_reward_risk: ["Smallest reward to risk", "", "A setup with less is skipped."],
  min_confidence: ["Smallest AI confidence"], min_agreeing: ["Analysts that must agree"],
  max_open_positions: ["Open trades at once"], cooldown_minutes: ["Wait after a loss", "min"],
  trail_r: ["1:1 lock and trailing stop", "R", "At this gain the stop moves up to it, then follows. 0 is off."],
  breakeven_pct: ["Break-even", "%", "The stop moves to the entry this far on the way to the target. 0 is off."],
  starting_balance: ["Starting balance", "$", "Used when the account is reset, not for the balance it has now."],
  fee_pct: ["Fee", "%"], slippage_pct: ["Slippage", "%"], leverage: ["Leverage", "1:N"],
  before_minutes: ["Before the news", "min"], after_minutes: ["After the news", "min"],
  swing_strength: ["Swing strength"], stop_buffer_atr: ["Stop buffer", "ATR"], pd_distance_atr: ["PD array distance", "ATR"],
  max_wait_candles: ["Longest wait", "candles"], min_correction_atr: ["Smallest correction", "ATR"], sl_pips: ["Fixed stop", "pips", "0: from the setup."], tp_pips: ["Fixed target", "pips", "0: from the setup."],
  qml_filter: ["No trade against an opposite QML"], two_candle_shift: ["Two candles through Level 2 end the structure"], stop_ends_structure: ["A stop ends the structure"],
  pd_first_test: ["A mitigated PD array is not traded again", "", "Models 9 and 10."], five_waves: ["5 waves rule"],
  model_order: ["Models in order, 1 to 10"], next_after_close: ["Next model at once after a close"], conditions: ["Model conditions"],
  strict_impulse: ["Strict impulse"], wick_test: ["A wick counts as the test"], test_after_leave: ["Test only after the price leaves the zone"],
  touch_entry: ["Enter on the first touch"], require_pd_array: ["A PD array is required"], validation: ["Shared validation"],
  sl_far_edge: ["Stop beyond the far edge"], area_full_wick: ["Area to the full wick"],
};
const nameOf = (k: string) => ABOUT[k]?.[0]
  ?? (isModel(k) ? `Model ${k.slice(5).toUpperCase()}` : k.replace(/_/g, " ").replace(/\b(pd|qml|atr|sl|tp|ai)\b/gi, (m) => m.toUpperCase()).replace(/^./, (c) => c.toUpperCase()));

const isModel = (k: string) => /^model\d/.test(k);

function Line({ name, hint, children }: { name: string; hint?: ReactNode; children: ReactNode }) {
  return <div className="adm-line"><div><b>{name}</b>{hint && <small>{hint}</small>}</div><div className="adm-line-control">{children}</div></div>;
}
function NumberLine({ k, value, range, save, busy }: { k: string; value: number; range: Range; save: (n: number) => void; busy: boolean }) {
  const [low, high, whole] = range;
  const [, unit, hint] = ABOUT[k] ?? [];
  return (
    <Line name={nameOf(k)} hint={<>{hint} {hint ? "" : "From"} {hint ? `(${low} to ${high})` : `${low} to ${high}`}</>}>
      <label className="adm-inline">
        <input key={value} className="adm-input mono" type="number" inputMode="decimal" step={whole ? 1 : "any"} min={low} max={high} defaultValue={value} disabled={busy} aria-label={nameOf(k)}
               onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
               onBlur={(e) => { const n = Number(e.target.value); if (e.target.value !== "" && Number.isFinite(n) && n !== value) save(n); else e.target.value = String(value); }} />
        <span className="unit">{unit}</span>
      </label>
    </Line>
  );
}
function SwitchLine({ name, hint, on, save, busy }: { name: string; hint?: string; on: boolean; save: (v: boolean) => void; busy: boolean }) {
  return <Line name={name} hint={hint}><Switch label={name} checked={on} disabled={busy} onChange={save} /></Line>;
}
function PickLine({ name, hint, value, options, save, busy }: { name: string; hint?: string; value: string; options: [string, string][]; save: (v: string) => void; busy: boolean }) {
  return (
    <Line name={name} hint={hint}>
      <select className="adm-input" aria-label={name} value={value} disabled={busy} onChange={(e) => save(e.target.value)}>
        {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
      </select>
    </Line>
  );
}
function TimeLine({ name, value, save, busy }: { name: string; value: string; save: (v: string) => void; busy: boolean }) {
  return <Line name={name}><input key={value} className="adm-input mono" type="time" aria-label={name} defaultValue={value} disabled={busy} onBlur={(e) => { if (e.target.value && e.target.value !== value) save(e.target.value); }} /></Line>;
}

export function Settings({ accounts, who, setWho, expired, changed, toast }: {
  accounts: AdminAccount[]; who: string; setWho: (who: string) => void; expired: () => void; changed: () => void; toast: Say;
}) {
  const user = accounts.some((a) => a.username === who) ? who : accounts[0]?.username ?? "";
  const [tab, setTab] = useState<Tab>("trading");
  const [data, setData] = useState<{ user: string; settings: UserSettings; meta: Meta } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const url = `settings?user=${encodeURIComponent(user)}`;
  const take = useCallback((of: string, body: Record<string, unknown>) => {
    if (body.settings && body.meta) setData({ user: of, settings: body.settings as UserSettings, meta: body.meta as Meta });
  }, []);
  useEffect(() => {
    let on = true;
    if (user) void callAdmin(`settings?user=${encodeURIComponent(user)}`).then((a) => {
      if (!on) return;
      if (a.status === 401) return expired();
      setError(a.error);
      take(user, a.body);
    });
    return () => { on = false; };
  }, [user, take, expired]);
  const change: Change = async (group, name, value) => {
    setBusy(true);
    const a = await callAdmin(url, { group, name, value });
    setBusy(false);
    if (a.status === 401) return expired();
    take(user, a.body);
    toast(a.error || "Saved.", a.error ? "error" : "success");
    if (!a.error) changed();
  };
  const s = data?.user === user ? data.settings : null, meta = data?.meta;
  const switches = s ? Object.keys(s.sbt).filter((k) => typeof s.sbt[k] === "boolean") : [];
  return (
    <>
      <div className="adm-toolbar">
        <AccountSelect accounts={accounts} value={user} onChange={setWho} />
        <div className="adm-seg" role="tablist" aria-label="Settings">
          {TABS.map(([id, text]) => <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? "on" : ""} onClick={() => setTab(id)}>{text}</button>)}
        </div>
        <span className="adm-space" />
        <span className="adm-note">Each change is saved at once.</span>
      </div>
      {error && <p className="adm-error" role="alert">{error}</p>}
      {!s || !meta ? (error ? null : <Panel><div className="adm-empty"><span className="spin" /></div></Panel>) : (
        <div className="adm-lines-wrap" key={user}>
          {tab === "trading" && (
            <Panel title={`Trading of ${user}`}>
              <SwitchLine name="Auto-trade" hint="The bot places this account's entries." on={s.autoTrade} busy={busy} save={(v) => change("engine", "autoTrade", v)} />
              <Line name="Timeframes" hint="The bot trades each one chosen. None: the timeframe chosen in the browser.">
                <div className="adm-seg" role="group" aria-label="Timeframes">
                  {meta.timeframes.map((t) => {
                    const on = s.timeframes.includes(t);
                    return <button key={t} type="button" aria-pressed={on} className={on ? "on" : ""} disabled={busy} onClick={() => change("market", "timeframes", on ? s.timeframes.filter((x) => x !== t) : [...s.timeframes, t])}>{t}</button>;
                  })}
                </div>
              </Line>
              <PickLine name="Strategy" value={s.strategy} options={[["sbt", "ATM models"], ["qml", "QML model"]]} busy={busy} save={(v) => change("engine", "strategy", v)} />
              <PickLine name="Price source" value={s.source} options={meta.sources.map((x): [string, string] => [x, x.toUpperCase()])} busy={busy} save={(v) => change("market", "source", v)} />
              {(["starting_balance", "leverage"] as const).map((k) => <NumberLine key={k} k={k} value={Number(s.paper[k])} range={meta.paper[k]} busy={busy} save={(n) => change("paper", k, n)} />)}
            </Panel>
          )}
          {tab === "risk" && (
            <Panel title={`Risk of ${user}`}>
              {Object.entries(meta.risk).map(([k, range]) => <NumberLine key={k} k={k} value={Number(s.risk[k])} range={range} busy={busy} save={(n) => change("risk", k, n)} />)}
            </Panel>
          )}
          {tab === "times" && (
            <>
              <Panel title="Around news">
                <SwitchLine name="No new trades around news" on={s.news.enabled} busy={busy} save={(v) => change("news", "enabled", v)} />
                <PickLine name="Which news" value={s.news.impact} options={[["medium", "Medium and high impact"], ["high", "High impact only"]]} busy={busy} save={(v) => change("news", "impact", v)} />
                {(["before_minutes", "after_minutes"] as const).map((k) => <NumberLine key={k} k={k} value={s.news[k]} range={meta.news[k]} busy={busy} save={(n) => change("news", k, n)} />)}
              </Panel>
              <Panel title="Trading hours" sub="Pakistan time">
                <SwitchLine name="No new trades at night" on={s.hours.enabled} busy={busy} save={(v) => change("hours", "enabled", v)} />
                <TimeLine name="Currencies stop at" value={s.hours.currencies_from} busy={busy} save={(v) => change("hours", "currencies_from", v)} />
                <TimeLine name="Every market stops at" value={s.hours.all_from} busy={busy} save={(v) => change("hours", "all_from", v)} />
                <TimeLine name="Trading starts again at" value={s.hours.until} busy={busy} save={(v) => change("hours", "until", v)} />
              </Panel>
            </>
          )}
          {tab === "strategy" && (
            <>
              <Panel title="Rules">
                <Line name="Models traded" hint="A model switched off is passed over.">
                  <div className="adm-seg" role="group" aria-label="Models traded">
                    {switches.filter(isModel).map((k) => (
                      <button key={k} type="button" aria-pressed={Boolean(s.sbt[k])} className={s.sbt[k] ? "on" : ""} disabled={busy} title={nameOf(k)} onClick={() => change("sbt", k, !s.sbt[k])}>{k.slice(5).toUpperCase()}</button>
                    ))}
                  </div>
                </Line>
                {switches.filter((k) => !isModel(k)).map((k) => (
                  <SwitchLine key={k} name={nameOf(k)} hint={ABOUT[k]?.[2]} on={Boolean(s.sbt[k])} busy={busy} save={(v) => change("sbt", k, v)} />
                ))}
              </Panel>
              <Panel title="Measures">
                <PickLine name="Zone" value={String(s.sbt.zone)} options={[["body", "Low to body"], ["wick", "Whole candle"]]} busy={busy} save={(v) => change("sbt", "zone", v)} />
                {Object.entries(meta.sbt).map(([k, range]) => <NumberLine key={k} k={k} value={Number(s.sbt[k])} range={range} busy={busy} save={(n) => change("sbt", k, n)} />)}
              </Panel>
            </>
          )}
        </div>
      )}
    </>
  );
}
