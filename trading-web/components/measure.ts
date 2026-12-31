// SPDX-License-Identifier: GPL-3.0-or-later
// The strategy chart's measure tool, as on TradingView: hold Shift and drag (or
// switch on "Measure" and drag) from one point to another. A box between the
// two shows the price change, in price, per cent and pips, and the distance in
// bars and time. A Lightweight Charts series primitive: it follows the chart
// when it is panned or zoomed.
import type {
  IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, SeriesAttachedParameter, Time,
} from "lightweight-charts";
import { pipSize } from "@/lib/market/types";
import { price } from "@/lib/format";

// A point of the measurement: a candle's time (or one beyond the newest, by
// the candle length) and a price.
export interface MeasurePoint { time: number; price: number }

export interface Measurement {
  change: number; // price, to − from
  percent: number;
  pips: number;
  bars: number; // candles from the first point to the second
  ms: number; // time from the first point to the second
}

export function measure(symbol: string, from: MeasurePoint, to: MeasurePoint, bars: number): Measurement {
  const change = to.price - from.price;
  return {
    change,
    percent: from.price !== 0 ? (change / from.price) * 100 : 0,
    pips: change / pipSize(symbol),
    bars: Math.round(bars),
    ms: to.time - from.time,
  };
}

const minus = "−";
const signed = (v: number, text: string) => (v > 0 ? "+" : v < 0 ? minus : "") + text;

// "1d 4h", "2h 15m", "45m", "0m".
export function span(ms: number): string {
  const m = Math.round(Math.abs(ms) / 60_000);
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), min = m % 60;
  const parts = d ? [`${d}d`, h ? `${h}h` : ""] : h ? [`${h}h`, min ? `${min}m` : ""] : [`${min}m`];
  return (ms < 0 && m > 0 ? minus : "") + parts.filter(Boolean).join(" ");
}

// The two lines of the label: "+12.34 (+0.42%) · +123.4 pips" and "15 bars · 1h 15m".
export function measureLines(m: Measurement): [string, string] {
  const pips = Math.abs(m.pips) >= 100 ? Math.round(Math.abs(m.pips)).toLocaleString("en-US") : Math.abs(m.pips).toFixed(1);
  const first = `${signed(m.change, m.change === 0 ? "0" : price(Math.abs(m.change)))} (${signed(m.percent, `${Math.abs(m.percent).toFixed(2)}%`)}) · ${signed(m.pips, pips)} pips`;
  const bars = `${m.bars < 0 ? minus : ""}${Math.abs(m.bars)} ${Math.abs(m.bars) === 1 ? "bar" : "bars"}`;
  return [first, `${bars} · ${span(m.ms)}`];
}

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];

const UP = "240, 208, 128"; // gold: the end is higher
const DOWN = "255, 90, 126"; // its red: the end is lower

export class MeasureBox implements ISeriesPrimitive<Time> {
  private from: MeasurePoint | null = null;
  private to: MeasurePoint | null = null;
  private lines: [string, string] = ["", ""];
  private attachedTo: SeriesAttachedParameter<Time> | null = null;
  private readonly view: IPrimitivePaneView = { zOrder: () => "top", renderer: () => ({ draw: (t: Target) => this.draw(t) }) };

  // xOf: a time's x coordinate on the chart (also beyond the newest candle).
  constructor(private readonly xOf: (time: number) => number | null) {}

  attached(param: SeriesAttachedParameter<Time>): void {
    this.attachedTo = param;
  }

  detached(): void {
    this.attachedTo = null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return [this.view];
  }

  set(from: MeasurePoint | null, to: MeasurePoint | null, lines: [string, string] = ["", ""]): void {
    this.from = from;
    this.to = to;
    this.lines = lines;
    this.attachedTo?.requestUpdate();
  }

  private draw(target: Target): void {
    const at = this.attachedTo;
    const a = this.from, b = this.to;
    if (!at || !a || !b) return;
    const x1 = this.xOf(a.time), x2 = this.xOf(b.time);
    const y1 = at.series.priceToCoordinate(a.price), y2 = at.series.priceToCoordinate(b.price);
    if (x1 === null || x2 === null || y1 === null || y2 === null) return;
    const rgb = b.price >= a.price ? UP : DOWN;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const left = Math.min(x1, x2), right = Math.max(x1, x2), top = Math.min(y1, y2), bottom = Math.max(y1, y2);
      ctx.fillStyle = `rgba(${rgb}, 0.16)`;
      ctx.fillRect(left, top, right - left, bottom - top);
      ctx.strokeStyle = `rgba(${rgb}, 0.9)`;
      ctx.lineWidth = 1;
      // The two arrows: across (time) at the middle height, up or down (price) at the middle.
      const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
      const arrow = (fx: number, fy: number, tx: number, ty: number) => {
        ctx.beginPath();
        ctx.moveTo(fx, fy);
        ctx.lineTo(tx, ty);
        ctx.stroke();
        const len = Math.hypot(tx - fx, ty - fy);
        if (len < 8) return;
        const ux = (tx - fx) / len, uy = (ty - fy) / len;
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(tx - ux * 6 - uy * 4, ty - uy * 6 + ux * 4);
        ctx.moveTo(tx, ty);
        ctx.lineTo(tx - ux * 6 + uy * 4, ty - uy * 6 - ux * 4);
        ctx.stroke();
      };
      arrow(x1, my, x2, my);
      arrow(mx, y1, mx, y2);
      // The label: under the box when the end is lower, above it when higher (as TradingView).
      ctx.font = "600 11px 'IBM Plex Sans Variable', system-ui, sans-serif";
      const w = Math.max(ctx.measureText(this.lines[0]).width, ctx.measureText(this.lines[1]).width) + 16, h = 36;
      const lx = Math.min(Math.max(2, mx - w / 2), mediaSize.width - w - 2);
      const below = b.price < a.price;
      let ly = below ? bottom + 6 : top - h - 6;
      if (ly < 2) ly = bottom + 6;
      if (ly + h > mediaSize.height - 2) ly = Math.max(2, top - h - 6);
      ctx.fillStyle = `rgba(${rgb}, 0.92)`;
      ctx.beginPath();
      ctx.roundRect(lx, ly, w, h, 4);
      ctx.fill();
      ctx.fillStyle = "#020a28";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(this.lines[0], lx + w / 2, ly + 11);
      ctx.fillText(this.lines[1], lx + w / 2, ly + 26);
      ctx.textAlign = "start";
    });
  }
}
