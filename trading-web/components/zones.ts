// SPDX-License-Identifier: GPL-3.0-or-later
// Shaded, labelled boxes on the strategy chart: the area a setup is waiting
// for and, in words, what has to happen there ("BUY at the first touch of the
// top line", "1) price dips into the previous PD array first" …). A Lightweight
// Charts series primitive: the boxes follow the chart when it is panned or
// zoomed, start at the candle that made the area and reach the right edge.
import type {
  AutoscaleInfo, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, Logical, SeriesAttachedParameter, Time, UTCTimestamp,
} from "lightweight-charts";

export interface ZoneBox {
  from: number; // ms: the candle the area starts at (one of the chart's candles)
  top: number;
  bottom: number;
  color: string; // #rrggbb
  strength: number; // fill opacity, 0..1
  dashed?: boolean;
  label: string; // "": none
  labelAbove: boolean; // the label above the box (else below it)
  edge?: "top" | "bottom"; // the line the price has to touch: drawn thicker
  to?: number; // ms: where the box ends (a trade's exit); none: the right edge
  bars?: boolean; // from the first candle's left side to the last one's right side, not from middle to middle
  fit?: boolean; // the price scale keeps the whole box in view
}

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];

const rgba = (hex: string, alpha: number) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
};

export class ZoneBoxes implements ISeriesPrimitive<Time> {
  private boxes: ZoneBox[] = [];
  private attachedTo: SeriesAttachedParameter<Time> | null = null;
  // The fills under the candles, the labels over them.
  private readonly fills: IPrimitivePaneView = { zOrder: () => "bottom", renderer: () => ({ draw: (t: Target) => this.draw(t, false) }) };
  private readonly labels: IPrimitivePaneView = { zOrder: () => "top", renderer: () => ({ draw: (t: Target) => this.draw(t, true) }) };

  attached(param: SeriesAttachedParameter<Time>): void {
    this.attachedTo = param;
  }

  detached(): void {
    this.attachedTo = null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return [this.fills, this.labels];
  }

  // The price scale: room for the boxes that ask for it, while their candles are in view.
  autoscaleInfo(from: Logical, to: Logical): AutoscaleInfo | null {
    const scale = this.attachedTo?.chart.timeScale();
    if (!scale) return null;
    let low = Infinity, high = -Infinity;
    for (const b of this.boxes) {
      if (!b.fit) continue;
      const start = scale.timeToIndex(Math.floor(b.from / 1000) as UTCTimestamp, true), end = b.to ? scale.timeToIndex(Math.floor(b.to / 1000) as UTCTimestamp, true) : null;
      if (start === null || start > to || (end !== null && end < from)) continue;
      low = Math.min(low, b.bottom);
      high = Math.max(high, b.top);
    }
    return high >= low ? { priceRange: { minValue: low, maxValue: high } } : null;
  }

  set(boxes: ZoneBox[]): void {
    this.boxes = boxes;
    this.attachedTo?.requestUpdate();
  }

  private draw(target: Target, text: boolean): void {
    const at = this.attachedTo;
    if (!at || this.boxes.length === 0) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      for (const b of this.boxes) {
        const yTop = at.series.priceToCoordinate(b.top);
        const yBottom = at.series.priceToCoordinate(b.bottom);
        if (yTop === null || yBottom === null) continue;
        const fromX = at.chart.timeScale().timeToCoordinate(Math.floor(b.from / 1000) as UTCTimestamp);
        const half = b.bars ? at.chart.timeScale().options().barSpacing / 2 : 0;
        const x1 = Math.max(0, (fromX ?? 0) - half);
        const toX = b.to ? at.chart.timeScale().timeToCoordinate(Math.floor(b.to / 1000) as UTCTimestamp) : null;
        const x2 = toX === null ? mediaSize.width : Math.min(mediaSize.width, toX + half);
        if (x2 <= x1) continue;
        const y1 = Math.min(yTop, yBottom), y2 = Math.max(yTop, yBottom, y1 + 2); // never thinner than 2 px
        if (!text) {
          ctx.fillStyle = rgba(b.color, b.strength);
          ctx.fillRect(x1, y1, x2 - x1, y2 - y1);
          ctx.strokeStyle = rgba(b.color, 0.75);
          ctx.lineWidth = 1;
          ctx.setLineDash(b.dashed ? [4, 3] : []);
          ctx.strokeRect(x1 + 0.5, y1 + 0.5, x2 - x1 - 1, y2 - y1);
          ctx.setLineDash([]);
          if (b.edge) {
            const y = b.edge === "top" ? y1 : y2;
            ctx.strokeStyle = b.color;
            ctx.lineWidth = 2.5;
            ctx.beginPath();
            ctx.moveTo(x1, y);
            ctx.lineTo(x2, y);
            ctx.stroke();
          }
          continue;
        }
        if (!b.label) continue;
        // The label: on a dark tag just outside the box, at its left end.
        ctx.font = "600 11px 'IBM Plex Sans Variable', system-ui, sans-serif";
        const w = ctx.measureText(b.label).width + 10, h = 17;
        const lx = Math.min(x1 + 4, Math.max(0, x2 - w - 4));
        const ly = b.labelAbove ? y1 - h - 3 : y2 + 3;
        ctx.fillStyle = "rgba(3, 13, 48, 0.88)";
        ctx.fillRect(lx, ly, w, h);
        ctx.strokeStyle = rgba(b.color, 0.9);
        ctx.lineWidth = 1;
        ctx.strokeRect(lx + 0.5, ly + 0.5, w - 1, h - 1);
        ctx.fillStyle = b.color;
        ctx.textBaseline = "middle";
        ctx.fillText(b.label, lx + 5, ly + h / 2 + 0.5);
      }
    });
  }
}
