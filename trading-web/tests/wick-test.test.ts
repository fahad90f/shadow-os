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

// Every setup the engine triggers (or ends) on the candles, as it was then.
function events(candles: Candle[], kind: string, wickTest: boolean, testAfterLeave = true): Setup[] {
  const engine = new Engine({ ...sbtRules(normalize({})), wickTest, testAfterLeave, touchEntry: false, validation: false });
  const out: Setup[] = [];
  for (const c of candles)
    for (const e of engine.close(c)) if (e.kind === kind) out.push(e.setup);
  return out;
}
const triggered = (candles: Candle[], wickTest: boolean) => events(candles, "triggered", wickTest);

describe("a wick into the zone is the test", () => {
  const candles = gold();

  it("is on by default, and so is the first test after the price leaves the zone", () => {
    expect(SBT_DEFAULTS.wick_test).toBe(true);
    expect(sbtRules(normalize({})).wickTest).toBe(true);
    expect(sbtRules(normalize({ sbt: { ...SBT_DEFAULTS, wick_test: false } })).wickTest).toBe(false);
    expect(SBT_DEFAULTS.test_after_leave).toBe(true);
    expect(sbtRules(normalize({})).testAfterLeave).toBe(true);
    expect(sbtRules(normalize({ sbt: { ...SBT_DEFAULTS, test_after_leave: false } })).testAfterLeave).toBe(false);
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

  it("Models 9 and 10: the close back may be beyond the area on the trade side, never through it", () => {
    const back = { on: 0, off: 0 };
    for (const on of [true, false]) {
      for (const s of triggered(candles, on)) {
        if (s.model !== 9 && s.model !== 10) continue;
        const bull = s.direction === "bullish";
        const c = candles[s.retest.index];
        expect(bull ? c.close >= s.zoneBottom : c.close <= s.zoneTop).toBe(true); // not through the area (toward the PD array)
        if (bull ? c.close > s.zoneTop : c.close < s.zoneBottom) back[on ? "on" : "off"]++;
      }
    }
    expect(back.off).toBe(0);
    expect(back.on).toBeGreaterThan(0);
  });

  it("the first test comes after the price left the zone: the breaking move's touches do not count", () => {
    const index = new Map(candles.map((c, i) => [c.openTime, i]));
    const left = (s: Setup, end: number) => {
      const bull = s.direction === "bullish";
      for (let i = s.bos.index; i < end; i++)
        if (bull ? candles[i].low > s.zoneTop : candles[i].high < s.zoneBottom) return true;
      return false;
    };
    const second = (on: boolean) => events(candles, "invalidated", true, on).filter((s) => s.note.includes("a second time"));
    const on = second(true), off = second(false);
    // On: a second test needs a first one after the price left the zone.
    for (const s of on) expect(left(s, index.get(s.outcomeTime)!)).toBe(true);
    expect(on.length).toBeLessThan(off.length);
  });
});
