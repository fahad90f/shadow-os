"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// The bar replay's buttons under the chart, as on TradingView: the starting
// point (a candle, a date, a random one), play, one candle forward, the speed,
// back to the live chart, close. And the line that follows the pointer while
// the starting point is chosen.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { replay, replayTime, SPEEDS, speedText, useReplay } from "./replay";

const Svg = ({ children }: { children: ReactNode }) => (
  <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
);
export const ReplayIcon = () => (
  <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round"><path d="M8 4 3 8l5 4zM13.5 4l-5 4 5 4zM1.5 4v8" /></svg>
);

// A button with a list that opens above it.
function Pop({ label, title, children, className = "" }: { label: ReactNode; title: string; className?: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); box.current?.querySelector("button")?.focus(); } };
    window.addEventListener("mousedown", down);
    window.addEventListener("keydown", key);
    return () => { window.removeEventListener("mousedown", down); window.removeEventListener("keydown", key); };
  }, [open]);
  return (
    <span className={`replay-pop ${className}`} ref={box}>
      <button type="button" className={`replay-btn${open ? " on" : ""}`} aria-haspopup="menu" aria-expanded={open} aria-label={title} title={title} onClick={() => setOpen((o) => !o)}>
        {label}<svg viewBox="0 0 10 10" width="9" height="9" aria-hidden><path d="M2 6.5 5 3.5l3 3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && <span className="replay-menu" role="menu">{children(() => setOpen(false))}</span>}
    </span>
  );
}

// "2026-12-24T07:05": the same moment in UTC, for the date field.
const field = (ms: number) => new Date(ms).toISOString().slice(0, 16);

function DateDialog({ at, busy, onStart, onFirst, onClose }: { at: number; busy: boolean; onStart: (ms: number) => void; onFirst: () => void; onClose: () => void }) {
  const [text, setText] = useState(field(at));
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (!ref.current?.open) ref.current?.showModal(); }, []);
  const ms = Date.parse(`${text}Z`);
  const right = ms > 0 && ms < Date.now();
  return createPortal(
    <dialog ref={ref} className="replay-dialog" aria-label="Select date" onClose={onClose} onMouseDown={(e) => { if (e.target === ref.current) ref.current?.close(); }}>
      <form onSubmit={(e) => { e.preventDefault(); if (right) onStart(ms); }}>
        <h3>Select date</h3>
        <label className="label" htmlFor="replay-date">Date and time (UTC, as on the chart)</label>
        <input id="replay-date" className="input" type="datetime-local" value={text} max={field(Date.now())} onChange={(e) => setText(e.target.value)} />
        <button type="button" className="replay-first" disabled={busy} onClick={onFirst}>{busy ? "Looking for the first day…" : "Select the first available day"}</button>
        <div className="replay-dialog-end">
          <button type="button" className="btn small ghost" onClick={() => ref.current?.close()}>Cancel</button>
          <button type="submit" className="btn small primary" disabled={!right || busy}>Start here</button>
        </div>
      </form>
    </dialog>,
    document.body,
  );
}

export function ReplayBar({ symbol, last, onRandom, onFirst }: {
  symbol: string;
  last: number; // the newest candle shown, for the date field
  onRandom: () => void;
  onFirst: () => Promise<void>;
}) {
  const s = useReplay();
  const [dating, setDating] = useState(false);
  const [busy, setBusy] = useState(false);
  const started = s.at > 0;
  const saved = started ? null : replay.saved(symbol);

  // Shift + down plays and pauses, Shift + right moves one candle, as on TradingView.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el?.closest?.("input, textarea, select, dialog, [contenteditable]")) return;
      if (e.key === "Escape" && replay.get().picking) replay.pick(false);
      if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "ArrowDown") { e.preventDefault(); if (!e.repeat) replay.play(); }
      else if (e.key === "ArrowRight") { e.preventDefault(); replay.forward(); }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  return (
    <div className="replay-bar" role="toolbar" aria-label="Bar replay">
      <span className="replay-group">
        <button type="button" className={`replay-btn${s.picking ? " on" : ""}`} aria-label="Select bar" aria-pressed={s.picking} onClick={() => replay.pick(!s.picking)} title="Choose the candle to start from: click it on the chart">
          <Svg><path d="M7 3v14M13.5 6 8.6 10.9M13.5 14 8.6 9.1" /><circle cx="15" cy="4.8" r="1.8" /><circle cx="15" cy="15.2" r="1.8" /></Svg><span>Select bar</span>
        </button>
        <Pop label={<><Svg><rect x="3" y="4.5" width="14" height="12.5" rx="2" /><path d="M3 8.5h14M7 2.8v3.4M13 2.8v3.4" /></Svg><span>Other start</span></>} title="Other start: a date, or a random candle" className="start">
          {(close) => (
            <>
              <button type="button" role="menuitem" onClick={() => { close(); replay.play(false); setDating(true); }}>Select date…</button>
              <button type="button" role="menuitem" onClick={() => { close(); replay.play(false); onRandom(); }}>Random bar</button>
            </>
          )}
        </Pop>
      </span>
      <span className="replay-group">
        <button type="button" className="replay-btn icon" disabled={!started} onClick={() => replay.play()} aria-label={s.playing ? "Pause" : "Play"} title={`${s.playing ? "Pause" : "Play"} (Shift + ↓)`}>
          {s.playing ? <Svg><path d="M7 4.5v11M13 4.5v11" strokeWidth="2.4" /></Svg> : <Svg><path d="M6.5 4.2v11.6L15.5 10z" fill="currentColor" /></Svg>}
        </button>
        <button type="button" className="replay-btn icon" disabled={!started} onClick={() => replay.forward()} aria-label="Forward" title="One candle forward (Shift + →)">
          <Svg><path d="M5 4.5v11L13 10z" fill="currentColor" /><path d="M15.5 4.5v11" /></Svg>
        </button>
        <Pop label={<span className="mono">{s.speed}x</span>} title={`Speed: ${speedText(s.speed)}`} className="speed">
          {(close) => SPEEDS.map((v) => (
            <button key={v} type="button" role="menuitemradio" aria-checked={v === s.speed} className={v === s.speed ? "on" : ""} onClick={() => { replay.setSpeed(v); close(); }}>
              <b className="mono">{v}x</b> <span>{speedText(v)}</span>
            </button>
          ))}
        </Pop>
      </span>
      {s.charts.length > 1 && (
        <button type="button" className={`replay-btn replay-all${s.all ? " on" : ""}`} aria-pressed={s.all} onClick={() => replay.setAll(!s.all)} title={s.all ? "Every chart on the page replays the same moment. Click to replay this chart only." : "Only this chart replays. Click to replay every chart on the page."}>
          {s.all ? "All charts" : "This chart"}
        </button>
      )}
      <span className="replay-note" aria-live="polite">
        {s.picking && saved
          ? <>Click a candle, or <button type="button" onClick={() => replay.start(saved.at)}>continue from {replayTime(saved.at)}</button></>
          : s.note || (s.picking ? "Click the candle to start from." : "")}
      </span>
      <button type="button" className="replay-btn replay-live" disabled={!started} aria-label="Real time" onClick={() => replay.live()} title="Leave the replay's moment and show the live chart">
        <Svg><path d="M4 5v10l6-5zM10 5v10l6-5zM16.8 5v10" /></Svg><span>Real time</span>
      </button>
      <button type="button" className="replay-btn icon" onClick={() => replay.close()} aria-label="Close bar replay" title="Close bar replay"><Svg><path d="m5.5 5.5 9 9M14.5 5.5l-9 9" /></Svg></button>
      {dating && (
        <DateDialog at={s.at || last || Date.now()} busy={busy} onClose={() => setDating(false)}
                    onStart={(ms) => { setDating(false); replay.start(ms); }}
                    onFirst={async () => { setBusy(true); try { await onFirst(); } finally { setBusy(false); setDating(false); } }} />
      )}
    </div>
  );
}

// The line with the scissors at the candle under the pointer, on every chart taking part.
// 'x': where a moment is on this chart, moved into view when the pointer is on another chart.
export function StartLine({ name, x }: { name: string; x: (time: number, reveal: boolean) => number | null }) {
  const line = useRef<HTMLDivElement>(null);
  useEffect(() => replay.onPointer((time, from) => {
    const at = time > 0 ? x(time, from !== name) : null;
    if (!line.current) return;
    line.current.style.display = at === null ? "none" : "block";
    if (at !== null) line.current.style.left = `${at}px`;
  }), [name, x]);
  return (
    <div ref={line} className="replay-line" style={{ display: "none" }} aria-hidden>
      <svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M10 11.4 6.6 3M10 11.4 13.4 3" /><circle cx="7" cy="14.6" r="2.3" /><circle cx="13" cy="14.6" r="2.3" /></svg>
    </div>
  );
}
