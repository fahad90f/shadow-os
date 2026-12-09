// SPDX-License-Identifier: GPL-3.0-or-later
//
// SBT Model 6A (the website's own): the market structure shift. A BOS that
// made HH and HL confirms that HL; two consecutive candles then close below
// it, the first bearish, the second with its whole body below: a SELL at the
// next candle's open, the stop just above the bottom of the nearest PD array
// above the entry (none: above the HH), the target 3R. Mirrored: a BUY.
// The chart: an earlier bullish structure (trended()) in front of the
// hand-drawn bullish chart, so the chart's BOS (43) makes HH and HL: its
// Level 2, 100.0 at 40, is the confirmed HL. The HH after it is 106.6 (51).

import { describe, expect, it } from "vitest";
import { Engine, defaultSettings, modelLabel, modelOfLabel, modelPlace, zoneName, type Candle, type Event, type Settings, type Setup } from "@/lib/sbt";
import { all, bar, bullish, formingOf, mirror, trended } from "./fixtures/sbt-charts";

// Model 6A alone (the shared validation off, as on the website).
const sixA = (more: Partial<Settings> = {}): Partial<Settings> => ({
  ...all(), model1: false, model2: false, model3: false, model4: false, model5: false, model7a: false, model7b: false,
  model8a: false, model8b: false, model9: false, model10: false, model6a: true, ...more,
});

// The chart up to 51, then the drop: 52 and 53 come down to the HL, 54 (the
// first candle) closes below it, 'second' is 55, then 56 (the entry candle).
function chart(second = bar(55, 99.4, 99.6, 98.6, 98.8), first = bar(54, 100.6, 100.8, 99.2, 99.4)): Candle[] {
  return [
    ...trended(bullish()),
    bar(52, 106.2, 106.3, 103.0, 103.2),
    bar(53, 103.2, 103.4, 100.4, 100.6),
    first,
    second,
    bar(56, 98.8, 99.0, 97.0, 97.2),
  ];
}

function run(v: readonly Candle[], settings: Partial<Settings> = sixA(), upTo = v.length): { engine: Engine; events: Event[] } {
  const engine = new Engine(settings);
  engine.setLive(true);
  const events: Event[] = [];
  for (let i = 0; i < upTo; ++i) events.push(...engine.close(v[i]));
  return { engine, events };
}

const of6a = (events: Event[], kind: string): Setup | undefined => events.find((e) => e.kind === kind && e.setup.model === 61)?.setup;
const t = (i: number) => bar(i, 0, 0, 0, 0).openTime;

describe("SBT Model 6A: the market structure shift", () => {
  it("is named 6A, in line between Model 5 and 7A, its area the MSS", () => {
    expect(modelLabel(61)).toBe("6A");
    expect(modelOfLabel("6A")).toBe(61);
    expect(modelPlace(61)).toBeGreaterThan(modelPlace(5));
    expect(modelPlace(61)).toBeLessThan(modelPlace(71));
    expect(modelPlace(71)).toBe(5); // the others keep their places
    expect(zoneName({ model: 61 } as Setup)).toBe("MSS");
    expect(defaultSettings().model6a).toBe(false); // the engine's (C++) defaults: off
  });

  it("sells at the next open after two closes below the confirmed HL, stop at the PD array above, target 3R", () => {
    const v = chart();
    const { engine, events } = run(v);
    const armed = of6a(events, "armed")!;
    expect(armed.direction).toBe("bearish");
    expect(armed.id).toBe(`m6a:bearish:${t(40)}`);
    expect(armed.level1).toMatchObject({ price: 100.0, time: t(40) }); // the confirmed HL
    expect(armed.level2).toMatchObject({ price: 106.6, time: t(51) }); // the HH before the drop
    expect(armed.bos).toMatchObject({ price: 99.4, time: t(54) }); // the first candle
    const triggered = of6a(events, "triggered")!;
    expect(triggered.retest).toMatchObject({ price: 98.8, time: t(55) }); // the second candle
    const entered = of6a(events, "entered")!;
    expect(entered.entry).toBe(98.8); // the open of 56
    expect(entered.entryTime).toBe(t(56));
    const buffer = 0.25 * engine.atr();
    if (entered.previousTop > entered.previousBottom) {
      expect(entered.previousBottom).toBeGreaterThan(98.8); // the nearest PD array above the entry
      expect(entered.stop).toBeCloseTo(entered.previousBottom + buffer, 9);
      for (const a of engine.pdArrays())
        if (!a.bullish && !a.broken && !(a.kind === "fvg" && a.filled) && a.bottom > 98.8 && a.formed < 56)
          expect(a.bottom).toBeGreaterThanOrEqual(entered.previousBottom - 1e-9);
      // Here: the gap the shift left between 53 and 55 (99.6 .. 100.4).
      expect(entered.previousBottom).toBeCloseTo(99.6, 9);
      expect(entered.previousTop).toBeCloseTo(100.4, 9);
    } else {
      expect(entered.stop).toBeCloseTo(106.6 + buffer, 9); // none: above the HH
    }
    expect(entered.target).toBeCloseTo(98.8 - 3 * (entered.stop - 98.8), 9);
    expect(entered.rewardRisk).toBeCloseTo(3, 9);
    // On the website no other model is on here: 6A is the only setup of the drop.
    expect(events.filter((e) => e.kind === "entered").every((e) => e.setup.model === 61)).toBe(true);
  });

  it("takes the stop above the HH when no PD array lies above the entry", () => {
    const { events } = run(chart(), sixA({ displacementAtr: 99, minGapAtr: 99 })); // no PD arrays at all
    const entered = of6a(events, "entered")!;
    expect(entered.previousTop).toBe(0);
    expect(entered.stop).toBeGreaterThan(106.6);
    expect(entered.target).toBeCloseTo(98.8 - 3 * (entered.stop - 98.8), 9);
  });

  it("is not a proper shift when the second candle's body is not wholly below the HL", () => {
    const { events } = run(chart(bar(55, 99.4, 100.5, 99.2, 100.2)));
    expect(of6a(events, "armed")).toBeTruthy();
    const gone = of6a(events, "invalidated")!;
    expect(gone.note).toBe("not a proper market structure shift: the second candle's body is not wholly below the HL");
    expect(of6a(events, "triggered")).toBeUndefined();
    expect(of6a(events, "entered")).toBeUndefined();
    // A green second candle whose whole body is below counts.
    expect(of6a(run(chart(bar(55, 98.9, 99.6, 98.6, 99.3))).events, "triggered")).toBeTruthy();
  });

  it("needs a bearish first candle", () => {
    const { events } = run(chart(bar(55, 99.4, 99.6, 98.6, 98.8), bar(54, 99.0, 99.8, 98.9, 99.5)));
    expect(events.some((e) => e.setup.model === 61)).toBe(false);
  });

  it("needs a confirmed HL: an HL of the momentum shift alone is not one", () => {
    // Without the earlier structure, the chart's BOS is the momentum shift.
    const v = [...bullish(), bar(37, 106.2, 106.3, 103.0, 103.2), bar(38, 103.2, 103.4, 100.4, 100.6),
      bar(39, 100.6, 100.8, 99.2, 99.4), bar(40, 99.4, 99.6, 98.6, 98.8), bar(41, 98.8, 99.0, 97.0, 97.2)];
    expect(run(v).events.some((e) => e.setup.model === 61)).toBe(false);
  });

  it("is off unless switched on", () => {
    expect(run(chart(), sixA({ model6a: false })).events.some((e) => e.setup.model === 61)).toBe(false);
  });

  it("waits for the second candle to close: no entry on a forming candle before it", () => {
    const v = chart();
    const { engine, events } = run(v, sixA({ touchEntry: true }), 55); // up to the first candle (54)
    expect(of6a(events, "armed")).toBeTruthy();
    events.push(...engine.forming(formingOf(v[55])));
    expect(of6a(events, "triggered")).toBeUndefined();
    expect(of6a(events, "entered")).toBeUndefined();
    events.push(...engine.close(v[55]));
    expect(of6a(events, "triggered")).toBeTruthy();
    events.push(...engine.forming(formingOf(v[56])));
    expect(of6a(events, "entered")?.entry).toBe(98.8); // at the open of 56, as it forms
  });

  it("buys the mirror: two closes above the confirmed LH", () => {
    const { events } = run(mirror(chart()));
    const entered = of6a(events, "entered")!;
    expect(entered.direction).toBe("bullish");
    expect(entered.level1.price).toBeCloseTo(100.0, 9); // the confirmed LH (200 - 100)
    expect(entered.level2.price).toBeCloseTo(93.4, 9); // the LL before the rise
    expect(entered.entry).toBeCloseTo(101.2, 9);
    expect(entered.stop).toBeLessThan(entered.entry);
    expect(entered.target).toBeCloseTo(entered.entry + 3 * (entered.entry - entered.stop), 9);
  });

  it("with the order of the models, trades the structure and holds the other models back", () => {
    const { events, engine } = run(chart(), { ...all(), modelOrder: true, model6a: true });
    expect(of6a(events, "entered")).toBeTruthy();
    // The other bearish models armed on the same break wait behind its trade.
    const others = engine.setups().filter((s) => s.model !== 61 && s.direction === "bearish" && s.level1.time === t(40));
    for (const s of others) expect(s.status === "armed" || s.status === "triggered" || s.status === "entered").toBe(false);
  });
});
