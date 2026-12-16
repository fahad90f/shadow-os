// SPDX-License-Identifier: GPL-3.0-or-later
// The area of 1 to the whole wick (Settings -> Strategy, the website's own,
// on by default): Models 2, 3, 8A, 8B and 9 take the area of 1 as their zone,
// from the Level 1 candle's body out to the furthest wick beyond Level 1
// before the BOS (a sweep beyond Level 1 that did not close beyond it). Off:
// the Level 1 candle alone, as the desktop app. Checked on the real gold
// candles of the parity test.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Engine, type Setup } from "@/lib/sbt";
import type { Candle } from "@/lib/market/types";
import { normalize, SBT_DEFAULTS } from "@/lib/settings";
import { sbtRules } from "@/lib/bot";

function gold(): Candle[] {
  const text = fs.readFileSync(path.join(__dirname, "../parity/data/paxg-1h.csv"), "utf8");
  return text.split("\n").map((l) => l.trim().split(",")).filter((f) => f.length >= 5 && /^\d+$/.test(f[0]))
    .map((f) => ({ openTime: +f[0], open: +f[1], high: +f[2], low: +f[3], close: +f[4], volume: 0, closed: true }));
}

// Every setup the engine arms on the candles (once, by id), with its zone as armed.
function armed(candles: Candle[], areaFullWick: boolean): Setup[] {
  const engine = new Engine({ ...sbtRules(normalize({})), areaFullWick, validation: false });
  const out = new Map<string, Setup>();
  for (const c of candles)
    for (const e of engine.close(c)) if (e.kind === "armed" && !out.has(e.setup.id)) out.set(e.setup.id, e.setup);
  return [...out.values()];
}

const AREA_MODELS = new Set([2, 3, 81, 82, 9]);

describe("the area of 1 to the whole wick", () => {
  const candles = gold();

  it("is on by default", () => {
    expect(SBT_DEFAULTS.area_full_wick).toBe(true);
    expect(sbtRules(normalize({})).areaFullWick).toBe(true);
    expect(sbtRules(normalize({ sbt: { ...SBT_DEFAULTS, area_full_wick: false } })).areaFullWick).toBe(false);
  });

  it("reaches the furthest wick beyond Level 1 before the BOS; off, the Level 1 candle alone", () => {
    let wider = 0, checked = 0;
    for (const on of [true, false]) {
      for (const s of armed(candles, on)) {
        if (!AREA_MODELS.has(s.model)) continue;
        const bull = s.direction === "bullish";
        const one = candles[s.level1.index];
        let top = bull ? one.high : Math.min(one.open, one.close);
        let bottom = bull ? Math.max(one.open, one.close) : one.low;
        if (on) {
          for (let i = s.level1.index + 1; i < s.bos.index; i++) {
            if (bull) top = Math.max(top, candles[i].high);
            else bottom = Math.min(bottom, candles[i].low);
          }
          if (bull ? top > one.high : bottom < one.low) wider++;
        }
        expect([s.model, s.zoneTop, s.zoneBottom]).toEqual([s.model, top, bottom]);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(50);
    expect(wider).toBeGreaterThan(0); // sweeps beyond Level 1 happen on real candles
  });
});
