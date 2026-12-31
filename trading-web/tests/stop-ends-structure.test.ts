// SPDX-License-Identifier: GPL-3.0-or-later
// A stop ends the structure (Settings -> Strategy, the website's own, on by
// default): with the order of the models, a trade on a structure that hits
// its stop (the engine's own, or the account's stop or trailing stop given to
// Engine.release() as 'stopped') broke the higher low (a sell: the lower
// high), a market structure shift. No model held back behind it carries the
// structure on. A target still hands it on (next model at once), and Models 2
// to 5 invalidated before any trade still hand it to Model 1.
// Checked on the real gold candles of the parity test.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Engine, statusName, type Event, type Setup } from "@/lib/sbt";
import type { Candle } from "@/lib/market/types";
import { normalize, SBT_DEFAULTS } from "@/lib/settings";
import { sbtRules } from "@/lib/bot";

function gold(): Candle[] {
  const text = fs.readFileSync(path.join(__dirname, "../parity/data/paxg-1h.csv"), "utf8");
  return text.split("\n").map((l) => l.trim().split(",")).filter((f) => f.length >= 5 && /^\d+$/.test(f[0]))
    .map((f) => ({ openTime: +f[0], open: +f[1], high: +f[2], low: +f[3], close: +f[4], volume: 0, closed: true }));
}

interface Handed { setup: Setup; from: string } // a model carrying on, and how the one ahead stood then

// Runs the candles. 'release': the account closes every entered trade one
// candle after its entry ('stopped': at its stop or trailing stop).
function run(candles: Candle[], stopEndsStructure: boolean, release: "" | "stop" | "hand" = "") {
  const engine = new Engine({ ...sbtRules(normalize({})), stopEndsStructure, validation: false });
  const handed: Handed[] = [];
  const all: Event[] = [];
  const ended = new Map<string, Setup>(); // closed because the model ahead was stopped, over the whole run
  for (const c of candles) {
    if (release)
      for (const s of engine.setups())
        if (statusName(s.status) === "entered" && s.entryTime < c.openTime) engine.release(s.id, c.openTime, release === "stop");
    const events = engine.close(c);
    all.push(...events);
    for (const s of engine.setups())
      if (s.note.includes("was stopped out on the structure: a market structure shift ended it")) ended.set(s.id, { ...s });
    for (const e of events) {
      if ((e.kind !== "armed" && e.kind !== "triggered" && e.kind !== "entered") || !(e.setup.shiftedFrom > 0) || !e.setup.shiftedOnStop) continue;
      const from = engine.setups().find((x) => x.model === e.setup.shiftedFrom && x.direction === e.setup.direction
                                             && x.level1.time === e.setup.level1.time);
      handed.push({ setup: e.setup, from: from ? statusName(from.status) : "" });
    }
  }
  return { handed, all, ended: [...ended.values()] };
}

describe("a stop ends the structure", () => {
  const candles = gold();

  it("is on by default", () => {
    expect(SBT_DEFAULTS.stop_ends_structure).toBe(true);
    expect(sbtRules(normalize({})).stopEndsStructure).toBe(true);
    expect(sbtRules(normalize({ sbt: { ...SBT_DEFAULTS, stop_ends_structure: false } })).stopEndsStructure).toBe(false);
  });

  it("hands no structure on after a stop; off, the next model carries on", () => {
    const off = run(candles, false), on = run(candles, true);
    expect(off.handed.filter((h) => h.from === "stopped").length).toBeGreaterThan(0); // the old rule, on these candles
    expect(on.handed.filter((h) => h.from === "stopped")).toEqual([]);
    // The models held back behind a stopped trade are closed, and say why.
    expect(on.ended.length).toBeGreaterThan(20);
    for (const s of on.ended) expect(statusName(s.status)).toBe("invalidated");
  });

  it("still hands it on at a target, and from Models 2 to 5 to Model 1 before any trade", () => {
    const on = run(candles, true), off = run(candles, false);
    const atTarget = (r: ReturnType<typeof run>) => r.handed.filter((h) => h.from === "target").length;
    expect(atTarget(on)).toBeGreaterThan(0);
    const toModelOne = (r: ReturnType<typeof run>) =>
      r.all.filter((e) => e.kind === "invalidated" && e.setup.model >= 2 && e.setup.model <= 5 && e.setup.handedTo === 1).length;
    expect(toModelOne(on)).toBeGreaterThan(0);
    expect(toModelOne(on)).toBe(toModelOne(off));
  });

  it("ends it when the account closed the trade at its stop; a close by hand still hands it on", () => {
    const byStop = run(candles, true, "stop"), byHand = run(candles, true, "hand");
    expect(byStop.handed.filter((h) => h.from === "entered")).toEqual([]); // closed at the account's stop: no carry-on
    expect(byHand.handed.filter((h) => h.from === "entered").length).toBeGreaterThan(0); // the next model at once
    // Off: a stop release hands it on as any other.
    expect(run(candles, false, "stop").handed.filter((h) => h.from === "entered").length).toBeGreaterThan(0);
  });
});
