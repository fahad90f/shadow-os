"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Changing the stop of one trade, or of the same change on several: back to the
// first stop, to break-even, to a trailing stop, or to the account's own rules.
// Every trade's new stop is shown before it is made.
import { useState } from "react";
import { price } from "@/lib/format";
import { TRAIL_R_MAX, TRAIL_R_MIN, type StopMode } from "@/lib/trail";
import { callAdmin, Dialog, type OpenTrade, type Say } from "./parts";
import { MODE_NAME, preview, riskOf, rOf, rText } from "./stops";

const CHOICES: { mode: StopMode; title: string; text: string }[] = [
  { mode: "sl", title: "First stop loss", text: "Back to where the trade opened with it." },
  { mode: "be", title: "Break-even", text: "At the entry. If the price turns back, nothing is lost." },
  { mode: "trail", title: "Trailing stop", text: "Follows the price from now on and never moves back." },
  { mode: "auto", title: "Automatic", text: "The account's own rules move it again (Risk settings)." },
];
const DISTANCES = [0.25, 0.5, 1, 1.5, 2];
const keyOf = (t: OpenTrade) => `${t.user}#${t.p.id}`;

export function StopDialog({ trades, others, update, expired, toast, onClose }: {
  trades: OpenTrade[]; others: OpenTrade[]; // others: the same trade on the accounts not chosen
  update: (body: Record<string, unknown>) => void; expired: () => void; toast: Say; onClose: (done: boolean) => void;
}) {
  const [mode, setMode] = useState<StopMode | null>(null);
  const [r, setR] = useState("1");
  const [everywhere, setEverywhere] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Record<string, string>>({});
  const list = everywhere ? [...trades, ...others] : trades;
  const first = trades[0].p;
  const distance = Number(r);
  const plan = list.map((t) => ({ t, ...(mode ? preview(t.p, mode, distance) : { stop: t.p.stop, error: "" }) }));
  const doable = mode ? plan.filter((x) => !x.error) : [];
  const same = trades.every((t) => t.p.symbol === first.symbol && t.p.side === first.side);
  const label = !mode ? "Change stop" : mode === "auto" ? "Give back to the rules" : `${mode === "trail" ? "Start trailing" : "Move the stop"}${doable.length > 1 ? ` on ${doable.length} trades` : ""}`;

  const save = async () => {
    if (!mode || !doable.length || busy) return;
    setBusy(true);
    setFailed({});
    const a = await callAdmin("positions", { mode, r: distance, trades: doable.map(({ t }) => ({ user: t.user, id: t.p.id })) });
    setBusy(false);
    if (a.status === 401) return expired();
    if (Array.isArray(a.body.accounts)) update(a.body);
    const results = (Array.isArray(a.body.results) ? a.body.results : []) as { user: string; id: number; error: string }[];
    const wrong = results.filter((x) => x.error);
    if (!results.length) return setFailed({ "": a.error || "Nothing was changed; try again." });
    const done = results.length - wrong.length;
    if (done) toast(`${done === 1 ? "The stop is" : `${done} stops are`} set: ${MODE_NAME[mode].toLowerCase()}${mode === "trail" ? ` at ${distance}R` : ""}.`, "success");
    if (!wrong.length) return onClose(true);
    setFailed(Object.fromEntries(wrong.map((x) => [`${x.user}#${x.id}`, x.error])));
  };

  return (
    <Dialog wide title="Change stop" onClose={() => onClose(false)}
            sub={same ? `${first.name} ${first.side === "buy" ? "buy" : "sell"}${first.interval ? `, ${first.interval}` : ""} · ${trades.length === 1 ? trades[0].user : `${trades.length} accounts`}` : `${trades.length} trades`}
            footer={<>
              {failed[""] && <p className="adm-error" role="alert">{failed[""]}</p>}
              <button type="button" className="adm-btn" onClick={() => onClose(false)}>Cancel</button>
              <button type="button" className="adm-btn primary" disabled={!doable.length || busy} onClick={() => void save()}>{busy ? <span className="spin" /> : label}</button>
            </>}>
      {trades.length === 1 && (
        <dl className="adm-facts">
          <div><dt>Entry</dt><dd>{price(first.entry)}</dd></div>
          <div><dt>Price</dt><dd>{price(first.price)} <small>{rText(rOf(first, first.price))}</small></dd></div>
          <div><dt>Stop now</dt><dd>{price(first.stop)} <small>{rText(rOf(first, first.stop))}</small></dd></div>
          <div><dt>Target</dt><dd>{price(first.takeProfit)} <small>{rText(rOf(first, first.takeProfit))}</small></dd></div>
        </dl>
      )}
      <div className="adm-choices" role="radiogroup" aria-label="Where the stop goes">
        {CHOICES.map((c) => (
          <label key={c.mode} className={`adm-choice${mode === c.mode ? " on" : ""}`}>
            <input type="radio" name="stop-mode" checked={mode === c.mode} onChange={() => { setMode(c.mode); setFailed({}); }} />
            <span><b>{c.title}</b><small>{c.text}</small></span>
          </label>
        ))}
      </div>
      {mode === "trail" && (
        <div className="adm-distance">
          <span className="adm-field-name">Distance behind the price</span>
          <div className="adm-seg" role="group" aria-label="Distance behind the price">
            {DISTANCES.map((d) => <button key={d} type="button" className={distance === d ? "on" : ""} onClick={() => setR(String(d))}>{d}R</button>)}
          </div>
          <label className="adm-inline"><input className="adm-input mono" type="number" inputMode="decimal" step="0.05" min={TRAIL_R_MIN} max={TRAIL_R_MAX} aria-label="Distance in R" value={r} onChange={(e) => setR(e.target.value)} /> R</label>
          <small>1R is the distance from the entry to the first stop{trades.length === 1 || same ? `: ${price(riskOf(first))} here` : ""}.</small>
        </div>
      )}
      {others.length > 0 && (
        <label className="adm-also"><input type="checkbox" className="adm-check" checked={everywhere} onChange={(e) => setEverywhere(e.target.checked)} />
          <span>Also on the {others.length === 1 ? "other account" : `${others.length} other accounts`} with this trade <small>{others.map((t) => t.user).join(", ")}</small></span></label>
      )}
      {mode && (
        <div className="adm-scroll adm-plan">
          <table className="adm-table compact">
            <thead><tr><th>Account</th><th className="num">Stop now</th><th className="num">New stop</th><th /></tr></thead>
            <tbody>
              {plan.map(({ t, stop, error }) => {
                const why = failed[keyOf(t)] || error;
                return (
                  <tr key={keyOf(t)}>
                    <td><strong>{t.user}</strong>{!same && <small> {t.p.name}</small>}</td>
                    <td className="num">{price(t.p.stop)}</td>
                    <td className="num">{why ? "—" : <>{price(stop)} <small>{rText(rOf(t.p, stop))}</small></>}</td>
                    <td className={why ? "why down" : "why dim"}>{why || (mode === "auto" ? "stays, then follows the rules" : mode === "trail" ? `then ${distance}R behind` : "stays there until you change it")}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {mode && mode !== "auto" && <p className="adm-text small">Worked out at the last price known here. The stop is set at the price of the moment you confirm, and the account&apos;s own rules leave it alone from then on.</p>}
    </Dialog>
  );
}
