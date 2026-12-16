// SPDX-License-Identifier: GPL-3.0-or-later
// A wick into the zone is the test (Settings -> Strategy, the website's own,
// on by default): with the first-touch entry off, a candle that reaches the
// zone is its test wherever it closes, inside the zone or back on the trade
// side (a sell: below it; a buy: above it); the entry is the next open. A
// close through the zone still ends the setup. Off: the test candle closes
// inside the zone, as the desktop app. Checked on the real gold candles of
// the parity test.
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

// Every setup the engine triggers on the candles (the retest done), with its zone then.
function triggered(candles: Candle[], wickTest: boolean): Setup[] {
  const engine = new Engine({ ...sbtRules(normalize({})), wickTest, touchEntry: false, validation: false });
  const out: Setup[] = [];
  for (const c of candles)
    for (const e of engine.close(c)) if (e.kind === "triggered") out.push(e.setup);
  return out;
}

describe("a wick into the zone is the test", () => {
  const candles = gold();

  it("is on by default", () => {
    expect(SBT_DEFAULTS.wick_test).toBe(true);
    expect(sbtRules(normalize({})).wickTest).toBe(true);
    expect(sbtRules(normalize({ sbt: { ...SBT_DEFAULTS, wick_test: false } })).wickTest).toBe(false);
  });

  it("takes a test candle that reached the zone and closed back on the trade side; never one that closed through it", () => {
    const outside = { on: 0, off: 0 };
    let checked = 0;
    for (const on of [true, false]) {
      for (const s of triggered(candles, on)) {
        if (s.model === 9 || s.model === 10) continue; // their own close rule
        const bull = s.direction === "bullish";
        const c = candles[s.retest.index];
        expect(c.openTime).toBe(s.retest.time);
        // It reached the zone and did not close through it.
        expect(bull ? c.low <= s.zoneTop : c.high >= s.zoneBottom).toBe(true);
        expect(bull ? c.close >= s.zoneBottom : c.close <= s.zoneTop).toBe(true);
        const gap = s.model >= 3 && s.model <= 5 && s.gapTop > s.gapBottom && c.close >= s.gapBottom && c.close <= s.gapTop;
        const back = bull ? c.close > s.zoneTop : c.close < s.zoneBottom; // closed back on the trade side
        if (back && !gap) outside[on ? "on" : "off"]++;
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(50);
    expect(outside.off).toBe(0); // off: the test candle closes inside the zone (or Models 3 to 5's gap)
    expect(outside.on).toBeGreaterThan(0); // on: a wick into the zone that closed back outside is a test
  });
});
