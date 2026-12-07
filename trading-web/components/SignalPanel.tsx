"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// The setup the strategy is watching or trading, by the rules, and the AI
// team's view when it was asked for one (shown only: it never decides).
import { useState } from "react";
import { useApp } from "./StateProvider";
import { Card, SideBadge } from "./ui";
import { price, number, ago } from "@/lib/format";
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
      {!s ? (
        <div className="empty">
          {state.validation && !state.validation.passed && state.validation.note
            ? <>Newest structure: WAIT. {state.validation.note}</>
            : <>No setup yet. The strategy is watching {state.quote.name} {state.settings.interval} for a 1-2-3 with a break of structure.</>}
        </div>
      ) : (
        <div className="col" style={{ gap: 10 }}>
          <div className="row wrap">
            <strong>{s.modelName}</strong>
            <span className="muted">·</span>
            <span className="dim">{s.direction === "bullish" ? "Bullish" : "Bearish"}</span>
            <span className={`badge ${s.status === "entered" || s.status === "triggered" ? "accent" : s.status === "target" ? "up" : s.status === "stopped" || s.status === "invalidated" ? "down" : ""}`}>
              {STATUS[s.status] ?? s.status}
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
