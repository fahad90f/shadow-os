"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// How busy a server was in the last 24 hours (lib/vpsload.ts): processor and
// memory, both in % in use. A gap: the server was not heard. The same figures
// hour by hour in a table below.
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { hourMinute, stamp } from "@/lib/format";
import type { LoadPoint, LoadView } from "@/lib/vpsload";

const STEP = 5 * 60_000, HOUR = 3_600_000, SPAN = 24 * HOUR;
const HEIGHT = 176, LEFT = 48, RIGHT = 10, TOP = 10, BOTTOM = 24;
const LINES = [{ of: "cpu", name: "Processor" }, { of: "ram", name: "Memory" }] as const;
const per = (v: number) => `${v < 10 ? v.toFixed(1) : Math.round(v)} %`;

function byHour(points: LoadPoint[]) {
  const hours = new Map<number, LoadPoint[]>();
  for (const p of points) {
    const at = new Date(p.t).setMinutes(0, 0, 0);
    hours.set(at, [...(hours.get(at) ?? []), p]);
  }
  const mean = (list: LoadPoint[], f: "cpu" | "ram") => list.reduce((sum, p) => sum + p[f], 0) / list.length;
  return [...hours].sort((a, b) => b[0] - a[0]).map(([at, list]) => ({ at, cpu: mean(list, "cpu"), top: Math.max(...list.map((p) => p.top)), ram: mean(list, "ram") }));
}

export function LoadChart({ name, load, now }: { name: string; load: LoadView; now: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [at, setAt] = useState<number | null>(null); // the time pointed at
  useEffect(() => {
    if (!box.current) return;
    const watch = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    watch.observe(box.current);
    return () => watch.disconnect();
  }, []);

  const { points } = load;
  const from = now - SPAN, w = Math.max(0, width - LEFT - RIGHT), h = HEIGHT - TOP - BOTTOM;
  const x = (t: number) => LEFT + (Math.min(now, Math.max(from, t)) - from) / SPAN * w;
  const y = (v: number) => TOP + (1 - Math.min(100, Math.max(0, v)) / 100) * h;
  // A step is drawn at its middle; steps with others missing between them are not joined.
  const runs: LoadPoint[][] = [];
  for (const p of points) {
    const run = runs.at(-1);
    if (run && p.t - run.at(-1)!.t <= STEP) run.push(p); else runs.push([p]);
  }
  const line = (run: LoadPoint[], f: "cpu" | "ram") => `M${run.map((p) => `${x(p.t + STEP / 2).toFixed(1)} ${y(p[f]).toFixed(1)}`).join("L")}${run.length === 1 ? "h0.1" : ""}`;
  const gaps = runs.slice(1).map((run, i) => ({ from: runs[i].at(-1)!.t + STEP, to: run[0].t }));
  const last = points.at(-1);
  if (last && now - last.t > 2 * STEP) gaps.push({ from: last.t + STEP, to: now });
  const every = w < 420 ? 6 : 4, ticks: number[] = [];
  for (let t = new Date(from).setMinutes(60, 0, 0); t <= now; t += HOUR) if (new Date(t).getHours() % every === 0) ticks.push(t);

  const step = at === null ? null : Math.floor(at / STEP) * STEP;
  const here = step === null ? undefined : points.find((p) => p.t === step);
  const point = (e: PointerEvent<SVGSVGElement>) => {
    const left = e.clientX - e.currentTarget.getBoundingClientRect().left;
    setAt(from + Math.min(1, Math.max(0, (left - LEFT) / (w || 1))) * SPAN);
  };
  const walk = (e: KeyboardEvent) => {
    const by = e.key === "ArrowLeft" ? -STEP : e.key === "ArrowRight" ? STEP : 0;
    if (!by) return;
    e.preventDefault();
    setAt((t) => Math.min(now, Math.max(from, (t ?? now) + by)));
  };
  const cx = step === null ? 0 : x(step + STEP / 2);
  return (
    <div className="adm-load">
      <div className="adm-load-head">
        <b>In use, last 24 hours</b>
        <span className="adm-legend">
          {LINES.map((l) => <span key={l.of}><i className={l.of} />{l.name}</span>)}
          {gaps.length > 0 && <span><i className="gap" />No answer</span>}
        </span>
      </div>
      <div ref={box} className="adm-load-box" style={{ height: HEIGHT }}>
        {!points.length ? <div className="adm-load-none">The first figures come in a few minutes.</div> : width > 0 && (
          <svg width={width} height={HEIGHT} role="img" tabIndex={0} onPointerMove={point} onPointerDown={point} onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)} onKeyDown={walk}
               aria-label={`${name}: processor ${per(load.cpu ?? 0)} and memory ${per(load.ram ?? 0)} in use on average over the last 24 hours. The figures hour by hour are in the table below.`}>
            {[0, 50, 100].map((v) => <g key={v}><line className={v ? "grid" : "base"} x1={LEFT} x2={LEFT + w} y1={y(v)} y2={y(v)} /><text x={LEFT - 8} y={y(v) + 4} textAnchor="end">{v} %</text></g>)}
            {ticks.map((t) => <text key={t} x={x(t)} y={HEIGHT - 6} textAnchor={x(t) < LEFT + 16 ? "start" : x(t) > LEFT + w - 16 ? "end" : "middle"}>{hourMinute(t)}</text>)}
            {gaps.map((g) => <rect key={g.from} className="gap" x={x(g.from)} width={Math.max(2, x(g.to) - x(g.from))} y={TOP} height={h} />)}
            {LINES.map((l) => runs.map((run) => <path key={`${l.of}${run[0].t}`} className={l.of} d={line(run, l.of)} />))}
            {step !== null && <line className="cross" x1={cx} x2={cx} y1={TOP} y2={TOP + h} />}
            {here && LINES.map((l) => <circle key={l.of} className={l.of} cx={cx} cy={y(here[l.of])} r={4.5} />)}
          </svg>
        )}
        {step !== null && points.length > 0 && (
          <div className="adm-load-tip" style={cx > LEFT + w / 2 ? { right: width - cx + 12 } : { left: cx + 12 }}>
            <time>{stamp(step)}</time>
            {here ? LINES.map((l) => <span key={l.of}><i className={l.of} /><b>{per(here[l.of])}</b>{l.name}{l.of === "cpu" && here.top - here.cpu >= 1 ? `, highest ${per(here.top)}` : ""}</span>) : <span>{step < points[0].t ? "Not yet watched" : "No answer"}</span>}
          </div>
        )}
      </div>
      {points.length > 0 && (
        <details className="adm-more">
          <summary>Hour by hour</summary>
          <div className="adm-scroll adm-hours">
            <table className="adm-table compact">
              <thead><tr><th>From</th><th className="num">Processor</th><th className="num">Highest</th><th className="num">Memory</th></tr></thead>
              <tbody>{byHour(points).map((r) => <tr key={r.at}><td>{stamp(r.at)}</td><td className="num">{per(r.cpu)}</td><td className="num">{per(r.top)}</td><td className="num">{per(r.ram)}</td></tr>)}</tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
}
