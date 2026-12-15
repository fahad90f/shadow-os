// The QML structure the chart draws for a QML trade: read back from the story
// kept with the trade (lib/state.ts qmlOfStory).
import { describe, expect, it } from "vitest";
import { qmlOfStory } from "@/lib/state";

const story = {
  strategy: "QML model", direction: "bearish", head: 26100, headTime: 3_000, shiftLevel: 25950, shiftLevelTime: 2_000,
  shiftTime: 4_000, qml: 26040,
  zones: [
    { kind: "breaker", top: 26060, bottom: 26020, time: 2_500 },
    { kind: "qml", top: 26040, bottom: 26010, time: 1_000 },
  ],
  golden: { top: 26045, bottom: 26025 }, target: 25900, usdRate: 1,
};

describe("qmlOfStory", () => {
  it("reads a QML trade's breaker, Fib zone, MSS and QML level", () => {
    const q = qmlOfStory(JSON.stringify(story));
    expect(q).toEqual({
      bullish: false, head: 26100, headTime: 3_000, shiftLevel: 25950, shiftLevelTime: 2_000, shiftTime: 4_000,
      qml: 26040, qmlTime: 1_000, breaker: { top: 26060, bottom: 26020, time: 2_500 },
      golden: { top: 26045, bottom: 26025 }, target: 25900, status: "traded",
    });
  });

  it("falls back for an older story without the MSS level's time or the QML price", () => {
    const { shiftLevelTime: _t, qml: _q, ...old } = story;
    const q = qmlOfStory(JSON.stringify(old))!;
    expect(q.shiftLevelTime).toBe(2_500); // the breaker's candle
    expect(q.qml).toBe(26040); // a sell: the shoulder candle's top
  });

  it("is null for an SBT trade and for a broken story", () => {
    expect(qmlOfStory(JSON.stringify({ model: 7, direction: "bullish" }))).toBeNull();
    expect(qmlOfStory("{not json")).toBeNull();
    expect(qmlOfStory(undefined)).toBeNull();
  });
});
