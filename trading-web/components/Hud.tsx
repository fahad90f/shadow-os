"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// The Live page's instruments: the watchlist as a 3D carousel of market cards,
// the win rate as a gyroscope of rings, and a small line of the account value.
import { useCallback, useEffect, useRef, type KeyboardEvent, type WheelEvent } from "react";
import type { PositionView, WatchView } from "@/lib/view";
import { hourMinute, price, signedPct } from "@/lib/format";
import { CountUp } from "./fx";

// What the bot has on a market now, in a few words, and its colour.
export function marketStatus(w: WatchView, positions: PositionView[]): { text: string; tone: "up" | "down" | "accent" | "warn" | "" } {
  const p = positions.find((x) => x.symbol === w.symbol);
  if (p) return { text: `${p.side === "buy" ? "BUY" : "SELL"}${p.model ? ` ${p.model}` : ""} · in the trade${p.interval ? ` (${p.interval})` : ""}`, tone: p.side === "buy" ? "up" : "down" };
  if (w.setup && ["armed", "triggered", "entered"].includes(w.setup.status)) {
    const s = w.setup;
    const what = s.status === "armed" ? "waiting for the retest"
      : s.status === "triggered" ? "entry at the next open" : "entered";
    return {
      text: `${s.direction === "bullish" ? "BUY" : "SELL"} ${s.label}${s.shiftedFrom ? ` (from ${s.shiftedFrom})` : ""} · ${what}`,
      tone: s.status === "entered" ? (s.direction === "bullish" ? "up" : "down") : "accent",
    };
  }
  if (w.hoursUntil > 0) return { text: `Trading hours: no new trade until ${hourMinute(w.hoursUntil)}`, tone: "warn" };
  if (w.newsUntil > 0) return { text: `News: no trade until ${hourMinute(w.newsUntil)}`, tone: "warn" };
  return { text: w.scanned ? "Scanned: no setup in play" : "Not scanned yet", tone: "" };
}

// The watchlist as cards on a curve: the chart's market in front, the others
// turned away on both sides. A card brings its market to the chart.
export function MarketCarousel({ watchlist, positions, active, onPick }: {
  watchlist: WatchView[]; positions: PositionView[]; active: string; onPick: (symbol: string) => void;
}) {
  const n = watchlist.length;
  const at = Math.max(0, watchlist.findIndex((w) => w.symbol === active));
  const wheelAt = useRef(0);
  const step = useCallback((d: number) => { if (n > 1) onPick(watchlist[(at + d + n) % n].symbol); }, [at, n, onPick, watchlist]);
  const key = (e: KeyboardEvent) => {
    if (e.key === "ArrowRight") { e.preventDefault(); step(1); }
    if (e.key === "ArrowLeft") { e.preventDefault(); step(-1); }
  };
  const wheel = (e: WheelEvent) => {
    if (Math.abs(e.deltaX) < 12 || Date.now() - wheelAt.current < 450) return;
    wheelAt.current = Date.now();
    step(e.deltaX > 0 ? 1 : -1);
  };
  if (!n) return null;
  return (
    <section className="carousel" aria-label="Watchlist: the market on the chart is in front" tabIndex={0} onKeyDown={key} onWheel={wheel}>
      <button className="carousel-arrow left" aria-label="Previous market" onClick={() => step(-1)} disabled={n < 2}>‹</button>
      <div className="carousel-stage">
        {watchlist.map((w, i) => {
          // The shortest way round the ring to the front card.
          let o = i - at;
          if (o > n / 2) o -= n;
          if (o < -n / 2) o += n;
          const st = marketStatus(w, positions);
          const hidden = Math.abs(o) > 3;
          return (
            <button key={w.symbol} className={`mcard${o === 0 ? " front" : ""} ${w.changePct >= 0 ? "rise" : "fall"}`}
                    style={{ ["--s" as string]: Math.sign(o), ["--a" as string]: Math.abs(o), zIndex: 20 - Math.abs(o), opacity: hidden ? 0 : 1, pointerEvents: hidden ? "none" : undefined }}
                    tabIndex={-1} aria-hidden={hidden || undefined} aria-pressed={o === 0} onClick={() => onPick(w.symbol)} title={`Chart ${w.name}`}>
              <span className="mcard-top">
                <strong>{w.name}</strong>
                <span className={`mono ${w.changePct >= 0 ? "up" : "down"}`}>{w.changePct >= 0 ? "▲" : "▼"} {signedPct(w.changePct)}</span>
              </span>
              <span className="mcard-price mono">{o === 0 ? <CountUp text={price(w.price)} ms={600} /> : price(w.price)}</span>
              <span className="mcard-range mono">{w.error || `H ${price(w.high)} · L ${price(w.low)}`}</span>
              <span className={`mcard-status ${st.tone}`}>{st.text}</span>
            </button>
          );
        })}
      </div>
      <button className="carousel-arrow right" aria-label="Next market" onClick={() => step(1)} disabled={n < 2}>›</button>
    </section>
  );
}

// The win rate in the middle of three rings: the outer one fills to it, the
// two inner ones turn in 3D around it.
export function WinRing({ pct, wins, losses }: { pct: number | null; wins: number; losses: number }) {
  const r = 42, c = 2 * Math.PI * r;
  const ring = useRef<SVGCircleElement>(null);
  useEffect(() => {
    // Fills from empty when it first shows.
    const el = ring.current;
    if (!el) return;
    el.style.strokeDashoffset = String(c);
    const f = requestAnimationFrame(() => { el.style.strokeDashoffset = String(c * (1 - (pct ?? 0) / 100)); });
    return () => cancelAnimationFrame(f);
  }, [pct, c]);
  return (
    <div className="gyro" title={`${wins} won · ${losses} lost`}>
      <span className="gyro-orbit o1" aria-hidden /><span className="gyro-orbit o2" aria-hidden />
      <svg viewBox="0 0 100 100" className="gyro-ring" aria-hidden>
        <defs>
          <linearGradient id="gyro-g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#2ee6a8" /><stop offset="1" stopColor="#f0d080" /></linearGradient>
        </defs>
        <circle cx="50" cy="50" r={r} className="gyro-track" />
        <circle ref={ring} cx="50" cy="50" r={r} className="gyro-fill" strokeDasharray={c} strokeDashoffset={c} stroke="url(#gyro-g)" />
      </svg>
      <span className="gyro-value mono">{pct === null ? "—" : <CountUp text={`${pct.toFixed(1)}%`} />}</span>
    </div>
  );
}

// A small line of values (the account value over time), drawn in.
export function Sparkline({ values, tone = "" }: { values: number[]; tone?: "up" | "down" | "" }) {
  if (values.length < 2) return null;
  const w = 160, h = 40;
  const lo = Math.min(...values), hi = Math.max(...values);
  const span = hi - lo || 1;
  const pts = values.map((v, i) => [(i / (values.length - 1)) * w, h - 3 - ((v - lo) / span) * (h - 6)]);
  const d = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  return (
    <svg className={`spark ${tone}`} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden>
      <path d={`${d} L${w} ${h} L0 ${h} Z`} className="spark-area" />
      <path d={d} className="spark-line" />
    </svg>
  );
}
