// SPDX-License-Identifier: GPL-3.0-or-later
// The stop loss beyond the whole previous PD array (Settings → "Stop loss
// beyond the whole previous PD array", the website's own; lib/sbt plannedStop
// with farEdge). The desktop's rule, kept when it is off, puts the stop just
// inside the previous PD array's near edge, which can be right next to the
// entry. The numbers are those of two trades the bot made.
import { describe, expect, it } from "vitest";
import { plannedStop, type Setup } from "@/lib/sbt";

const setup = (o: Partial<Setup>) => ({ model: 9, previousTop: 0, previousBottom: 0, zoneTop: 0, zoneBottom: 0, level2: { price: 0 }, ...o }) as unknown as Setup;

describe("the stop loss", () => {
  // XAU/GBP 5m SELL, Model 9, entry 2877.796: the previous PD array (a fair
  // value gap) 2878.444 – 2884.004, the area of 1 2876.792 – 2878.332, ATR 4.882.
  const sell = setup({ direction: "bearish", previousBottom: 2878.444, previousTop: 2884.004, zoneBottom: 2876.792, zoneTop: 2878.332, level2: { price: 2884.004 } } as Partial<Setup>);
  const sellBuffer = 0.25 * 4.88228790707021;
  // NAS100 5m BUY, Model 7A, entry 26349.9: the previous PD array 26091.6 – 26127.2,
  // the area of 2 26327.2 – 26356.7, ATR 25.806.
  const buy = setup({ direction: "bullish", model: 71, previousBottom: 26091.6, previousTop: 26127.2, zoneBottom: 26327.2, zoneTop: 26356.7, level2: { price: 26327.2 } } as Partial<Setup>);
  const buyBuffer = 0.25 * 25.80573269807555;

  it("was just above the previous supply's bottom (the desktop's rule): 1.9 above the sell's entry", () => {
    expect(plannedStop(sell, sellBuffer)).toBeCloseTo(2879.6645719767675, 9);
    expect(plannedStop(buy, buyBuffer)).toBeCloseTo(26120.74856682548, 9);
  });

  it("goes beyond the far side of the previous PD array and the zone", () => {
    expect(plannedStop(sell, sellBuffer, true)).toBeCloseTo(2884.004 + sellBuffer, 9); // 2885.22: above the supply's top
    expect(plannedStop(buy, buyBuffer, true)).toBeCloseTo(26091.6 - buyBuffer, 9); // below the demand's bottom
  });

  it("is beyond the zone too when the zone reaches further than the PD array", () => {
    const s = setup({ direction: "bearish", previousBottom: 100, previousTop: 102, zoneBottom: 101, zoneTop: 104 } as Partial<Setup>);
    expect(plannedStop(s, 0.5, true)).toBe(104.5);
    const b = setup({ direction: "bullish", previousBottom: 98, previousTop: 100, zoneBottom: 97, zoneTop: 99 } as Partial<Setup>);
    expect(plannedStop(b, 0.5, true)).toBe(96.5);
  });

  it("keeps each model's own rule when there is no previous PD array", () => {
    const s = setup({ direction: "bearish", model: 5, zoneBottom: 101, zoneTop: 104 } as Partial<Setup>);
    expect(plannedStop(s, 0.5, true)).toBe(plannedStop(s, 0.5));
  });

  it("is on in the website's settings", async () => {
    const { SBT_DEFAULTS } = await import("@/lib/settings");
    const { sbtRules } = await import("@/lib/bot");
    expect(SBT_DEFAULTS.sl_far_edge).toBe(true);
    const { normalize } = await import("@/lib/settings");
    expect(sbtRules(normalize({})).stopFarEdge).toBe(true);
    expect(sbtRules(normalize({ sbt: { ...SBT_DEFAULTS, sl_far_edge: false } })).stopFarEdge).toBe(false);
  });
});
