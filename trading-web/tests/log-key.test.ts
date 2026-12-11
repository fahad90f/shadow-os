// SPDX-License-Identifier: GPL-3.0-or-later
// The log writes each event once: every WAIT of a new break of structure too
// (a WAIT has no setup id; only the first one on a market used to be written).
import { describe, expect, it } from "vitest";
import { eventKey } from "@/lib/bot";
import { makePoint, makeSetup, type Event } from "@/lib/sbt";

const wait = (time: number, direction: "bullish" | "bearish" = "bearish"): Event => {
  const s = makeSetup();
  s.direction = direction as never;
  s.bos = makePoint(time, 3700, 10);
  return { kind: "wait", setup: s, live: true };
};

describe("the log's key of an event", () => {
  it("tells WAITs apart by their break of structure", () => {
    expect(eventKey(wait(1_000))).not.toBe(eventKey(wait(2_000)));
    expect(eventKey(wait(1_000))).not.toBe(eventKey(wait(1_000, "bullish")));
    expect(eventKey(wait(1_000))).toBe(eventKey(wait(1_000))); // the same WAIT seen again: once
  });

  it("keeps a setup's own key", () => {
    const s = makeSetup();
    s.id = "oanda:XAUUSD:15m:m4:bearish:1";
    expect(eventKey({ kind: "armed", setup: s, live: true })).toBe("oanda:XAUUSD:15m:m4:bearish:1|armed");
    s.shiftedFrom = 4;
    expect(eventKey({ kind: "armed", setup: s, live: true })).toBe("oanda:XAUUSD:15m:m4:bearish:1|armed|4");
  });
});
