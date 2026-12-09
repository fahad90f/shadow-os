// SPDX-License-Identifier: GPL-3.0-or-later
// Why this setup: every point and condition of a setup, explained from the
// setup itself, for buys and sells, models with their own rules, the settings
// that change the entry and the stop, and where the setup stands now.
import { describe, expect, it } from "vitest";
import { explainSetup, type ExplainContext, type Step } from "@/lib/explain";
import { price, stamp } from "@/lib/format";
import { SBT_DEFAULTS } from "@/lib/settings";
import type { SetupView } from "@/lib/view";

const T = Date.UTC(2026, 11, 7, 9, 0);
const min = (n: number) => T + n * 60_000;

function setup(over: Partial<SetupView> = {}): SetupView {
  return {
    id: "s1", model: 1, label: "1", modelName: "SBT Model 1", zoneName: "Level 2 zone", direction: "bullish", status: "armed", note: "",
    shiftedFrom: "", shiftedOnStop: false,
    level1: { price: 1.105, time: min(10) }, level2: { price: 1.1, time: min(20) }, bos: { price: 1.106, time: min(30) },
    level3: { price: 1.112, time: min(40) }, level3Body: 1.111, level3Confirmed: true,
    zone: { top: 1.1015, bottom: 1.1, time: min(18) }, retest: null, gap: null, mitigation: null, demand: null,
    previous: { top: 1.0985, bottom: 1.097, time: min(5) }, inducement: null,
    entry: 0, entryTime: 0, stop: 0, target: 1.111, rewardRisk: 0, confirmations: [], traded: false, outcome: "", updated: min(40),
    ...over,
  };
}

const ctx = (over: Partial<ExplainContext["sbt"]> = {}, rest: Partial<ExplainContext> = {}): ExplainContext =>
  ({ sbt: { ...SBT_DEFAULTS, ...over }, validation: null, ...rest });
const step = (steps: Step[], title: string) => {
  const s = steps.find((x) => x.title.startsWith(title));
  if (!s) throw new Error(`no step "${title}" in: ${steps.map((x) => x.title).join(", ")}`);
  return s;
};

describe("why this setup", () => {
  it("explains a waiting Model 1 buy point by point", () => {
    const steps = explainSetup(setup(), ctx({}, { planned: { entry: 1.1015, stop: 1.0983, takeProfit: 1.111 } }));
    expect(step(steps, "Level 1").text).toContain(price(1.105));
    expect(step(steps, "Level 1").text).toContain(stamp(min(10)));
    expect(step(steps, "Level 1").text).toContain("external high");
    expect(step(steps, "Level 2").text).toContain("low of that pullback");
    const bos = step(steps, "Break of structure");
    expect(bos.state).toBe("done");
    expect(bos.text).toContain(`closed at ${price(1.106)}, above Level 1`);
    expect(bos.text).toContain("looks for a BUY");
    expect(step(steps, "Shared structure validation")).toMatchObject({ state: "info" });
    expect(step(steps, "Shared structure validation").text).toContain("Off in Settings");
    expect(step(steps, "The Level 2 zone").text).toContain("lowest bearish candle between Level 1 and the BOS");
    expect(step(steps, "Conditions").text).toContain("not mitigated");
    expect(step(steps, "Level 3")).toMatchObject({ state: "done" });
    const retest = step(steps, "The retest");
    expect(retest.state).toBe("waiting");
    // The default: no trade on the test candle; it has to close inside the zone, valid, then the next open.
    expect(retest.text).toContain("No trade on the test candle: the bot waits for it to close, then checks it");
    expect(retest.text).toContain("close inside it, after Level 3 was confirmed and without a new high first, and be the zone's first test");
    expect(retest.text).toContain("Only then the entry, at the next candle's open");
    expect(retest.text).toContain("closes below the zone");
    expect(step(steps, "Entry")).toMatchObject({ state: "waiting" });
    const sl = step(steps, "Stop loss");
    expect(sl.text).toContain(price(1.0983)); // the planned stop, before the retest
    expect(sl.text).toContain(`just below the top of the previous PD array ${price(1.097)} – ${price(1.0985)}`);
    const tp = step(steps, "Take profit");
    expect(tp.text).toContain("Level 3's body");
    expect(tp.text).toMatch(/Reward to risk \d+\.\d\d/);
    expect(steps.at(-1)).toMatchObject({ title: "Now", state: "waiting", text: "Armed: waiting for the retest." });
  });

  it("explains an entered Model 4 sell, its gap and a stop without a previous PD array", () => {
    const s = setup({
      model: 4, label: "4", modelName: "SBT Model 4", zoneName: "MCOB zone", direction: "bearish", status: "entered", previous: null,
      level1: { price: 19_800, time: min(10) }, level2: { price: 19_900, time: min(20) }, bos: { price: 19_780, time: min(30) },
      level3: { price: 19_600, time: min(40) }, level3Body: 19_620, zone: { top: 19_880, bottom: 19_850, time: min(25) },
      gap: { top: 19_840, bottom: 19_820, time: min(27) }, retest: { price: 19_850, time: min(50) },
      entry: 19_850, entryTime: min(50), stop: 19_925, target: 19_620,
    });
    const steps = explainSetup(s, ctx());
    expect(step(steps, "Level 1").text).toContain("external low");
    expect(step(steps, "Break of structure").text).toContain("below Level 1");
    expect(step(steps, "Break of structure").text).toContain("looks for a SELL");
    expect(step(steps, "The MCOB").text).toContain("last bullish candle before the BOS");
    expect(step(steps, "The fair value gap after it")).toMatchObject({ state: "done" });
    expect(step(steps, "The fair value gap after it").text).toContain("MCOB plus the gap make Model 4");
    expect(step(steps, "The retest").text).toBe(`The test candle of ${stamp(min(50))} closed at ${price(19_850)}, inside the MCOB zone, `
      + "after Level 3 was confirmed and without a new low first: valid.");
    expect(step(steps, "Entry")).toMatchObject({ state: "done" });
    expect(step(steps, "Entry").text).toContain(`SELL at ${price(19_850)}`);
    expect(step(steps, "Stop loss").text).toContain("above the MCOB zone and Level 2");
    expect(step(steps, "Take profit").text).toContain("bottom of the Level 3 candle's body");
    expect(step(steps, "Take profit").text).toContain("Reward to risk 3.07");
    expect(steps.at(-1)).toMatchObject({ title: "Now", state: "done", text: "In the trade." });
  });

  it("shows a failed shared validation of the same break, and a passed one", () => {
    const failed = explainSetup(setup(), ctx({ validation: true }, {
      validation: { enabled: true, time: min(30), direction: "bullish", passed: false, pattern: 0, trend: -1, momentumShift: true,
        note: "the momentum shift (the first break against the trend) is not traded" },
    }));
    expect(step(failed, "Shared structure validation")).toMatchObject({ state: "failed" });
    expect(step(failed, "Shared structure validation").text).toContain("WAIT: the momentum shift");
    const passed = explainSetup(setup(), ctx({ validation: true }, {
      validation: { enabled: true, time: min(30), direction: "bullish", passed: true, pattern: 2, trend: 1, momentumShift: false, note: "" },
    }));
    expect(step(passed, "Shared structure validation")).toMatchObject({ state: "done" });
    expect(step(passed, "Shared structure validation").text).toContain("(pattern 2)");
    expect(step(passed, "Shared structure validation").text).toContain("a higher low");
  });

  it("waits for Model 7A's inducement, and follows Model 10's sweep", () => {
    const seven = explainSetup(setup({ model: 71, label: "7A", modelName: "SBT Model 7A", zoneName: "area of 2" }), ctx());
    expect(step(seven, "The area of 2").text).toContain("already tested before the break of structure");
    expect(step(seven, "The inducement")).toMatchObject({ state: "waiting" });
    expect(step(seven, "The inducement").text).toContain("support above");
    expect(seven.some((s) => s.title.startsWith("Conditions"))).toBe(false); // Models 1 to 5 only
    const ten = explainSetup(setup({
      model: 10, label: "10", modelName: "SBT Model 10", zoneName: "area of 2", gap: { top: 1.0985, bottom: 1.097, time: min(5) },
      mitigation: { price: 1.1005, swept: true, sweep: 1.0995 },
    }), ctx());
    expect(step(ten, "The previous PD array")).toMatchObject({ state: "done" });
    expect(step(ten, "Or the mitigation sweep")).toMatchObject({ state: "done" });
    expect(step(ten, "Or the mitigation sweep").text).toContain(`swept to ${price(1.0995)}`);
    expect(step(ten, "The retest").text).toContain("close back within the area of 2"); // Models 9 and 10 keep their own rule
    expect(step(ten, "Stop loss").text).toContain(`beyond the sweep (${price(1.0995)})`);
  });

  it("follows the settings: the close rule, a fixed stop, the required PD array", () => {
    const touch = explainSetup(setup(), ctx({ touch_entry: true }));
    expect(step(touch, "The retest").text).toContain(`touches the top of the Level 2 zone (${price(1.1015)})`);
    expect(step(touch, "Entry").text).toContain(`BUY at the first touch of the zone, ${price(1.1015)}`);
    const close = explainSetup(setup({ previous: null }), ctx({ touch_entry: false }));
    expect(step(close, "The retest").text).toContain("Only then the entry, at the next candle's open");
    expect(step(close, "Entry").text).toBe("BUY at the open of the candle after the one that closes in the zone.");
    expect(step(close, "Stop loss").text).toContain("below the Level 2 zone and Level 2");
    expect(step(close, "Stop loss").text).toContain("beyond the testing candle's low");
    const fixed = explainSetup(setup(), ctx({ sl_pips: 30, tp_pips: 60 }));
    expect(step(fixed, "Stop loss").text).toContain("fixed distance from the entry, set in Settings (30 pips)");
    expect(step(fixed, "Take profit").text).toContain("(60 pips)");
    const pd = explainSetup(setup(), ctx({ require_pd_array: true }));
    expect(step(pd, "A PD array confirms the retest")).toMatchObject({ state: "waiting" });
  });

  it("says why a setup ended, and the hand-over between models", () => {
    const ended = explainSetup(setup({ status: "invalidated", note: "a candle closed below the Level 2 zone" }), ctx());
    expect(titles(ended)).not.toContain("The retest");
    expect(step(ended, "Entry")).toMatchObject({ state: "info", text: "No entry was made." });
    expect(ended.at(-1)).toMatchObject({ state: "failed", text: "Invalidated: a candle closed below the Level 2 zone." });
    const missed = explainSetup(setup({ status: "entered", entry: 1.1015, entryTime: min(50), stop: 1.0983, outcome: "Missed: the entry came before the bot looked." }), ctx());
    expect(missed.at(-1)?.text).toBe("In the trade. Missed: the entry came before the bot looked.");
    const handed = explainSetup(setup({ shiftedFrom: "4", shiftedOnStop: true }), ctx());
    expect(step(handed, "The order of the models").text).toContain("Taken over from SBT Model 4, which was stopped out");
  });
});

const titles = (list: Step[]) => list.map((s) => s.title);

describe("why this setup: prices", () => {
  it("names a zone of one price once, and keeps a range in brackets", () => {
    const flat = explainSetup(setup({ model: 3, label: "3", modelName: "SBT Model 3", zoneName: "area of 1", zone: { top: 1.1, bottom: 1.1, time: min(10) } }), ctx());
    expect(step(flat, "The area of 1").text.startsWith(`${price(1.1)}: `)).toBe(true);
    expect(step(flat, "The retest").text).toContain(`area of 1 (${price(1.1)})`);
    expect(step(explainSetup(setup(), ctx()), "The retest").text).toContain(`Level 2 zone (${price(1.1)} – ${price(1.1015)})`);
  });
});

describe("why this setup: a setup saved before the previous PD array was kept", () => {
  it("gives the stop's rule instead of saying there is none", () => {
    const old = setup({ model: 5, label: "5", modelName: "SBT Model 5", zoneName: "SCOB zone" });
    delete old.previous;
    const text = step(explainSetup(old, ctx()), "Stop loss").text;
    expect(text).toContain("just below the top of the previous PD array below the zone");
    expect(text).toContain("without one, below the zone");
    expect(text).not.toContain("There is no previous PD array");
  });
});

describe("why this setup: SBT Model 6A, the market structure shift", () => {
  const mss = (over: Partial<SetupView> = {}) => setup({
    model: 61, label: "6A", modelName: "SBT Model 6A", zoneName: "MSS", direction: "bearish", status: "armed",
    level1: { price: 100, time: min(10) }, level2: { price: 106.6, time: min(20) }, bos: { price: 99.4, time: min(30) },
    retest: null, previous: undefined, stop: 0, target: 0, ...over,
  });

  it("waits for the second candle, with the stop's rule and the 1R target", () => {
    const steps = explainSetup(mss(), ctx());
    expect(step(steps, "The trend (HH and HL)").text).toContain("its Level 2 is the confirmed HL");
    expect(step(steps, "The confirmed HL").text).toContain(price(100));
    expect(step(steps, "The HH").text).toContain(price(106.6));
    expect(step(steps, "Shared structure validation")).toMatchObject({ state: "info" });
    expect(step(steps, "First candle").text).toContain(`closed at ${price(99.4)}, below the HL`);
    expect(step(steps, "Second candle")).toMatchObject({ state: "waiting" });
    expect(step(steps, "Second candle").text).toContain("whole body below the HL");
    expect(step(steps, "Stop loss").text).toContain("just above the bottom of the nearest PD array above the entry; without one, above the HH");
    expect(step(steps, "Take profit").text).toContain("1R, the same distance from the entry as the stop (1:1)");
    expect(steps.at(-1)).toMatchObject({ state: "waiting", text: "Waiting for the second candle to close below the HL." });
    expect(titles(steps)).not.toContain("Level 1 (mark 1)"); // its own steps, not the 1-2-3's
  });

  it("says why it was not a proper shift, and explains a buy", () => {
    const failed = explainSetup(mss({ status: "invalidated", note: "not a proper market structure shift: the second candle's body is not wholly below the HL" }), ctx());
    expect(step(failed, "Second candle")).toMatchObject({ state: "failed",
      text: "Not a proper market structure shift: the second candle's body is not wholly below the HL." });
    const buy = explainSetup(mss({ direction: "bullish", status: "entered", retest: { price: 101.2, time: min(31) }, entry: 101.2, entryTime: min(32),
      stop: 100.1, target: 102.3, previous: null, level2: { price: 93.4, time: min(20) } }), ctx());
    expect(step(buy, "The trend (LL and LH)").text).toContain("confirmed LH");
    expect(step(buy, "Second candle (mark MSS 2)").text).toContain("whole body above the LH");
    expect(step(buy, "Entry").text).toContain(`BUY at ${price(101.2)}`);
    expect(step(buy, "Stop loss").text).toContain(`no PD array below the entry, so just below the LL (${price(93.4)})`);
    expect(step(buy, "Take profit").text).toContain("Reward to risk 1.00");
  });
});
