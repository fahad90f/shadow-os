"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// AI Analysis: the team's review of the setup (only when asked, shown only),
// the shared structure validation, the risk rules and the activity log.
import { useState } from "react";
import { runReview, type ReviewProgress } from "@/components/review";
import { RiskChecks, SignalPanel } from "@/components/SignalPanel";
import { useApp } from "@/components/StateProvider";
import { Card, MarketBar, Notices, SideBadge } from "@/components/ui";
import { clock, number, stamp } from "@/lib/format";

const KIND_TONE: Record<string, string> = { signal: "accent", trade: "up", risk: "warn", error: "down", info: "" };

export default function AnalysisPage() {
  const { state, refresh, toast } = useApp();
  const [progress, setProgress] = useState<ReviewProgress | null>(null);
  const running = progress !== null && !["done", "error"].includes(progress.phase);
  const start = async () => {
    const error = await runReview(setProgress);
    await refresh();
    toast(error || "The AI team's review is in. Shown only: the rules decide.", error ? "error" : "success");
  };
  const review = state?.review && state.sbt && state.review.setupId === state.sbt.id ? state.review : null;
  return (
    <>
      <div className="page">
        <MarketBar />
        <Notices />
        {state && (
          <>
            <div className="grid grid-2" style={{ alignItems: "start" }}>
              <Card title="AI team review" right={
                <button className="btn primary" onClick={start} disabled={running || !state.ai.hasKey || !state.sbt}>
                  {running ? <span className="spin" /> : null} Review setup now
                </button>}>
                <p className="small muted" style={{ lineHeight: 1.5, marginBottom: 10 }}>
                  No AI looks at a setup before it trades: the rules alone open the trade at once. The team reviews a setup only when you
                  ask, and its view is shown only. {!state.ai.hasKey && <strong className="warn">No NVIDIA_API_KEY is set on the server.</strong>}
                </p>
                {progress && running && (
                  <div className="notice info">
                    {progress.phase === "starting" ? "Preparing the snapshot…"
                      : progress.phase === "round1" ? `Asking ${progress.asked} models: ${progress.answered} answered, ${progress.failed} failed…`
                      : progress.phase === "team" ? "Team review: each analyst sees its teammates' calls…" : "Counting the calls…"}
                  </div>
                )}
                {progress?.phase === "error" && <div className="notice error">{progress.message}</div>}
                {!review ? (
                  <div className="empty">{state.sbt ? "This setup has not been reviewed." : "No setup to review yet."}</div>
                ) : (
                  <div className="col" style={{ gap: 10 }}>
                    <div className="row wrap">
                      <SideBadge side={review.action} />
                      <span>{review.confirmed ? "The team agrees" : "The team does not agree"}</span>
                      <span className="muted small">{review.agreeing} of {review.voters} · confidence {number(review.confidence, 0)} · {stamp(review.time)}</span>
                    </div>
                    {review.reasoning && <p className="small dim">{review.reasoning}</p>}
                    <div className="table-wrap">
                      <table className="table">
                        <thead><tr><th>Model</th><th>Seat / role</th><th>Call</th><th className="num">Conf.</th><th>Reasoning</th></tr></thead>
                        <tbody>
                          {review.verdicts.map((v) => (
                            <tr key={`${v.source}:${v.role}`}>
                              <td className="small">{v.source}</td>
                              <td className="small muted">{v.seat || v.role}</td>
                              <td>{v.ok ? <SideBadge side={v.action} /> : <span className="badge down">failed</span>}
                                {v.reviewed && v.firstAction && v.firstAction !== v.action ? <span className="tiny muted"> (was {v.firstAction})</span> : null}</td>
                              <td className="num">{v.ok ? number(v.confidence, 0) : "—"}</td>
                              <td className="small" style={{ whiteSpace: "normal", minWidth: 240 }}>{v.ok ? v.reasoning : v.error}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </Card>
              <div className="col" style={{ gap: 16 }}>
                <SignalPanel state={state} />
                <Card title="Shared structure validation">
                  {!state.validation ? <div className="empty">No break of structure yet.</div> : (
                    <dl className="kv">
                      <dt>Switched on</dt><dd>{state.validation.enabled ? "yes" : "no"}</dd>
                      <dt>Newest structure</dt><dd>{state.validation.direction} · {stamp(state.validation.time)}</dd>
                      <dt>Result</dt>{!state.validation.enabled ? <dd className="muted">not used (switched off: the models decide)</dd>
                        : <dd className={state.validation.passed ? "up" : "warn"}>{state.validation.passed ? "passed" : "WAIT"}</dd>}
                      <dt>Impulse-correction</dt><dd>{state.validation.pattern > 0 ? `pattern ${state.validation.pattern}` : "—"}</dd>
                      <dt>Trend</dt><dd>{state.validation.trend > 0 ? "up" : state.validation.trend < 0 ? "down" : "none yet"}</dd>
                      {state.validation.note && <><dt>Note</dt><dd className="text">{state.validation.note}</dd></>}
                    </dl>
                  )}
                </Card>
                <RiskChecks state={state} />
              </div>
            </div>
            <Card title="Activity log">
              {!state.activity.length ? <div className="empty">Nothing yet.</div> : (
                <div className="log">
                  {state.activity.map((a) => (
                    <div key={a.id} className="log-row">
                      <span className="mono muted">{clock(a.time)}</span>
                      <span><span className={`badge ${KIND_TONE[a.kind] ?? ""}`}>{a.kind}</span></span>
                      <span>{a.text}</span>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </>
        )}
      </div>
    </>
  );
}
