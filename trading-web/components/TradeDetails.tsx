"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// The full story of one paper trade: the market, the timeframe, the model,
// and every point it went through from Level 1 to the exit, with times.
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useApp } from "./StateProvider";
import { SideBadge } from "./ui";
import { duration, full, number, price, signedMoney, signedPct } from "@/lib/format";
import { ruleText } from "@/lib/edited";
import type { TradeStory } from "@/lib/report";
import { lotUnitName, lotUnits } from "@/lib/market/types";
import { quantity } from "@/lib/format";
import { BASE_PATH } from "@/lib/base";

const COLOR: Record<string, string> = { entry: "var(--accent)", exit: "var(--info)", best: "var(--up)", worst: "var(--down)", bos: "var(--accent)" };

export function TradeDetails({ id, onClose }: { id: number | null; onClose: () => void }) {
  const { state, setSetting, setChart } = useApp();
  const [story, setStory] = useState<TradeStory | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (id === null) return;
    setStory(null);
    setError("");
    fetch(`${BASE_PATH}/api/trades/${id}`, { cache: "no-store" })
      .then(async (r) => {
        const body = await r.json();
        if (!r.ok) throw new Error(body.error || `error ${r.status}`);
        setStory(body as TradeStory);
      })
      .catch((e: Error) => setError(e.message));
  }, [id]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  if (id === null) return null;
  // On the page's body: inside the page it would lie under the price ticker and the top bar.
  return createPortal(
    <div className="dialog-back" onClick={onClose}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label="Trade details" onClick={(e) => e.stopPropagation()}>
        {!story ? (
          <div className="empty">{error ? <span className="down">{error}</span> : <span className="spin" />}</div>
        ) : (
          <div className="col" style={{ gap: 14 }}>
            <div className="row wrap">
              <SideBadge side={story.side} model={story.model} />
              <h3>{story.name} · {story.interval}</h3>
              <span className="spacer" />
              <span className={`badge ${story.open ? "accent" : story.status === "target" ? "up" : story.status === "stop" ? "down" : ""}`}>
                {story.open ? "OPEN" : story.reason === "break_even" ? "BREAK-EVEN" : story.status === "target" ? "TARGET" : story.status === "stop" ? "STOP" : "CLOSED"}
              </span>
            </div>
            <p className="small muted">
              Paper trade #{story.id}{story.model ? ` · ATM Model ${story.model}` : ""}{story.pattern > 0 ? ` · impulse-correction pattern ${story.pattern}` : ""}
            </p>
            {story.edited && (
              <p className="notice small">
                The admin changed this trade&apos;s result: it is shown as with {ruleText(story.edited.mode, story.edited.value)}. It had really closed at {price(story.edited.was.exit)} on {full(story.edited.was.closedAt)}: {signedMoney(story.edited.was.pnl)}.
              </p>
            )}
            <dl className="kv" style={{ gridTemplateColumns: "auto 1fr auto 1fr" }}>
              <dt>Opened</dt><dd>{full(story.openedAt)}</dd>
              <dt>{story.open ? "Still open" : "Closed"}</dt><dd>{story.open ? "—" : full(story.closedAt)}</dd>
              <dt>Entry</dt><dd>{price(story.entry)}</dd>
              <dt>{story.open ? "Price now" : "Exit"}</dt><dd>{price(story.exit)}</dd>
              <dt>Stop</dt><dd>{story.stop > 0 ? price(story.stop) : "none"}</dd>
              <dt>Target</dt><dd>{story.target > 0 ? price(story.target) : "none"}</dd>
              <dt>Lot size</dt><dd>{(story.quantity / lotUnits(story.symbol)).toFixed(2)} lot</dd>
              <dt>Units</dt><dd>{quantity(story.quantity)} {lotUnitName(story.symbol)}</dd>
              <dt>Profit / loss</dt><dd className={story.pnl >= 0 ? "up" : "down"}>{signedMoney(story.pnl)} ({signedPct(story.pnlPct)})</dd>
              <dt>Result in R</dt><dd>{story.r !== null ? `${number(story.r, 2)}R` : "—"}</dd>
              <dt>Duration</dt><dd>{duration(story.durationMinutes)}</dd>
              <dt>Closed because</dt><dd>{story.open ? "—" : story.reasonText}</dd>
              <dt>Highest price</dt><dd>{price(story.high)}</dd>
              <dt>Lowest price</dt><dd>{price(story.low)}</dd>
              {story.zoneTop > 0 && (<><dt>Zone</dt><dd>{price(story.zoneBottom)} – {price(story.zoneTop)}</dd></>)}
            </dl>
            <h4 style={{ fontSize: 14 }}>From point to point</h4>
            {!story.hasSetup && <p className="small muted">Only the entry and exit of this trade are known.</p>}
            <div className="col" style={{ gap: 10 }}>
              {story.events.map((e, i) => (
                <div key={i} className="row" style={{ alignItems: "flex-start" }}>
                  <span className="dot" style={{ color: COLOR[e.kind] ?? "var(--muted)", marginTop: 5 }} />
                  <div style={{ flex: 1 }}>
                    <div className="row small"><strong>{e.title}</strong><span className="spacer" /><span className="mono">{e.price > 0 ? price(e.price) : ""}</span></div>
                    <div className="tiny muted mono">{full(e.time)}</div>
                    {e.detail && <div className="tiny muted">{e.detail}</div>}
                  </div>
                </div>
              ))}
            </div>
            {story.reasoning && <p className="small dim" style={{ lineHeight: 1.5 }}>{story.reasoning}</p>}
            <div className="row">
              <span className="spacer" />
              <button className="btn" onClick={async () => {
                // This browser's chart only; a market that left the watchlist is added back to it.
                const listed = state?.watchlist.some((w) => w.symbol === story.symbol);
                if (!listed && (await setSetting("market", "add", story.symbol))) return;
                await setChart({ symbol: story.symbol, interval: story.interval });
                onClose();
              }}>Open its chart</button>
              <button className="btn" onClick={onClose}>Close</button>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
