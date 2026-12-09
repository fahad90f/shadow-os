"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Why this setup: the setup drawn on the Strategy chart, explained point by
// point (the marks 1, 2, BOS, 3 and test, the boxes) with every condition of
// its model and whether it is met, the entry, the stop, the target and where
// it stands now. The steps come from lib/explain.ts.
import { useState } from "react";
import { explainSetup, type StepState } from "@/lib/explain";
import type { AppState, SetupView } from "@/lib/view";
import { Card } from "./ui";

const ICON: Record<StepState, string> = { done: "✓", waiting: "…", failed: "✕", info: "i" };
const TONE: Record<StepState, string> = { done: "up", waiting: "accent-text", failed: "down", info: "muted" };
const SAY: Record<StepState, string> = { done: "met", waiting: "waiting", failed: "failed", info: "note" };

export function SetupExplain({ state, setup, interval }: { state: AppState; setup: SetupView; interval: string }) {
  const [open, setOpen] = useState(true);
  const bull = setup.direction === "bullish";
  const side = bull ? "BUY" : "SELL";
  // The signal's planned entry, stop and target while this setup waits for its retest.
  const sig = state.signal;
  const planned = sig.state === "ready" && sig.strategy === setup.modelName && sig.action !== "hold"
    ? { entry: sig.entry, stop: sig.stop, takeProfit: sig.takeProfit } : null;
  const steps = explainSetup(setup, { sbt: state.settings.sbt, validation: state.validation, planned });
  return (
    <Card
      title={<>Why this setup: {setup.modelName} <span className={`badge ${bull ? "up" : "down"}`}>{side}</span>
        <span className="tiny muted">{state.chart.symbol} · {interval} strategy</span></>}
      right={<button className="btn small ghost" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? "Hide" : "Show"}</button>}>
      <p className="small dim" style={{ lineHeight: 1.5, marginBottom: open ? 8 : 0 }}>
        {setup.model === 61
          ? <>The point: two candles closed {bull ? "above the confirmed LH" : "below the confirmed HL"}, so the structure shifted {bull ? "up" : "down"} and the
            strategy {bull ? "buys" : "sells"} at the next candle&apos;s open, with the stop beyond the nearest PD array and the target 1R (1:1). Every step below
            is on the chart with its mark. ✓ met · … waiting · ✕ failed · i note.</>
          : <>The point: the structure broke {bull ? "up" : "down"} through Level 1, so the strategy {bull ? "buys" : "sells"} when the price comes
            back to the {setup.zoneName} (the shaded box), with the stop beyond it and the target at Level 3. Every step below is on the chart
            with its mark. ✓ met · … waiting · ✕ failed · i note.</>}
      </p>
      {open && (
        <ol className="why">
          {steps.map((s, i) => (
            <li key={i} className="why-row">
              <span className={`why-icon ${TONE[s.state]}`} title={SAY[s.state]} aria-label={SAY[s.state]}>{ICON[s.state]}</span>
              <div>
                <span className="why-title">{s.title}</span>
                <span className="dim"> {s.text}</span>
              </div>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}
