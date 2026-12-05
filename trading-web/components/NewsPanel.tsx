"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// The news filter on the Live Trading page: whether a release holds the
// chart's market back now, and the next releases for the watchlist.
import Link from "next/link";
import { Card } from "./ui";
import { ago, hourMinute, stamp } from "@/lib/format";
import type { AppState, NewsView } from "@/lib/view";

export function ImpactBadge({ impact }: { impact: NewsView["impact"] }) {
  return <span className={`badge ${impact === "high" ? "down" : "warn"}`}>{impact}</span>;
}

export function NewsPanel({ state, limit = 5 }: { state: AppState; limit?: number }) {
  const n = state.news;
  const rules = state.settings.news;
  const settings = <Link className="btn small ghost" href="/settings#news">Settings</Link>;
  if (!rules.enabled)
    return (
      <Card title="News" right={settings}>
        <p className="small muted" style={{ lineHeight: 1.5 }}>The news filter is off: trades are opened around economic news as at any other time.</p>
      </Card>
    );
  const kinds = rules.impact === "high" ? "high impact" : "medium and high impact";
  return (
    <Card title="News" right={<><span className={`badge ${n.held ? "down" : "up"}`}>{n.held ? "no new trades" : "clear"}</span>{settings}</>}>
      <div className="col" style={{ gap: 8 }}>
        {n.held ? (
          <div className="notice">
            No new trade on {state.quote.name} until {hourMinute(n.held.until)}: {n.held.event.impact} impact news,{" "}
            {n.held.event.currency === "All" ? "all currencies" : n.held.event.currency} {n.held.event.title} at {hourMinute(n.held.event.time)}.
          </div>
        ) : (
          <p className="small">No news holds {state.quote.name} back now.</p>
        )}
        <p className="small muted" style={{ lineHeight: 1.5 }}>
          No trade is opened from {rules.before_minutes} min before to {rules.after_minutes} min after {kinds} news that concerns the market.
          Positions already open keep their stop and target.
        </p>
        {n.coming.length ? (
          <div className="col" style={{ gap: 6 }}>
            {n.coming.slice(0, limit).map((e, i) => (
              <div key={`${e.time}-${e.title}-${i}`} className="row small" style={{ alignItems: "flex-start" }}>
                <span className="mono muted" style={{ minWidth: 96 }}>{stamp(e.time)}</span>
                <ImpactBadge impact={e.impact} />
                <span style={{ flex: 1, minWidth: 0 }}>
                  <strong>{e.currency === "All" ? "All" : e.currency}</strong> {e.title}
                  <span className="muted"> · {e.markets.join(", ")}</span>
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="small muted">No more {kinds} news for the watchlist in this week&apos;s calendar.</p>
        )}
        {n.error ? (
          <p className="small down" style={{ lineHeight: 1.5 }}>
            The calendar could not be read ({n.error}).{" "}
            {n.read > 0 ? `The copy read ${ago(n.read, state.now)} is used meanwhile.` : "No copy is kept yet, so no trade is held back around news until it can be read."}
          </p>
        ) : (
          <p className="tiny muted">{n.read > 0 ? `Calendar read ${ago(n.read, state.now)}; times in your time zone.` : "The calendar is read at the bot's next run."}</p>
        )}
      </div>
    </Card>
  );
}
