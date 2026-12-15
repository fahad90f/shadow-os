// SPDX-License-Identifier: GPL-3.0-or-later
// The strategy chart's measure tool (Shift + drag): the change in price, per
// cent and pips, and the bars and time between the two points.
import { describe, expect, it } from "vitest";
import { measure, measureLines, span } from "@/components/measure";

const H = 3_600_000;

describe("measure", () => {
  it("counts gold in pips of 0.10", () => {
    const m = measure("XAUUSD", { time: 0, price: 4000 }, { time: 15 * 5 * 60_000, price: 4012.34 }, 15);
    expect(m.change).toBeCloseTo(12.34, 6);
    expect(m.pips).toBeCloseTo(123.4, 6);
    expect(m.percent).toBeCloseTo(0.3085, 4);
    expect(measureLines(m)).toEqual(["+12.340 (+0.31%) · +123 pips", "15 bars · 1h 15m"]);
  });

  it("counts a currency pair in pips of 0.0001, and down moves as negative", () => {
    const m = measure("EURUSD", { time: 0, price: 1.1 }, { time: 4 * H, price: 1.0975 }, 16);
    expect(m.pips).toBeCloseTo(-25, 6);
    expect(measureLines(m)).toEqual(["−0.002500 (−0.23%) · −25.0 pips", "16 bars · 4h"]);
  });

  it("uses 0.01 for the yen pairs and silver, one point for the indices", () => {
    expect(measure("USDJPY", { time: 0, price: 150 }, { time: 0, price: 150.5 }, 0).pips).toBeCloseTo(50, 6);
    expect(measure("XAGUSD", { time: 0, price: 30 }, { time: 0, price: 30.25 }, 0).pips).toBeCloseTo(25, 6);
    expect(measure("NAS100", { time: 0, price: 21000 }, { time: 0, price: 21150 }, 0).pips).toBeCloseTo(150, 6);
  });

  it("measures backwards in time with negative bars and time", () => {
    const m = measure("XAUUSD", { time: 10 * H, price: 4000 }, { time: 7 * H, price: 4000 }, -3);
    expect(measureLines(m)).toEqual(["0 (0.00%) · 0.0 pips", "−3 bars · −3h"]);
  });
});

describe("span", () => {
  it("writes minutes, hours and days the short way", () => {
    expect(span(0)).toBe("0m");
    expect(span(45 * 60_000)).toBe("45m");
    expect(span(75 * 60_000)).toBe("1h 15m");
    expect(span(2 * H)).toBe("2h");
    expect(span(28 * H)).toBe("1d 4h");
    expect(span(48 * H)).toBe("2d");
    expect(span(-90 * 60_000)).toBe("−1h 30m");
  });

  it("says 1 bar, not 1 bars", () => {
    expect(measureLines(measure("XAUUSD", { time: 0, price: 1 }, { time: 60_000, price: 1 }, 1))[1]).toBe("1 bar · 1m");
  });
});
