"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Changing the result of closed trades: as it would have been with the first
// stop, with break-even, or with a trailing stop, or the original result again.
// The server follows each trade on the real prices (lib/edittrade.ts); what it
// would become is shown for every trade before anything is changed.
import { useEffect, useState } from "react";
import { BE_PCT_MAX, BE_PCT_MIN, ruleText, type EditMode } from "@/lib/edited";
import type { Preview } from "@/lib/edittrade";
import { price, signedMoney, stamp } from "@/lib/format";
import { TRAIL_R_MAX, TRAIL_R_MIN } from "@/lib/trail";
import type { TradeView } from "@/lib/view";
import { callAdmin, Dialog, REASON, tone, type Say } from "./parts";

const CHOICES: { mode: EditMode; title: string; text: string }[] = [
  { mode: "sl", title: "First stop loss", text: "As if its stop had stayed where the trade opened with it." },
  { mode: "be", title: "Break-even", text: "As if the stop had moved to the entry part of the way to the target." },
  { mode: "trail", title: "Trailing stop", text: "As if the stop had followed the price once in profit." },
  { mode: "original", title: "Original result", text: "What the trade really made, before it was changed here." },
];
const SHARES = [25, 50, 75], DISTANCES = [0.5, 1, 1.5, 2];
const keyOf = (r: { user: string; id: number }) => `${r.user}#${r.id}`;
const reason = (r: string) => REASON[r] ?? r;

export function ResultDialog({ user, trades, update, expired, toast, onClose }: {
  user: string; trades: TradeView[]; update: (body: Record<string, unknown>) => void; expired: () => void; toast: Say; onClose: (done: boolean) => void;
}) {
  const [mode, setMode] = useState<EditMode | null>(null);
  const [share, setShare] = useState("50");
  const [r, setR] = useState("1");
  const [seen, setSeen] = useState<{ of: string; rows: Preview[]; others: Preview[] } | null>(null);
  const [everywhere, setEverywhere] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [failed, setFailed] = useState<Record<string, string>>({});
  const one = trades.length === 1 ? trades[0] : null;
  const value = mode === "be" ? Number(share) : mode === "trail" ? Number(r) : 0;
  const fits = mode === "be" ? value >= BE_PCT_MIN && value <= BE_PCT_MAX : mode === "trail" ? value >= TRAIL_R_MIN && value <= TRAIL_R_MAX : mode !== null;
  const asked = mode && fits ? `${mode}:${value}` : "";

  useEffect(() => {
    if (!asked) return;
    let on = true;
    const [m, v] = asked.split(":");
    const later = setTimeout(async () => {
      const a = await callAdmin("trades", { action: "preview", mode: m, value: Number(v), trades: trades.map((t) => ({ user, id: t.id })) });
      if (!on) return;
      if (a.status === 401) return expired();
      if (a.error) return setError(a.error);
      setSeen({ of: asked, rows: a.body.rows as Preview[], others: a.body.others as Preview[] });
    }, 250);
    return () => { on = false; clearTimeout(later); };
  }, [asked, trades, user, expired]);

  const ready = seen?.of === asked && asked ? seen : null;
  const others = ready?.others ?? [];
  const list = ready ? [...ready.rows, ...(everywhere ? others : [])] : [];
  const doable = list.filter((x) => x.then && !failed[keyOf(x)]);
  const choices = CHOICES.filter((c) => c.mode !== "original" || trades.some((t) => t.edited));
  const choose = (m: EditMode) => { setMode(m); setError(""); setFailed({}); };
  const label = doable.length > 1 ? `Change ${doable.length} trades` : "Change result";

  const save = async () => {
    if (!mode || !doable.length || busy) return;
    setBusy(true);
    setError("");
    const a = await callAdmin(`trades?user=${encodeURIComponent(user)}`, { action: "edit", mode, value, trades: doable.map((x) => ({ user: x.user, id: x.id })) });
    setBusy(false);
    if (a.status === 401) return expired();
    if (Array.isArray(a.body.trades)) update(a.body);
    const results = (Array.isArray(a.body.results) ? a.body.results : []) as { user: string; id: number; error: string }[];
    if (!results.length) return setError(a.error || "Nothing was changed; try again.");
    const wrong = results.filter((x) => x.error), done = results.length - wrong.length;
    if (done) toast(`${done === 1 ? "The trade's result is" : `${done} results are`} changed: ${ruleText(mode, value)}.`, "success");
    if (!wrong.length) return onClose(true);
    setFailed(Object.fromEntries(wrong.map((x) => [keyOf(x), x.error])));
  };

  return (
    <Dialog wide title="Change result" onClose={() => onClose(false)}
            sub={one ? `${one.name} ${one.side}${one.interval ? `, ${one.interval}` : ""} · ${user}` : `${trades.length} trades of ${user}`}
            footer={<>
              {error && <p className="adm-error" role="alert">{error}</p>}
              <button type="button" className="adm-btn" onClick={() => onClose(false)}>Cancel</button>
              <button type="button" className="adm-btn primary" disabled={!doable.length || busy} onClick={() => void save()}>{busy ? <span className="spin" /> : label}</button>
            </>}>
      {one && (
        <dl className="adm-facts">
          <div><dt>Entry</dt><dd>{price(one.entry)}</dd></div>
          <div><dt>First stop</dt><dd>{one.firstStop > 0 ? price(one.firstStop) : "none"}</dd></div>
          <div><dt>Target</dt><dd>{one.takeProfit > 0 ? price(one.takeProfit) : "none"}</dd></div>
          <div><dt>Closed by</dt><dd>{reason(one.reason)} <small className={tone(one.pnl)}>{signedMoney(one.pnl)}</small></dd></div>
        </dl>
      )}
      {one?.edited && <p className="adm-text small">Changed on {stamp(one.edited.at)}: {ruleText(one.edited.mode, one.edited.value)}. It had really closed by {reason(one.edited.reason).toLowerCase()} at {price(one.edited.exit)}, {signedMoney(one.edited.pnl)}.</p>}
      <div className={`adm-choices${choices.length === 3 ? " three" : ""}`} role="radiogroup" aria-label="How the trade would have been closed">
        {choices.map((c) => (
          <label key={c.mode} className={`adm-choice${mode === c.mode ? " on" : ""}`}>
            <input type="radio" name="result-mode" checked={mode === c.mode} onChange={() => choose(c.mode)} />
            <span><b>{c.title}</b><small>{c.text}</small></span>
          </label>
        ))}
      </div>
      {mode === "be" && (
        <div className="adm-distance">
          <span className="adm-field-name">Moves to the entry at</span>
          <div className="adm-seg" role="group" aria-label="Share of the way to the target">
            {SHARES.map((s) => <button key={s} type="button" className={value === s ? "on" : ""} onClick={() => setShare(String(s))}>{s}%</button>)}
          </div>
          <label className="adm-inline"><input className="adm-input mono" type="number" inputMode="decimal" step="5" min={BE_PCT_MIN} max={BE_PCT_MAX} aria-label="Percent of the way to the target" value={share} onChange={(e) => setShare(e.target.value)} /> %</label>
          <small>{fits ? "Of the way from the entry to the target." : `Between ${BE_PCT_MIN} and ${BE_PCT_MAX} %.`}</small>
        </div>
      )}
      {mode === "trail" && (
        <div className="adm-distance">
          <span className="adm-field-name">Starts at, and stays behind by</span>
          <div className="adm-seg" role="group" aria-label="Trailing distance">
            {DISTANCES.map((d) => <button key={d} type="button" className={value === d ? "on" : ""} onClick={() => setR(String(d))}>{d}R</button>)}
          </div>
          <label className="adm-inline"><input className="adm-input mono" type="number" inputMode="decimal" step="0.05" min={TRAIL_R_MIN} max={TRAIL_R_MAX} aria-label="Distance in R" value={r} onChange={(e) => setR(e.target.value)} /> R</label>
          <small>{fits ? `At ${value}R in profit the stop locks +${value}R, then follows the best price ${value}R behind.` : `Between ${TRAIL_R_MIN} and ${TRAIL_R_MAX} R.`}</small>
        </div>
      )}
      {asked && !ready && !error && <div className="adm-empty" role="status"><span className="spin" /><span>Following the trade on the real prices…</span></div>}
      {others.length > 0 && (
        <label className="adm-also"><input type="checkbox" className="adm-check" checked={everywhere} onChange={(e) => setEverywhere(e.target.checked)} />
          <span>Also on the {others.length === 1 ? "other account" : `${others.length} other accounts`} with this trade <small>{others.map((o) => o.user).join(", ")}</small></span></label>
      )}
      {ready && (
        <div className="adm-scroll adm-plan">
          <table className="adm-table compact">
            <thead><tr><th>{one ? "Account" : "Trade"}</th><th>Now</th><th>Would be</th><th className="num">Balance</th></tr></thead>
            <tbody>
              {list.map((x) => {
                const why = failed[keyOf(x)] || x.error;
                return (
                  <tr key={keyOf(x)}>
                    <td><strong>{one ? x.user : x.name}</strong>{!one && <small> {x.interval}</small>}</td>
                    <td data-label="Now">{reason(x.now.reason)} <small className={tone(x.now.pnl)}>{signedMoney(x.now.pnl)}</small></td>
                    {why || !x.then ? <td className="why down" colSpan={2}>{why}</td> : (
                      <>
                        <td data-label="Would be">{reason(x.then.reason)} <small className={tone(x.then.pnl)}>{signedMoney(x.then.pnl)}</small>
                          <small className="adm-under">at {price(x.then.exit)}, {stamp(x.then.closedAt)}{x.overlaps > 0 ? `. ${x.overlaps === 1 ? "A later trade was" : `${x.overlaps} later trades were`} taken before then` : ""}</small></td>
                        <td data-label="Balance" className={`num ${tone(x.then.pnl - x.now.pnl)}`}>{signedMoney(x.then.pnl - x.now.pnl)}</td>
                      </>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="adm-text small">The result comes from the real one-minute prices and cannot be typed in. The trade is marked as edited wherever it is listed, and its original result can be put back. Only this site&apos;s record changes, not a trade already closed on cTrader or MT5.</p>
    </Dialog>
  );
}
