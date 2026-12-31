// SPDX-License-Identifier: GPL-3.0-or-later
// The Level 2 zone goes from the marked candle's low to the top of its body, its
// upper wick left out (bearish: from its high to the bottom of its body).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Engine, type Candle, type Setup } from "@/lib/sbt";
import type { MarketSource } from "@/lib/market/types";
import { bullish } from "./fixtures/sbt-charts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-zone-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
delete process.env.OANDA_TOKEN;
delete process.env.MARKET_SOURCE;
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const source: MarketSource = {
  name: "oanda", label: "Scripted", markets: () => ["XAUUSD", "EURUSD"], candles: async () => [],
  ticker: async (symbol) => ({ symbol, price: 0, high: 0, low: 0, changePct: 0 }),
};
let bot: typeof import("@/lib/bot");
let db: typeof import("@/lib/db");
let settings: typeof import("@/lib/settings");
beforeAll(async () => {
  (await import("@/lib/market")).setTestSource(source);
  [bot, db, settings] = await Promise.all([import("@/lib/bot"), import("@/lib/db"), import("@/lib/settings")]);
});

const mirrored = (v: Candle[]): Candle[] => v.map((c) => ({ ...c, open: 210 - c.open, close: 210 - c.close, high: 210 - c.low, low: 210 - c.high }));
// Every setup armed on the candles, by the site's own rules, with its zone and the Level 2 candle.
function armed(candles: Candle[], change: Partial<ReturnType<typeof settings.defaults>["sbt"]> = {}) {
  const s = settings.defaults();
  Object.assign(s.sbt, change);
  const engine = new Engine({ ...bot.sbtRules(s), validation: false });
  const out: { s: Setup; two: Candle }[] = [];
  for (const c of candles) for (const e of engine.close(c)) if (e.kind === "armed") out.push({ s: { ...e.setup }, two: candles.find((x) => x.openTime === e.setup.zoneTime)! });
  return out;
}
const ofLevel2 = (l: ReturnType<typeof armed>) => l.filter(({ s }) => [1, 71, 72, 10].includes(s.model));

const model1 = { model2: false, model3: false, model4: false, model5: false, model7a: false, model7b: false, model8a: false, model8b: false, model9: false, model10: false };

describe("the Level 2 zone", () => {
  // The marked candle: open 101.2, high 101.4, low 100, close 100.3.
  it("of a buy: from the low up to the top of the body, not of the upper wick", () => {
    const [one] = ofLevel2(armed(bullish(), model1));
    expect([one.s.model, one.s.direction, one.s.zoneBottom, one.s.zoneTop]).toEqual([1, "bullish", 100, 101.2]);
    const [whole] = ofLevel2(armed(bullish(), { ...model1, zone: "wick" }));
    expect([whole.s.zoneBottom, whole.s.zoneTop]).toEqual([100, 101.4]);
  });

  it("of a sell: from the high down to the bottom of the body, not of the lower wick", () => {
    const [one] = ofLevel2(armed(mirrored(bullish()), model1));
    expect([one.s.model, one.s.direction]).toEqual([1, "bearish"]);
    expect(one.s.zoneTop).toBeCloseTo(110, 9);
    expect(one.s.zoneBottom).toBeCloseTo(108.8, 9);
  });

  it("on real gold candles: every setup of Models 1, 7A, 7B and 10; the stop's side does not change", () => {
    const gold = fs.readFileSync(path.join(__dirname, "../parity/data/paxg-1h.csv"), "utf8").split("\n").map((l) => l.trim().split(","))
      .filter((f) => f.length >= 5 && /^\d+$/.test(f[0])).map((f) => ({ openTime: +f[0], open: +f[1], high: +f[2], low: +f[3], close: +f[4], volume: 0, closed: true }));
    const list = ofLevel2(armed(gold, { zone_at_two: false })); // on, the zone also reaches Level 2 itself: tests/zone-at-two.test.ts
    expect(list.length).toBeGreaterThan(20);
    for (const { s, two } of list) {
      const bull = s.direction === "bullish";
      expect([s.id, s.zoneBottom, s.zoneTop]).toEqual([s.id, bull ? two.low : Math.min(two.open, two.close), bull ? Math.max(two.open, two.close) : two.high]);
    }
  });
});

describe("the settings of an account", () => {
  it("from before are set to it once; the whole candle chosen after that stays", async () => {
    const old = { ...settings.defaults(), sbt: { ...settings.defaults().sbt, zone: "wick" as const, touch_entry: true } } as Record<string, unknown>;
    delete old.zoneVersion;
    await db.setJson("settings", old);
    const s = await settings.loadSettings();
    expect([s.sbt.zone, s.sbt.touch_entry]).toEqual(["body", true]); // nothing else changes
    expect((await db.getJson<{ sbt: { zone: string }; zoneVersion: number }>("settings", {} as never))).toMatchObject({ sbt: { zone: "body" }, zoneVersion: 1 });
    expect(await settings.changeSetting("sbt", "zone", "wick")).toBe("");
    expect((await settings.loadSettings()).sbt.zone).toBe("wick");
  });

  it("a new account has it from the start", () => {
    expect(settings.defaults().sbt.zone).toBe("body");
    expect(settings.normalize(null).sbt.zone).toBe("body");
  });
});
