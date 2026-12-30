// SPDX-License-Identifier: GPL-3.0-or-later
// Level 3 and the target follow a new extreme (Settings -> Strategy, the
// website's own, on by default; Settings.level3Follows in lib/sbt): the price
// pulls back after the break of structure (that confirms Level 3), goes on to
// a new high (a sell: a new low) and only then comes back to the zone. The
// extreme of the leg is the new one, and the target is its candle's body, not
// the first one's. Checked on the hand-drawn charts of the engine's own tests,
// both ways, and on the GBP/USD 3m candles of the trade that showed it.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Engine, type Candle, type Event, type Settings } from "@/lib/sbt";
import { normalize, SBT_DEFAULTS, type SbtSettings } from "@/lib/settings";
import { sbtRules } from "@/lib/bot";
import { all, level3FollowsCharts, MODEL_CHARTS, modelOne, side } from "./fixtures/sbt-charts";

const on = (s: Settings = all()): Settings => ({ ...s, level3Follows: true });

function run(v: readonly Candle[], s: Partial<Settings>): Event[] {
  const engine = new Engine(s);
  engine.setLive(true);
  const events: Event[] = [];
  for (const c of v) events.push(...engine.close(c));
  return events;
}

const of = (events: Event[], kind: string, model: number) => events.find((e) => e.kind === kind && e.setup.model === model)?.setup ?? null;
const story = (events: Event[]) =>
  events.map((e) => `${e.kind} m${e.setup.model} ${e.setup.direction} @${e.setup.updated} entry ${e.setup.entry} stop ${e.setup.stop} target ${e.setup.target} ${e.setup.note}`);
const bodyOf = (c: Candle, bull: boolean) => (bull ? Math.max(c.open, c.close) : Math.min(c.open, c.close));

describe("Level 3 and the target follow a new extreme until the zone is tested", () => {
  it("is on by default on the website, off in the engine's own (desktop) settings", () => {
    expect(SBT_DEFAULTS.level3_follows).toBe(true);
    expect(sbtRules(normalize({})).level3Follows).toBe(true);
    expect(sbtRules(normalize({ sbt: { ...SBT_DEFAULTS, level3_follows: false } })).level3Follows).toBe(false);
    // Settings saved before the option existed get it switched on.
    const { level3_follows: _dropped, ...before } = SBT_DEFAULTS;
    expect(normalize({ sbt: before as SbtSettings }).sbt.level3_follows).toBe(true);
    expect(all().level3Follows).toBeUndefined();
  });

  for (const chart of level3FollowsCharts()) {
    for (const bull of [true, false]) {
      it(`Model ${chart.model} (${bull ? "buy" : "sell"}): the target is the body of the new extreme's candle`, () => {
        const v = side(chart.candles, bull);
        const rules = chart.model === 1 ? modelOne() : all();
        const before = run(v, rules), after = run(v, on(rules));
        const was = of(before, "entered", chart.model)!, is = of(after, "entered", chart.model)!;
        // Off (the desktop rule): the first extreme (30).
        expect(was.level3.time).toBe(v[30].openTime);
        expect(was.target).toBeCloseTo(bodyOf(v[30], bull), 10);
        // On: the new one, and the same trade otherwise.
        const next = v[chart.extreme];
        expect(is.level3.time).toBe(next.openTime);
        expect(is.level3.price).toBe(bull ? next.high : next.low);
        expect(is.level3Confirmed).toBe(true);
        expect(is.target).toBeCloseTo(bodyOf(next, bull), 10);
        expect([is.entryTime, is.entry, is.stop]).toEqual([was.entryTime, was.entry, was.stop]);
        expect(is.rewardRisk).toBeGreaterThan(was.rewardRisk);
        // The trade closes at the new target.
        expect(of(after, "target", chart.model)?.target).toBe(is.target);
      });
    }
  }

  it("GBP/USD 3m of 30 December 2026 (Model 4 sell): the target is the 10:06 candle's body, not the 09:48 one's", () => {
    const v = fs.readFileSync(path.join(__dirname, "fixtures/gbpusd-3m-2026-12-30.csv"), "utf8").split("\n")
      .filter((l) => l && !l.startsWith("#"))
      .map((l): Candle => {
        const [openTime, open, high, low, close] = l.split(",").map(Number);
        return { openTime, open, high, low, close, volume: 1, closed: true };
      });
    const four: Settings = {
      ...modelOne(), model1: false, model4: true, strictImpulse: false,
      stopFarEdge: true, areaFullWick: true, wickTest: true, testAfterLeave: true,
    };
    const was = of(run(v, four), "entered", 4)!, is = of(run(v, on(four)), "entered", 4)!;
    const time = (t: number) => new Date(t).toISOString().slice(11, 16);
    expect([time(was.level3.time), was.level3.price, was.target]).toEqual(["09:48", 1.2707, 1.27075]);
    expect([time(is.level3.time), is.level3.price, is.target]).toEqual(["10:06", 1.27029, 1.2704]);
    expect([time(is.entryTime), is.entry, is.zoneBottom, is.zoneTop]).toEqual(["10:15", 1.27138, 1.2712, 1.27154]);
    expect([was.entryTime, was.entry, was.stop]).toEqual([is.entryTime, is.entry, is.stop]);
  });

  it("changes nothing on the models' own charts, where no new extreme follows Level 3", () => {
    for (const [, chart] of MODEL_CHARTS) {
      for (const bull of [true, false]) {
        const v = side(chart(), bull);
        expect(story(run(v, on()))).toEqual(story(run(v, all())));
      }
    }
  });
});
