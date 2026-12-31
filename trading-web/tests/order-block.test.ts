// SPDX-License-Identifier: GPL-3.0-or-later
// The order block of Models 4 (MCOB) and 5 (SCOB) at the extreme candle
// (Settings → "Order block at the extreme candle", the website's own, on by
// default; blockExtreme in lib/sbt): the highest bullish candle of a sell, the
// lowest bearish one of a buy. The rule before it (off) took the last such
// candle before the break of structure, however small.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { sbtRules, signalFor } from "@/lib/bot";
import { Engine, type Candle, type Event, type Setup } from "@/lib/sbt";
import { normalize, SBT_DEFAULTS, type SbtSettings } from "@/lib/settings";
import { all } from "./fixtures/sbt-charts";

const read = (file: string): Candle[] => fs.readFileSync(path.join(__dirname, file), "utf8").split("\n")
  .map((l) => l.trim().split(",")).filter((f) => f.length >= 5 && /^\d+$/.test(f[0]))
  .map((f) => ({ openTime: +f[0], open: +f[1], high: +f[2], low: +f[3], close: +f[4], volume: 1, closed: true }));
const flip = (v: Candle[], mid: number): Candle[] =>
  v.map((c) => ({ ...c, open: 2 * mid - c.open, high: 2 * mid - c.low, low: 2 * mid - c.high, close: 2 * mid - c.close }));
function engineOf(symbol: string, o: Partial<SbtSettings> = {}): Engine {
  const e = new Engine(sbtRules(normalize({ symbol, sbt: { ...SBT_DEFAULTS, ...o } } as never)));
  e.setLive(true);
  return e;
}
function run(symbol: string, v: readonly Candle[], o: Partial<SbtSettings> = {}): Event[] {
  const e = engineOf(symbol, o);
  return v.flatMap((c) => e.close(c).map((x) => ({ ...x, setup: { ...x.setup } })));
}
const day = (h: number, m: number) => Date.UTC(2026, 11, 31, h, m);
const armed = (events: Event[], model: number, two: number): Setup | undefined =>
  events.find((e) => e.kind === "armed" && e.setup.model === model && e.setup.level2.time === two)?.setup;
const box = (s: Setup | undefined) => s && [s.zoneBottom, s.zoneTop, new Date(s.zoneTime).toISOString().slice(11, 16)];
const GOLD = "fixtures/xauusd-5m-2026-12-31.csv", YEAR = "../parity/data/paxg-1h.csv";

describe("the order block of Models 4 and 5 at the extreme candle", () => {
  it("is on in the website's settings, also for an account saved before it, and off in the engine alone", () => {
    expect(SBT_DEFAULTS.ob_extreme).toBe(true);
    expect(sbtRules(normalize({})).blockExtreme).toBe(true);
    expect(sbtRules(normalize({ sbt: { ...SBT_DEFAULTS, ob_extreme: false } })).blockExtreme).toBe(false);
    const { ob_extreme: _dropped, ...before } = SBT_DEFAULTS;
    expect(normalize({ sbt: before as SbtSettings }).sbt.ob_extreme).toBe(true);
    expect((all() as { blockExtreme?: boolean }).blockExtreme).toBeUndefined();
  });

  it("gold 5m of 31 December 2026: a sell's MCOB is the highest green candle (09:25), not the tiny one before the break (09:55)", () => {
    const v = read(GOLD), was = armed(run("XAUUSD", v, { ob_extreme: false }), 4, day(9, 25)), now = armed(run("XAUUSD", v), 4, day(9, 25));
    const tiny = v.find((c) => c.openTime === day(9, 55))!, real = v.find((c) => c.openTime === day(9, 25))!;
    expect(box(was)).toEqual([tiny.low, tiny.high, "09:55"]);
    expect(box(now)).toEqual([real.low, real.high, "09:25"]);
    expect(now!.zoneBottom).toBeGreaterThan(was!.zoneTop);
    expect([now!.gapBottom, now!.gapTop, now!.bos.time]).toEqual([was!.gapBottom, was!.gapTop, was!.bos.time]); // the same gap and break
  });

  it("does the mirror for a buy: the lowest red candle", () => {
    const v = flip(read(GOLD), 3500), s = armed(run("XAUUSD", v), 4, day(9, 25))!, real = v.find((c) => c.openTime === day(9, 25))!;
    expect(s.direction).toBe("bullish");
    expect(box(s)).toEqual([real.low, real.high, "09:25"]);
  });

  it("says which candle it is", () => {
    for (const [on, words] of [[true, "the highest bullish candle before the BOS (the MCOB)"], [false, "the last bullish candle before the BOS (the MCOB)"]] as const) {
      const e = engineOf("XAUUSD", { ob_extreme: on });
      let text = "";
      for (const c of read(GOLD)) for (const x of e.close(c)) if (x.kind === "armed" && x.setup.model === 4 && x.setup.level2.time === day(9, 25)) text = signalFor(e, x.setup).reasoning;
      expect(text).toContain(words);
    }
  });

  it("on a year of real gold candles: no higher green (a buy: lower red) candle stands in the move, for the MCOB and the SCOB", () => {
    const v = read(YEAR), at = new Map(v.map((c, i) => [c.openTime, i]));
    const seen = { 4: 0, 5: 0 }, moved = { 4: 0, 5: 0 };
    for (const f of [v, flip(v, 3000)]) {
      const old = new Map(run("XAUUSD", f, { ob_extreme: false }).filter((e) => e.setup.model === 4 || e.setup.model === 5).map((e) => [e.setup.id, e.setup]));
      const done = new Set<string>();
      for (const { setup: s } of run("XAUUSD", f)) {
        if ((s.model !== 4 && s.model !== 5) || done.has(s.id)) continue;
        done.add(s.id);
        const bull = s.direction === "bullish", from = at.get(s.model === 4 ? s.level1.time : s.level2.time)!, to = at.get(s.bos.time)!, b = f[at.get(s.demand.time)!];
        const one = f[at.get(s.level1.time)!];
        expect([s.zoneBottom, s.zoneTop]).toEqual([b.low, b.high]);
        for (let i = from + 1; i < to; ++i) {
          const c = f[i];
          if (bull ? c.close >= c.open : c.close <= c.open) continue;
          // The SCOB is looked for on the area of 1, which reaches at least from Level 1 to that candle's body.
          if (s.model === 5 && !(bull ? c.high >= Math.max(one.open, one.close) && c.low <= one.high : c.low <= Math.min(one.open, one.close) && c.high >= one.low)) continue;
          if (bull) expect(c.low).toBeGreaterThanOrEqual(b.low); else expect(c.high).toBeLessThanOrEqual(b.high);
        }
        seen[s.model]++;
        if (old.has(s.id) && old.get(s.id)!.demand.time !== s.demand.time) moved[s.model]++;
      }
    }
    expect(seen[4]).toBeGreaterThan(50);
    expect(moved[4]).toBeGreaterThan(20);
    expect(seen[5]).toBeGreaterThan(5);
  });

  it("leaves the marking of every other model alone", () => {
    const files: [string, string][] = [["XAUUSD", YEAR], ["XAUUSD", GOLD], ["EURUSD", "fixtures/eurusd-3m-2026-12-31.csv"], ["GBPUSD", "fixtures/gbpusd-15m-2026-12-31.csv"], ["EURUSD", "fixtures/eurusd-30m-2026-12-31.csv"]];
    let same = 0;
    for (const [symbol, file] of files) for (const o of [{}, { validation: true, strict_impulse: false }]) {
      const v = read(file), marks = (on: boolean) => {
        const first = new Map<string, unknown[]>();
        for (const { setup: x } of run(symbol, v, { ...o, ob_extreme: on }))
          if (x.model && x.model !== 4 && x.model !== 5 && !first.has(x.id)) first.set(x.id, [x.zoneBottom, x.zoneTop, x.zoneTime, x.level1.time, x.level2.time, x.bos.time]);
        return first;
      };
      const off = marks(false), on = marks(true);
      for (const [id, m] of on) if (off.has(id)) { expect(m).toEqual(off.get(id)); same++; }
    }
    expect(same).toBeGreaterThan(300);
  });
});
