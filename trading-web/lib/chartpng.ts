// SPDX-License-Identifier: GPL-3.0-or-later
// The picture of the chart the vision models get, drawn without any native
// library (a serverless function has none): the last 120 candles, EMA 20,
// EMA 50, the Bollinger bands (20, 2) and volume, in the desktop's colours
// and size (960 x 540), as a PNG made with node:zlib. The legend, which the
// desktop writes into the picture, goes into the model's message instead
// (CHART_LEGEND): this renderer draws no text.
import zlib from "node:zlib";
import { bollinger, ema } from "./ai/indicators";
import type { Candle } from "./market/types";

const W = 960, H = 540;
type RGB = [number, number, number];
const BG: RGB = [0x0f, 0x11, 0x17], GRID: RGB = [0x24, 0x28, 0x33], UP: RGB = [0x26, 0xc2, 0x81], DOWN: RGB = [0xef, 0x53, 0x50];
const FAST: RGB = [0xf5, 0xb9, 0x42], SLOW: RGB = [0xb3, 0x7f, 0xeb], BAND: RGB = [0x4f, 0x8f, 0xe8];

export const CHART_LEGEND =
  "The picture: the newest 120 candles of the chart (green up, red down; the newest on the right), yellow: EMA 20, violet: EMA 50, blue: Bollinger bands (20, 2), volume bars at the bottom.";

class Canvas {
  readonly px = new Uint8Array(W * H * 3);
  constructor() {
    for (let i = 0; i < W * H; i++) this.px.set(BG, i * 3);
  }
  dot(x: number, y: number, c: RGB) {
    x = Math.round(x); y = Math.round(y);
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    this.px.set(c, (y * W + x) * 3);
  }
  rect(x0: number, y0: number, x1: number, y1: number, c: RGB) {
    const xa = Math.max(0, Math.round(Math.min(x0, x1))), xb = Math.min(W - 1, Math.round(Math.max(x0, x1)));
    const ya = Math.max(0, Math.round(Math.min(y0, y1))), yb = Math.min(H - 1, Math.round(Math.max(y0, y1)));
    for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) this.px.set(c, (y * W + x) * 3);
  }
  line(x0: number, y0: number, x1: number, y1: number, c: RGB, width = 1) {
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
    const r = (width - 1) / 2;
    for (let i = 0; i <= steps; i++) {
      const x = x0 + ((x1 - x0) * i) / steps, y = y0 + ((y1 - y0) * i) / steps;
      if (r <= 0) this.dot(x, y, c);
      else this.rect(x - r, y - r, x + r, y + r, c);
    }
  }
}

function crc32(buf: Uint8Array): number {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), Buffer.from(data)]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(px: Uint8Array): Buffer {
  const raw = Buffer.alloc((W * 3 + 1) * H);
  for (let y = 0; y < H; y++) {
    raw[y * (W * 3 + 1)] = 0; // no filter
    Buffer.from(px.buffer, px.byteOffset + y * W * 3, W * 3).copy(raw, y * (W * 3 + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 6 })),
    chunk("IEND", new Uint8Array(0)),
  ]);
}

export function renderChartPng(candles: readonly Candle[]): Buffer {
  const canvas = new Canvas();
  if (candles.length < 2) return encodePng(canvas.px);
  const closes = candles.map((c) => c.close);
  const fast = ema(closes, 20), slow = ema(closes, 50);
  const bands = bollinger(closes, 20, 2);
  const count = Math.min(120, Math.max(candles.length, 10));
  const first = Math.max(0, candles.length - count);
  const shown = candles.slice(first);
  // Layout: a 30 px header band, the price area, the volume bars below it.
  const left = 8, right = W - 8, top = 38, bottom = H - 8;
  const volumeHeight = (bottom - top) * 0.18;
  const priceBottom = bottom - volumeHeight - 6;
  let low = Infinity, high = -Infinity, maxVolume = 0;
  shown.forEach((c, k) => {
    const i = first + k;
    for (const v of [c.low, c.high, fast[i], slow[i], bands.upper?.[i], bands.lower?.[i]])
      if (Number.isFinite(v)) { low = Math.min(low, v as number); high = Math.max(high, v as number); }
    maxVolume = Math.max(maxVolume, c.volume || 0);
  });
  const span = high - low || Math.abs(high) * 0.01 || 1;
  low -= span * 0.04;
  high += span * 0.04;
  const y = (p: number) => priceBottom - ((p - low) / (high - low)) * (priceBottom - top);
  const slot = (right - left) / count;
  const x = (k: number) => left + slot * (k + 0.5);
  for (let g = 0; g <= 5; g++) canvas.line(left, top + ((priceBottom - top) * g) / 5, right, top + ((priceBottom - top) * g) / 5, GRID);
  for (let k = 0; k < count; k += 20) canvas.line(x(k), top, x(k), bottom, GRID);
  const series = (values: number[], color: RGB, width: number) => {
    let prev: [number, number] | null = null;
    shown.forEach((_, k) => {
      const v = values[first + k];
      if (!Number.isFinite(v)) { prev = null; return; }
      const pt: [number, number] = [x(k), y(v)];
      if (prev) canvas.line(prev[0], prev[1], pt[0], pt[1], color, width);
      prev = pt;
    });
  };
  if (bands.upper) series(bands.upper, BAND, 1);
  if (bands.lower) series(bands.lower, BAND, 1);
  const body = Math.max(1, slot * 0.6);
  shown.forEach((c, k) => {
    const color = c.close >= c.open ? UP : DOWN;
    canvas.line(x(k), y(c.high), x(k), y(c.low), color);
    canvas.rect(x(k) - body / 2, y(Math.max(c.open, c.close)), x(k) + body / 2, Math.max(y(Math.min(c.open, c.close)), y(Math.max(c.open, c.close)) + 1), color);
    if (maxVolume > 0) {
      const h = ((c.volume || 0) / maxVolume) * volumeHeight;
      canvas.rect(x(k) - body / 2, bottom - h, x(k) + body / 2, bottom, color);
    }
  });
  series(slow, SLOW, 2);
  series(fast, FAST, 2);
  return encodePng(canvas.px);
}
