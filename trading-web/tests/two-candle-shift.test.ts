// SPDX-License-Identifier: GPL-3.0-or-later
// Two candles through Level 2 end the structure (Settings -> Strategy, the
// website's own, on by default): two bearish candles in a row both closing
// below a bullish structure's Level 2 (the higher low) end every setup still
// pending on it, every model; two bullish candles closing above a bearish
// structure's Level 2 (the lower high) the same way. A trade already open is
// left alone. Checked on the real gold candles of the parity test.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Engine, statusName, type Event } from "@/lib/sbt";
import type { Candle } from "@/lib/market/types";
import { normalize, SBT_DEFAULTS } from "@/lib/settings";
import { sbtRules } from "@/lib/bot";

function gold(): Candle[] {
  const text = fs.readFileSync(path.join(__dirname, "../parity/data/paxg-1h.csv"), "utf8");
  return text.split("\n").map((l) => l.trim().split(",")).filter((f) => f.length >= 5 && /^\d+$/.test(f[0]))
    .map((f) => ({ openTime: +f[0], open: +f[1], high: +f[2], low: +f[3], close: +f[4], volume: 0, closed: true }));
}

const NOTE = /^two (bearish|bullish) candles in a row closed (below|above) Level 2/;

function run(candles: Candle[], twoCandleShift: boolean) {
  const engine = new Engine({ ...sbtRules(normalize({})), twoCandleShift, validation: false });
  const all: Event[] = [];
  const statusBefore = new Map<string, string>(); // each setup's status before the candle that ended it
  for (const c of candles) {
    for (const s of engine.setups()) statusBefore.set(s.id, statusName(s.status));
    all.push(...engine.close(c));
  }
  return { all, setups: engine.setups(), statusBefore };
}

describe("two candles through Level 2 end the structure", () => {
  const candles = gold();
  const at = new Map(candles.map((c, i) => [c.openTime, i]));

  it("is on by default", () => {
    expect(SBT_DEFAULTS.two_candle_shift).toBe(true);
    expect(sbtRules(normalize({})).twoCandleShift).toBe(true);
    expect(sbtRules(normalize({ sbt: { ...SBT_DEFAULTS, two_candle_shift: false } })).twoCandleShift).toBe(false);
  });

  it("ends pending setups after two candles of the other side close beyond Level 2, both ways", () => {
    const on = run(candles, true);
    const ended = on.all.filter((e) => e.kind === "invalidated" && NOTE.test(e.setup.note));
    expect(ended.filter((e) => e.setup.direction === "bullish").length).toBeGreaterThan(0);
    expect(ended.filter((e) => e.setup.direction === "bearish").length).toBeGreaterThan(0);
    for (const e of ended) {
      const i = at.get(e.setup.outcomeTime)!;
      const bull = e.setup.direction === "bullish";
      for (const x of [candles[i - 1], candles[i]]) {
        if (bull) {
          expect(x.close).toBeLessThan(x.open); // bearish
          expect(x.close).toBeLessThan(e.setup.level2.price); // its body closed below the higher low
        } else {
          expect(x.close).toBeGreaterThan(x.open); // bullish
          expect(x.close).toBeGreaterThan(e.setup.level2.price); // above the lower high
        }
      }
      expect(i - 1).toBeGreaterThan(e.setup.bos.index); // both after the structure's break
    }
  });

  it("never ends an open trade, and does nothing when off", () => {
    const on = run(candles, true);
    for (const s of on.setups.filter((x) => NOTE.test(x.note)))
      expect(["armed", "triggered", "invalidated"]).toContain(on.statusBefore.get(s.id)); // pending (or held back), never entered
    const off = run(candles, false);
    expect(off.all.filter((e) => NOTE.test(e.setup.note))).toEqual([]);
    expect(off.setups.filter((s) => NOTE.test(s.note))).toEqual([]);
    // On, fewer trades are opened on structures the market already turned against.
    const entries = (r: ReturnType<typeof run>) => r.all.filter((e) => e.kind === "entered").length;
    expect(entries(on)).toBeLessThanOrEqual(entries(off));
  });
});
