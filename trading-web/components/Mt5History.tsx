"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// The history of one MT5 account with all its figures (lib/mt5trades.ts): on the
// account's own MT5 page and, for every account, on the admin dashboard. Every
// closed trade of the MT5 account counts, the bot's and the ones placed by hand.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { EquityChart } from "@/components/EquityChart";
import { Card, SideBadge, Stat } from "@/components/ui";
import { BASE_PATH } from "@/lib/base";
import { duration, money, number, pct, price, signedMoney, signedPct } from "@/lib/format";
import type { Mt5HistoryView } from "@/lib/mt5history";
import { REASONS, type Mt5Group } from "@/lib/mt5trades";

const PERIODS = [[7, "7 days"], [30, "30 days"], [90, "90 days"], [0, "All"]] as const;
const BY = [["", "All trades"], ["bot", "By the bot"], ["hand", "By hand"]] as const;
const MORE = 100;
const KINDS = { deposit: "Deposit", withdrawal: "Withdrawal", credit: "Credit", other: "Broker" } as const;

const tone = (v: number | null | undefined) => (!v ? "" : v > 0 ? "up" : "down");
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const share = (g: Mt5Group) => (g.trades ? pct((g.wins / g.trades) * 100, 0) : "—");
function when(ms: number): string {
  if (!(ms > 0)) return "—";
  const d = new Date(ms), old = d.getFullYear() !== new Date().getFullYear();
  return d.toLocaleString("en-GB", { day: "numeric", month: "short", ...(old ? { year: "numeric" } : {}), hour: "2-digit", minute: "2-digit" });
}
// "2026-12-29" or "2026-12".
const dayName = (name: string) => new Date(`${name}${name.length === 7 ? "-01" : ""}T12:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", ...(name.length === 7 ? {} : { day: "numeric" }), month: "short", year: "numeric" });

// 'src': where it is read; 'account': the MT5 login (another one starts anew).
export function Mt5History({ src, account, currency }: { src: string; account: string; currency: string }) {
  const [days, setDays] = useState<number>(30);
  const [market, setMarket] = useState("");
  const [by, setBy] = useState<"" | "bot" | "hand">("");
  const [limit, setLimit] = useState(50);
  const [h, setH] = useState<Mt5HistoryView | null>(null);
  const [failed, setFailed] = useState(false);
  const asked = useRef(0);
  const query = `${src}${src.includes("?") ? "&" : "?"}${new URLSearchParams({ days: String(days), market, by, tz: String(-new Date().getTimezoneOffset()) })}`;

  const load = useCallback(async () => {
    const turn = ++asked.current;
    const r = await fetch(`${BASE_PATH}${query}&limit=${limit}`, { cache: "no-store" }).catch(() => null);
    const body = r?.ok ? ((await r.json().catch(() => null)) as { history: Mt5HistoryView | null } | null) : null;
    if (turn !== asked.current) return; // another choice was made meanwhile
    setFailed(!body);
    if (body) setH(body.history);
  }, [query, limit]);
  const reading = !h || !h.at || h.have < h.total;
  useEffect(() => { void load(); }, [load, account]);
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === "visible") void load(); }, reading ? 4000 : 15_000);
    return () => clearInterval(t);
  }, [load, reading]);

  if (!h || !h.at) return (
    <Card title="MT5 history">
      <div className="empty">{failed ? "The history could not be loaded; trying again…" : !h ? <span className="spin" /> : "The history comes from your MT5 a few minutes after it has connected."}</div>
    </Card>
  );
  const s = h.stats, none = !s.trades;
  return (
    <>
      <Card title="MT5 history" right={<a className="btn small" href={`${BASE_PATH}${query}&csv=1`} download>Download (CSV)</a>}>
        <div className="row wrap mt5-filters">
          <div className="tabs" role="group" aria-label="Period">
            {PERIODS.map(([n, name]) => <button key={n} className={days === n ? "on" : ""} aria-pressed={days === n} onClick={() => { setDays(n); setLimit(50); }}>{name}</button>)}
          </div>
          <div className="tabs" role="group" aria-label="Placed by">
            {BY.map(([v, name]) => <button key={v} className={by === v ? "on" : ""} aria-pressed={by === v} onClick={() => { setBy(v); setLimit(50); }}>{name}</button>)}
          </div>
          <select className="select" aria-label="Market of the trades" value={market} onChange={(e) => { setMarket(e.target.value); setLimit(50); }}>
            <option value="">All markets</option>
            {(market && !h.all.includes(market) ? [market, ...h.all] : h.all).map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </div>
        <p className="small muted" style={{ margin: "10px 0 0", lineHeight: 1.6 }}>
          {h.have < h.total ? `Reading the history from MT5: ${h.have.toLocaleString("en-US")} of ${h.total.toLocaleString("en-US")} entries so far.`
            : `Every closed trade of MT5 account ${h.login}, the bot's and the ones placed by hand, after commission and swap. A trade closed at break-even counts as won.`}
          {h.left > 0 && ` The oldest ${h.left.toLocaleString("en-US")} entries are not included.`}
        </p>
      </Card>

      <div className="grid grid-4">
        <Stat label="Net profit" value={signedMoney(s.net)} tone={tone(s.net) as "up" | "down" | ""} sub={`${currency}${s.growthPct !== null ? `, ${signedPct(s.growthPct)} on the balance` : ""}`} />
        <Stat label="Win rate" value={pct(s.winRate, 0)} sub={none ? "no closed trade" : `${s.wins} won, ${s.losses} lost`} />
        <Stat label="Profit factor" value={s.profitFactor === null ? "—" : number(s.profitFactor)} tone={s.profitFactor === null ? "" : s.profitFactor >= 1 ? "up" : "down"} sub={none ? "won against lost" : s.profitFactor === null ? "nothing lost yet" : `${money(s.grossProfit)} won, ${money(s.grossLoss)} lost`} />
        <Stat label="Largest drawdown" value={s.drawdownPct !== null ? pct(s.drawdownPct, 2) : money(s.drawdown)} sub={s.drawdownPct !== null ? `${money(s.drawdown)} ${currency} below the peak` : `${currency} below the peak`} />
      </div>

      <div className="grid grid-2">
        <Card title={h.isBalance ? "Balance" : "Profit of these trades"} right={<span className="small muted">{currency}{h.isBalance && (s.deposits > 0 || s.withdrawals > 0) ? ", with money paid in and taken out" : ""}</span>}>
          {h.curve.length < 2 ? <div className="empty">Nothing in this period.</div> : <EquityChart points={h.curve} height={240} local />}
        </Card>
        <Card title={h.steps.by === "day" ? "Result per day" : "Result per month"} right={<span className="small muted">{currency}</span>}>
          {none ? <div className="empty">No trade was closed in this period.</div> : <Bars list={h.steps.list} />}
        </Card>
      </div>

      <div className="grid grid-3">
        <Card title="Trades">
          <dl className="kv">
            <dt>Closed trades</dt><dd>{s.trades.toLocaleString("en-US")}</dd>
            <Row name="Average per trade" v={s.expectancy} />
            <Row name="Average win" v={s.avgWin} />
            <Row name="Average loss" v={s.avgLoss} />
            <Row name="Best trade" v={s.best} />
            <Row name="Worst trade" v={s.worst} />
          </dl>
        </Card>
        <Card title="Runs and size">
          <dl className="kv">
            <dt>Most wins in a row</dt><dd>{s.winStreak}</dd>
            <dt>Most losses in a row</dt><dd>{s.lossStreak}</dd>
            <dt>Average time open</dt><dd>{s.holdMinutes === null ? "—" : s.holdMinutes < 1 ? "under 1 min" : duration(s.holdMinutes)}</dd>
            <dt>Lots traded</dt><dd>{number(s.lots)}</dd>
            <dt>Buys</dt><dd>{side(s.buys)}</dd>
            <dt>Sells</dt><dd>{side(s.sells)}</dd>
          </dl>
        </Card>
        <Card title="Costs and money">
          <dl className="kv">
            <Row name="Commission" v={s.commission} />
            <Row name="Swap" v={s.swap} />
            {!!s.fees && <Row name="Fees" v={s.fees} />}
            {h.isBalance && <>
              <dt>Paid in</dt><dd>{money(s.deposits)}</dd>
              <dt>Taken out</dt><dd>{money(s.withdrawals)}</dd>
              {!!s.other && <Row name="Other from the broker" v={s.other} />}
            </>}
          </dl>
        </Card>
      </div>

      {!none && (
        <div className="grid grid-3">
          <Groups title="By market" head="Market" list={h.markets} name={(g) => g.name} />
          <Groups title="By model" head="Model" list={h.models} name={(g) => `Model ${g.name}`} empty="No trade of the bot in this selection." />
          <Groups title="How they closed" head="Closed by" list={h.reasons} name={(g) => REASONS[g.name as keyof typeof REASONS] ?? g.name} />
        </div>
      )}

      <Card title={`Closed trades (${h.count.toLocaleString("en-US")})`}>
        {none ? <div className="empty">No trade was closed in this selection.</div> : (
          <>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Closed</th><th>Market</th><th>Side</th><th className="num">Lots</th><th className="num">Entry</th><th className="num">Exit</th><th>Closed by</th><th className="num">Open for</th><th className="num">Costs</th><th className="num">Net</th></tr></thead>
                <tbody>
                  {h.trades.map((t) => (
                    <tr key={t.id}>
                      <td className="small muted">{when(t.closedAt)}</td>
                      <td>{t.symbol}{!t.bot && <span className="muted small"> own trade</span>}</td>
                      <td><SideBadge side={t.side} model={t.model} /></td>
                      <td className="num">{number(t.lots)}</td>
                      <td className="num">{price(t.open)}</td>
                      <td className="num">{price(t.close)}</td>
                      <td className="small">{REASONS[t.reason]}{t.part && <span className="muted"> (part)</span>}</td>
                      <td className="num small">{!t.openedAt ? "—" : t.closedAt - t.openedAt < 60_000 ? "under 1 min" : duration((t.closedAt - t.openedAt) / 60_000)}</td>
                      <td className="num small muted">{t.costs ? signedMoney(t.costs) : "0.00"}</td>
                      <td className={`num ${tone(t.net)}`}>{signedMoney(t.net)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {h.count > h.trades.length && (
              <div className="row wrap" style={{ marginTop: 12 }}>
                <button className="btn" onClick={() => setLimit(h.trades.length + MORE)}>Show more</button>
                <span className="small muted">{plural(h.trades.length, "trade")} of {h.count.toLocaleString("en-US")}</span>
              </div>
            )}
          </>
        )}
      </Card>

      {h.isBalance && h.money.length > 0 && (
        <Card title="Paid in and taken out">
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>When</th><th>What</th><th className="num">Amount</th></tr></thead>
              <tbody>
                {h.money.map((m, i) => (
                  <tr key={`${m.time}-${i}`}>
                    <td className="small muted">{when(m.time)}</td>
                    <td>{KINDS[m.kind]}{m.text && m.text.toLowerCase() !== m.kind && <span className="muted small"> {m.text}</span>}</td>
                    <td className={`num ${tone(m.amount)}`}>{signedMoney(m.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </>
  );
}

const side = (g: Mt5Group): ReactNode => (g.trades ? <>{plural(g.trades, "trade")}, {share(g)} won, <span className={tone(g.net)}>{signedMoney(g.net)}</span></> : "none");

function Row({ name, v }: { name: string; v: number | null }) {
  return <><dt>{name}</dt><dd className={tone(v)}>{v === null ? "—" : v ? signedMoney(v) : "0.00"}</dd></>;
}

function Groups({ title, head, list, name, empty }: { title: string; head: string; list: Mt5Group[]; name: (g: Mt5Group) => string; empty?: string }) {
  return (
    <Card title={title}>
      {!list.length ? <div className="empty">{empty}</div> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>{head}</th><th className="num">Trades</th><th className="num">Won</th><th className="num">Net</th></tr></thead>
            <tbody>{list.map((g) => <tr key={g.name}><td>{name(g)}</td><td className="num">{g.trades}</td><td className="num">{share(g)}</td><td className={`num ${tone(g.net)}`}>{signedMoney(g.net)}</td></tr>)}</tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

// What each day (or month) with closed trades made: up from the line, or down from it.
function Bars({ list }: { list: Mt5Group[] }) {
  const [at, setAt] = useState(-1);
  const high = Math.max(0, ...list.map((g) => g.net)), low = Math.min(0, ...list.map((g) => g.net)), span = high - low || 1;
  const g = list[at] ?? list[list.length - 1];
  return (
    <figure className="mt5-bars" onMouseLeave={() => setAt(-1)}>
      <figcaption className="small"><span className="muted">{dayName(g.name)}</span> <b className={tone(g.net)}>{signedMoney(g.net)}</b> <span className="muted">{plural(g.trades, "trade")}, {g.wins} won</span></figcaption>
      <div className="mt5-bars-plot">
        <span className="mt5-bars-zero" style={{ top: `${(high / span) * 100}%` }} aria-hidden />
        {list.map((d, i) => (
          <button key={d.name} type="button" className={i === at ? "on" : ""} onMouseEnter={() => setAt(i)} onFocus={() => setAt(i)} onClick={() => setAt(i)}
                  aria-label={`${dayName(d.name)}: ${signedMoney(d.net)}, ${plural(d.trades, "trade")}, ${d.wins} won`}>
            <span className={d.net >= 0 ? "gain" : "loss"} style={d.net >= 0 ? { top: `${((high - d.net) / span) * 100}%`, height: `${(d.net / span) * 100}%` } : { top: `${(high / span) * 100}%`, height: `${(-d.net / span) * 100}%` }} />
          </button>
        ))}
      </div>
      <div className="row small muted"><span>{dayName(list[0].name)}</span><span className="spacer" />{list.length > 1 && <span>{dayName(list[list.length - 1].name)}</span>}</div>
    </figure>
  );
}
