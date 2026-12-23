// SPDX-License-Identifier: GPL-3.0-or-later
// The 5 waves rule (Settings -> Strategy, the website's own, off by default;
// Settings.fiveWaves in lib/sbt): five waves against the trend, inside its
// own range, end it. In a bullish structure, from its top: wave 1 down, wave
// 2 up (not above the top), wave 3 down (a close below wave 1's low), wave 4
// up (not above wave 2's high), and the fifth: a candle that closes below
// wave 3's low. That close is a break of structure with wave 3 as its Level 1
// and wave 4 as its Level 2; the structure is bearish from it, and the models
// trade that break (it is not a momentum shift waited past). A bearish
// structure the other way up. Checked on hand-drawn charts, both ways (the
// second is the first upside down: every price p becomes 200 - p).
import { describe, expect, it } from "vitest";
import { Engine, type Candle, type Event, type Settings } from "@/lib/sbt";
import { normalize, SBT_DEFAULTS } from "@/lib/settings";
import { sbtRules, setupView } from "@/lib/bot";
import { all, fiveWavesDown, fiveWavesNewTop, fiveWavesWave4Over, fiveWavesWick, mirror } from "./fixtures/sbt-charts";

const on = (more: Partial<Settings> = {}): Partial<Settings> => ({ ...all(), fiveWaves: true, ...more });
const way = (down: boolean) => (v: Candle[]) => (down ? v : mirror(v)); // down: the waves run down inside a bullish structure
const px = (down: boolean) => (p: number) => (down ? p : 200 - p);
const name = (down: boolean) => (down ? "five waves down inside a bullish structure" : "five waves up inside a bearish structure");

function play(v: readonly Candle[], s: Partial<Settings>, upTo = v.length) {
  const engine = new Engine(s);
  engine.setLive(true);
  const events: Event[] = [];
  const at: Event[][] = [];
  for (let i = 0; i < upTo && i < v.length; ++i) {
    const now = engine.close(v[i]);
    at.push(now);
    events.push(...now);
  }
  return { engine, events, at };
}

const near = (a: number, b: number) => expect(Math.abs(a - b), `${a} vs ${b}`).toBeLessThan(1e-9);

describe("the 5 waves rule", () => {
  it("is off by default, on the website and in the engine", () => {
    expect(SBT_DEFAULTS.five_waves).toBe(false);
    expect(sbtRules(normalize({})).fiveWaves).toBe(false);
    expect(sbtRules(normalize({ sbt: { ...SBT_DEFAULTS, five_waves: true } })).fiveWaves).toBe(true);
    expect(all().fiveWaves).toBeUndefined();
  });

  for (const down of [true, false]) {
    const m = way(down);
    const p = px(down);
    const fresh = down ? "bearish" : "bullish"; // the new structure's direction
    const old = down ? "bullish" : "bearish";

    it(`${name(down)}: the count`, () => {
      const v = m(fiveWavesDown());
      const stage = (upTo: number) => play(v, on(), upTo).engine.waves();
      // The old trend's extreme, then wave 1 once a candle closed beyond the far side of its low's candle.
      let w = stage(32);
      expect(w.trend).toBe(down ? 1 : -1);
      expect(w.stage).toBe(0);
      near(w.origin.price, p(106.5));
      w = stage(33);
      expect(w.stage).toBe(1);
      near(w.wave1.price, p(103.9));
      expect(w.wave1.time).toBe(v[31].openTime);
      // Wave 3 begins with the close beyond wave 1; wave 2 is the extreme before it.
      w = stage(36);
      expect(w.stage).toBe(3);
      near(w.wave2.price, p(105.9));
      expect(w.wave2.time).toBe(v[33].openTime);
      // Wave 3 is a turn at 37, and wave 4 runs.
      w = stage(40);
      expect(w.stage).toBe(4);
      near(w.wave3.price, p(102.6));
      expect(w.wave3.time).toBe(v[36].openTime);
      near(w.running.price, p(104.4));
    });

    it(`${name(down)}: the fifth wave's close is a break of structure, traded`, () => {
      const v = m(fiveWavesDown());
      const r = play(v, on());
      const now = r.at[40];
      // The old structure's setups still waiting end with it.
      expect(now.some((e) => e.kind === "invalidated" && e.setup.direction === old && e.setup.note === "a newer break of structure replaced its structure")).toBe(true);
      // The models are armed on the break: Level 1 is wave 3, Level 2 wave 4.
      const armed = now.filter((e) => e.kind === "armed");
      expect(armed.length).toBeGreaterThan(0);
      for (const e of armed) {
        expect(e.setup.waves).toBe(true);
        expect(e.setup.direction).toBe(fresh);
        near(e.setup.level1.price, p(102.6));
        expect(e.setup.level1.time).toBe(v[36].openTime);
        near(e.setup.level2.price, p(104.4));
        expect(e.setup.level2.time).toBe(v[38].openTime);
        near(e.setup.bos.price, p(102.3));
        expect(e.setup.bos.time).toBe(v[40].openTime);
      }
      expect(now.some((e) => e.kind === "wait")).toBe(false);
      // A trade of the new direction comes of it: the Level 2 zone tested at 43, entered at 44, its target at 45.
      const entered = r.events.find((e) => e.kind === "entered" && e.setup.waves && e.setup.model === 4);
      expect(entered?.setup.direction).toBe(fresh);
      near(entered!.setup.entry, p(103.7));
      expect(r.events.some((e) => e.kind === "target" && e.setup.id === entered!.setup.id)).toBe(true);
    });

    it(`${name(down)}: the break is recorded with its waves, and the trend is the new one`, () => {
      const v = m(fiveWavesDown());
      const r = play(v, on({ validation: true }), 41);
      const shift = r.engine.waveShift();
      expect(shift?.direction).toBe(fresh);
      near(shift!.origin.price, p(106.5));
      near(shift!.wave1.price, p(103.9));
      near(shift!.wave2.price, p(105.9));
      near(shift!.wave3.price, p(102.6));
      near(shift!.wave4.price, p(104.4));
      near(shift!.bos.price, p(102.3));
      // The shared validation read it as a break of the new trend, not as the momentum shift:
      // wave 2 stands where the previous Level 2 would, and wave 4 is the lower high (higher low) after it.
      const check = r.engine.validation();
      expect(check.direction).toBe(fresh);
      expect(check.momentumShift).toBe(false);
      expect(check.passed).toBe(true);
      near(check.previousLevel2, p(105.9));
      // The count now runs against the new trend, from the fifth wave's candle.
      expect(r.engine.waves().trend).toBe(down ? -1 : 1);
      // The next break the same way is one of the trend, traded too (45: Level 1 101.2).
      const later = play(v, on({ validation: true }));
      const next = later.at[45].filter((e) => e.kind === "armed" && e.setup.direction === fresh);
      expect(next.length).toBeGreaterThan(0);
      for (const e of next) expect(e.setup.waves).toBe(false);
      near(next[0].setup.level1.price, p(101.2));
    });

    it(`${name(down)}: off, nothing of it happens`, () => {
      const v = m(fiveWavesDown());
      const r = play(v, all());
      expect(r.engine.waves().trend).toBe(0);
      expect(r.engine.waveShift()).toBeNull();
      expect(r.events.some((e) => e.setup.waves)).toBe(false);
      expect(r.at[40].some((e) => e.kind === "armed" && e.setup.direction === fresh)).toBe(false);
    });

    it(`${name(down)}: wave 4 beyond wave 2 is no lower high: the count goes on from wave 3`, () => {
      const v = m(fiveWavesWave4Over());
      const r = play(v, on());
      // Not at 40: wave 3's low became wave 1 when 38 went above wave 2's high.
      expect(r.at[40].some((e) => e.setup.waves)).toBe(false);
      const w = play(v, on(), 39).engine.waves();
      expect(w.stage).toBe(1);
      near(w.wave1.price, p(102.6));
      // The fifth wave of that count is the close at 45: wave 3 is 101.2, wave 4 103.9.
      const armed = r.at[45].filter((e) => e.kind === "armed" && e.setup.waves);
      expect(armed.length).toBeGreaterThan(0);
      near(armed[0].setup.level1.price, p(101.2));
      near(armed[0].setup.level2.price, p(103.9));
      near(r.engine.waveShift()!.wave2.price, p(106.0));
    });

    it(`${name(down)}: a new extreme of the trend starts the count again`, () => {
      const v = m(fiveWavesNewTop());
      const r = play(v, on());
      const w = play(v, on(), 34).engine.waves();
      expect(w.stage).toBe(0);
      near(w.origin.price, p(106.6));
      expect(r.at[40].some((e) => e.setup.waves)).toBe(false);
      expect(r.at[45].some((e) => e.kind === "armed" && e.setup.waves)).toBe(true);
    });

    it(`${name(down)}: a wick beyond wave 3 is not the fifth wave, a close is`, () => {
      const v = m(fiveWavesWick());
      const r = play(v, on());
      expect(r.at[39].some((e) => e.setup.waves)).toBe(false);
      expect(play(v, on(), 40).engine.waves().stage).toBe(4);
      expect(r.at[40].some((e) => e.kind === "armed" && e.setup.waves)).toBe(true);
    });

    it(`${name(down)}: the chart gets the waves of a five-wave setup`, () => {
      const v = m(fiveWavesDown());
      const r = play(v, on(), 41);
      const state = { liveSince: 0, lastTick: 0, traded: [], placed: [], outcomes: {}, logged: [], lastDecision: null };
      const s = r.engine.setups().find((x) => x.waves && x.status === "armed")!;
      const view = setupView(s, state, r.engine.waveShift());
      near(view.waves!.origin.price, p(106.5));
      near(view.waves!.wave1.price, p(103.9));
      near(view.waves!.wave2.price, p(105.9));
      expect(view.waves!.wave1.time).toBe(v[31].openTime);
      near(view.level1!.price, p(102.6)); // wave 3
      near(view.level2!.price, p(104.4)); // wave 4
      // Without the count (a later one replaced it) the setup still says it is one; any other setup has no such key.
      expect(setupView(s, state, null).waves).toBeNull();
      const plain = r.engine.setups().find((x) => !x.waves)!;
      expect("waves" in setupView(plain, state, r.engine.waveShift())).toBe(false);
    });
  }
});
