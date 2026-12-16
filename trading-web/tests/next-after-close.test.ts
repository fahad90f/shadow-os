// SPDX-License-Identifier: GPL-3.0-or-later
// After a trade closes, the next model at once (Settings -> Strategy, the
// website's own, on by default): with the order of the models, the models
// held back behind a trade on a structure carry on when it closes at its
// target too (the desktop app closes them there), and when the account closed
// it early (Engine.release(): the trailing stop, by hand). No cooldown.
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

// Runs the candles; 'release' closes every entered trade on the account one candle after its entry.
function run(candles: Candle[], nextAfterClose: boolean, release: boolean) {
  const engine = new Engine({ ...sbtRules(normalize({})), nextAfterClose, validation: false });
  const handed: Handed[] = [];
  const all: Event[] = [];
  for (const c of candles) {
    if (release)
      for (const s of engine.setups()) if (statusName(s.status) === "entered" && s.entryTime < c.openTime) engine.release(s.id, c.openTime);
    const events = engine.close(c);
    all.push(...events);
    for (const e of events) {
      if ((e.kind !== "armed" && e.kind !== "triggered") || !(e.setup.shiftedFrom > 0)) continue;
      const from = engine.setups().find((x) => x.model === e.setup.shiftedFrom && x.direction === e.setup.direction
                                             && x.level1.time === e.setup.level1.time);
      handed.push({ setup: e.setup, from: from ? statusName(from.status) : "" });
    }
  }
  return { handed, all };
}

describe("after a trade closes, the next model at once", () => {
  const candles = gold();

  it("is on by default", () => {
    expect(SBT_DEFAULTS.next_after_close).toBe(true);
    expect(sbtRules(normalize({})).nextAfterClose).toBe(true);
    expect(sbtRules(normalize({ sbt: { ...SBT_DEFAULTS, next_after_close: false } })).nextAfterClose).toBe(false);
  });

  it("hands the structure on at the target; off, only a stop does", () => {
    const on = run(candles, true, false).handed, off = run(candles, false, false).handed;
    expect(off.filter((h) => h.from === "target")).toEqual([]);
    const atTarget = on.filter((h) => h.from === "target");
    expect(atTarget.length).toBeGreaterThan(0);
    for (const h of atTarget) expect(h.setup.shiftedOnStop).toBe(true); // its trade closed (not invalidated)
  });

  it("hands it on when the account closed the trade early; off, a release changes nothing", () => {
    const on = run(candles, true, true).handed;
    const early = on.filter((h) => h.from === "entered"); // the engine still counts it as trading: the account closed it
    expect(early.length).toBeGreaterThan(0);
    for (const h of early) expect(h.setup.shiftedOnStop).toBe(true);
    // Without the option the releases are ignored: the same events, field by field.
    const plain = run(candles, false, false).all, released = run(candles, false, true).all;
    expect(JSON.stringify(released)).toBe(JSON.stringify(plain));
  });
});
