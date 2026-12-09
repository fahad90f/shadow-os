"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// The setup the strategy is watching or trading, by the rules, and the AI
// team's view when it was asked for one (shown only: it never decides).
import { useState } from "react";
import { useApp } from "./StateProvider";
import { Card, SideBadge } from "./ui";
import { price, number, ago, stamp, signedMoney } from "@/lib/format";
import type { AppState } from "@/lib/view";

const STATUS: Record<string, string> = {
  armed: "Waiting for the retest", triggered: "Retest confirmed: entry at the next open", entered: "Entered",
  target: "Target reached", stopped: "Stopped", invalidated: "Invalidated", skipped: "Not taken", expired: "Expired", wait: "WAIT",
};

export function SignalPanel({ state, onReview }: { state: AppState; onReview?: () => void }) {
  const { act, toast } = useApp();
  const [placing, setPlacing] = useState(false);
  const s = state.sbt;
  const sig = state.signal;
  const review = state.review && s && state.review.setupId === s.id ? state.review : null;
  const place = async () => {
    setPlacing(true);
    const error = await act("place");
    setPlacing(false);
    toast(error || "Placed on the paper account.", error ? "error" : "success");
  };
  return (
    <Card title="SBT signal" right={s ? <SideBadge side={s.direction === "bullish" ? "buy" : "sell"} model={s.label} /> : null}>
      {state.inTrade && <InTrade state={state} />}
      {state.inTrade && (
        <p className="small muted" style={{ margin: "12px 0 6px" }}>On {state.settings.interval}, this browser&apos;s strategy timeframe:</p>
      )}
      {!s ? <Searching state={state} /> : (
        <div className="col" style={{ gap: 10 }}>
          <div className="row wrap">
            <strong>{s.modelName}</strong>
            <span className="muted">·</span>
            <span className="dim">{s.direction === "bullish" ? "Bullish" : "Bearish"}</span>
            <span className={`badge ${s.status === "entered" || s.status === "triggered" ? "accent" : s.status === "target" ? "up" : s.status === "stopped" || s.status === "invalidated" ? "down" : ""}`}>
              {s.model === 61 && s.status === "armed" ? "MSS: waiting for the 2nd candle"
                : s.model === 61 && s.status === "triggered" ? "MSS confirmed: entry at the next open"
                : STATUS[s.status] ?? s.status}
            </span>
            {s.shiftedFrom && <span className="badge accent" title={`SBT Model ${s.shiftedFrom} ${s.shiftedOnStop ? "was stopped out" : "was invalidated"}: the structure carries on as SBT Model ${s.label}.`}>taken over from Model {s.shiftedFrom}{s.shiftedOnStop ? " (stopped out)" : ""}</span>}
          </div>
          {sig.note && <p className="small dim">{sig.note}</p>}
          <dl className="kv">
            <dt>Level 1</dt><dd>{price(s.level1?.price)}</dd>
            <dt>Level 2</dt><dd>{price(s.level2?.price)}</dd>
            <dt>BOS</dt><dd>{price(s.bos?.price)}</dd>
            <dt>Level 3{s.level3Confirmed ? "" : " (forming)"}</dt><dd>{price(s.level3?.price)}</dd>
            <dt>Level 3 body</dt><dd>{price(s.level3Body)}</dd>
            <dt>{s.zoneName}</dt><dd>{price(s.zone.bottom)} – {price(s.zone.top)}</dd>
            <dt>Entry</dt><dd>{price(sig.entry)}</dd>
            <dt>Stop loss</dt><dd className="down">{price(sig.stop)}</dd>
            <dt>Take profit{Math.abs(sig.takeProfit - s.level3Body) < 1e-12 ? " (Level 3 body)" : ""}</dt><dd className="up">{price(sig.takeProfit)}</dd>
            <dt>Reward / risk</dt><dd>{number(sig.rewardRisk, 2)}</dd>
          </dl>
          <p className="small dim" style={{ lineHeight: 1.5 }}>{sig.reasoning}</p>
          {s.outcome && <p className="small"><strong>Outcome:</strong> {s.outcome}</p>}
          {review ? (
            <div className={`notice ${review.confirmed ? "info" : ""}`}>
              AI team ({review.agreeing} of {review.voters} agree, confidence {number(review.confidence, 0)}): {review.confirmed ? "agrees" : "does not agree"}. Shown only: the rules decide.
              <span className="muted"> · {ago(review.time, state.now)}</span>
            </div>
          ) : null}
          <div className="row wrap">
            {onReview && <button className="btn" onClick={onReview} disabled={!state.ai.hasKey || !["armed", "triggered", "entered"].includes(s.status)}
                                 title={state.ai.hasKey ? "Ask the AI team to review this setup (shown only)" : "No NVIDIA_API_KEY on the server"}>Review setup now</button>}
            <button className="btn primary" onClick={place} disabled={!sig.placeable || placing}
                    title={sig.placeable ? "Place this trade on the paper account" : sig.traded ? "Placed already" : "No entry to place"}>
              {placing ? <span className="spin" /> : null} Place paper trade
            </button>
          </div>
        </div>
      )}
      {state.chart.interval !== state.settings.interval && (
        <p className="small muted" style={{ marginTop: 8 }}>Your chart shows {state.chart.interval}; the strategy runs on {state.settings.interval} (Settings → Strategy timeframe); its levels are drawn on your chart.</p>
      )}
    </Card>
  );
}

// An open trade on this market, made on another strategy timeframe (each
// browser trades its own), from the setup kept with it: why it was taken and
// where it stands. Its levels are drawn on the chart.
function InTrade({ state }: { state: AppState }) {
  const t = state.inTrade!;
  const p = state.positions.find((x) => x.id === t.positionId);
  if (!p) return null;
  const s = t.setup;
  const bull = p.side === "buy";
  const risk = Math.abs(p.entry - p.stop);
  return (
    <div className="col" style={{ gap: 10 }}>
      <div className="row wrap">
        <strong>{s?.modelName ?? (p.model ? `SBT Model ${p.model}` : "Paper trade")}</strong>
        <span className="muted">·</span>
        <span className="dim">{bull ? "Bullish" : "Bearish"}</span>
        <span className={`badge ${bull ? "up" : "down"}`}>In the trade</span>
        {p.interval && <span className="badge accent">{p.interval} strategy</span>}
      </div>
      <dl className="kv">
        {s && (
          <>
            <dt>Level 1</dt><dd>{price(s.level1?.price)}</dd>
            <dt>Level 2</dt><dd>{price(s.level2?.price)}</dd>
            <dt>BOS</dt><dd>{price(s.bos?.price)}{s.bos?.time ? <span className="muted"> · {stamp(s.bos.time)}</span> : null}</dd>
            <dt>Level 3</dt><dd>{price(s.level3?.price)}</dd>
            <dt>{s.zoneName}</dt><dd>{price(s.zone.bottom)} – {price(s.zone.top)}</dd>
          </>
        )}
        <dt>Entry</dt><dd>{price(p.entry)} <span className="muted">· {stamp(p.openedAt)}</span></dd>
        <dt>Stop loss</dt><dd className="down">{price(p.stop)}</dd>
        <dt>Take profit</dt><dd className="up">{price(p.takeProfit)}</dd>
        <dt>Reward / risk</dt><dd>{risk > 0 && p.takeProfit > 0 ? number(Math.abs(p.takeProfit - p.entry) / risk, 2) : "—"}</dd>
        <dt>Open P&amp;L</dt><dd className={p.pnl >= 0 ? "up" : "down"}>{signedMoney(p.pnl)}</dd>
      </dl>
      {p.reasoning && <p className="small dim" style={{ lineHeight: 1.5 }}>{p.reasoning.replace(/^\[[^\]]*\]\s*/, "")}</p>}
      {p.interval && p.interval !== state.settings.interval && (
        <p className="small muted">Opened by the {p.interval} strategy (a browser trading {p.interval}); its levels, stop and target are drawn on your chart.</p>
      )}
    </div>
  );
}

// Nothing in play: an invalidated setup is off the chart at once, and the
// strategy looks for a new structure on every closed candle. What the newest
// structure gave: a WAIT, the models invalidated on it, or none that applies.
function Searching({ state }: { state: AppState }) {
  const check = state.validation;
  const newest = check && check.time > 0 ? state.setups.filter((x) => x.bos?.time === check.time && x.direction === check.direction) : [];
  const head = check && check.time > 0
    ? `Newest structure: ${check.direction} BOS, ${stamp(check.time)}`
    : "";
  return (
    <div className="col" style={{ gap: 6 }}>
      <p className="small">No setup in play. The strategy looks for a new 1-2-3 with a break of structure on {state.quote.name} {state.settings.interval} at every closed candle.</p>
      {head && (check!.enabled && !check!.passed && check!.note ? (
        <p className="small dim">{head}: WAIT. {check!.note}</p>
      ) : newest.length ? (
        <div className="col small dim" style={{ gap: 2 }}>
          <span>{head}:</span>
          {newest.slice(0, 5).map((x) => <span key={x.id}>{x.modelName} {STATUS[x.status]?.toLowerCase() ?? x.status}{x.note ? `: ${x.note}` : ""}</span>)}
        </div>
      ) : (
        <p className="small dim">{head}: no SBT model applies to it.</p>
      ))}
    </div>
  );
}

export function RiskChecks({ state }: { state: AppState }) {
  const sig = state.signal;
  return (
    <Card title="Risk rules" right={sig.checks.length ? <span className={`badge ${sig.allowed ? "up" : "down"}`}>{sig.allowed ? "PASS" : "BLOCK"}</span> : null}>
      {!sig.checks.length ? <div className="empty">Weighed when there is a setup.</div> : (
        <div className="col" style={{ gap: 6 }}>
          {sig.checks.map((c) => (
            <div key={c.name} className="row small" style={{ alignItems: "flex-start" }}>
              <span className={c.passed ? "up" : "down"} style={{ width: 14 }}>{c.passed ? "✓" : "✕"}</span>
              <span style={{ flex: 1 }}><strong>{c.name}</strong> <span className="muted">{c.detail}</span></span>
            </div>
          ))}
          {!sig.allowed && sig.riskReason && <p className="small down">{sig.riskReason}</p>}
        </div>
      )}
    </Card>
  );
}
