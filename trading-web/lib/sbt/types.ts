// SPDX-License-Identifier: GPL-3.0-or-later
//
// The SBT engine's data types: a line-for-line TypeScript port of the C++
// declarations in applications/trading/core/sbt.h (and the Candle of
// applications/trading/skills/candle.h). Field names, order and defaults are
// the C++ ones; enums are string unions whose values are the C++ names
// (directionName, statusName), so JSON output compares directly.
//
// See engine.ts for the rules (the C++ header's long comment is kept there).

// One candle of a price series, oldest first. Times are epoch milliseconds.
export interface Candle {
  openTime: number; // ms since the epoch, start of the candle (C++ long long)
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
  // false for the candle that is still forming. As in C++ the default is
  // true: a candle given without it counts as closed.
  closed?: boolean;
}

export const Direction = { Bullish: "bullish", Bearish: "bearish" } as const;
export type Direction = (typeof Direction)[keyof typeof Direction];

export const Status = {
  Armed: "armed", // structure and BOS confirmed; waiting for the retest
  Triggered: "triggered", // retest confirmed at a candle close; entry at the next open
  Entered: "entered", // the signal: entry at that open
  Target: "target", // after entry, Level 3 was reached
  Stopped: "stopped", // after entry, the stop was reached
  Invalidated: "invalidated", // a structural condition failed (closed through the zone, …)
  Skipped: "skipped", // the rules were met but no trade is possible
  Expired: "expired", // no retest within the allowed number of candles
} as const;
export type Status = (typeof Status)[keyof typeof Status];

// The C++ PdKind: FairValueGap, OrderBlock, Zone. pdName() gives the
// trader's name ("fvg" | "order_block" | "demand" | "supply").
export const PdKind = { FairValueGap: "fvg", OrderBlock: "order_block", Zone: "zone" } as const;
export type PdKind = (typeof PdKind)[keyof typeof PdKind];

// "armed" | "triggered" | "entered" | "target" | "stopped" | "invalidated" |
// "skipped" | "expired", and "wait" (the shared validation failed).
export type EventKind = Status | "wait";

export interface PdArray {
  kind: PdKind;
  bullish: boolean;
  top: number;
  bottom: number;
  time: number; // the candle it belongs to
  index: number; // position in the engine's candle count (not the window)
  formed: number; // the candle that completed it (its pattern is known from then on)
  broken: boolean; // a candle closed beyond its far edge
  filled: boolean; // a gap price traded fully through
  touched: boolean; // price came back into it after it formed
}

export interface Point {
  time: number;
  price: number;
  index: number; // -1: none
}

export interface Setup {
  id: string; // "<prefix>bullish:<time of Level 1>" (Model 2: "<prefix>m2:bullish:…"): one per structure and model
  model: number; // 1, 2, 3, 4, 5, 71 (7A), 72 (7B), 81 (8A), 82 (8B), 9 or 10 (0: a WAIT)
  // Models 7A, 8A, 8B and 9: what the pullback is watched for (engine indexes).
  pullbackIndex: number; // the pullback's lowest candle so far (bearish: highest), above the zone
  obCandidate: number; // the last opposite candle above the zone, not yet an order block
  induced: boolean; // Models 7 and 8: the inducement formed (Model 9: it ends the setup)
  inducedByOb: boolean; // it is an order block (7B, 8B), not a support (7A, 8A)
  inducement: Point; // its candle: the support's low (bearish: the resistance's high), or the IDM OB's
  inducementTop: number;
  inducementBottom: number;
  pdTouched: boolean; // Model 9: the previous PD array (gapTop..gapBottom) was reached
  closedOutside: boolean; // Model 9: a candle closed below the area of 1 (bearish: above)
  testedOnce: boolean; // Models 1 to 5: the zone was reached once without a retest (condition 3)
  pdMitigated: boolean; // Models 9 and 10: the previous PD array was reached by a candle that still made a new extreme (Settings.pdFirstTest)
  waves: boolean; // its break of structure is the fifth wave's: Level 1 is wave 3's extreme, Level 2 wave 4's (Settings.fiveWaves)
  gapTop: number; // Model 3: the fair value gap that overlaps the area of 1
  gapBottom: number;
  gapTime: number; // its middle candle
  // The previous PD array, where the stop sits (just below its top; bearish:
  // just above its bottom): Models 9 and 10 the one they wait for; every
  // other model the nearest unbroken one of its side beyond its zone
  // (bullish: below it). previousTop <= previousBottom: none (the stop then
  // stays beyond the zone).
  previousTop: number;
  previousBottom: number;
  previousTime: number;
  previousKind: string; // Settings.stopNearest only: "fvg", "order_block", "demand" ("supply") or "low" ("high", a swing point); "" otherwise
  demand: Point; // Model 2: the demand (supply) candle; Model 4: the MCOB; Model 5: the SCOB
  demandLow: number; // Model 2: that candle's range
  demandHigh: number;
  direction: Direction;
  level1: Point;
  level2: Point;
  bos: Point; // the candle that closed beyond Level 1 (its close)
  level3: Point;
  // The body of the candle that made Level 3: its top (bearish: its bottom),
  // the higher (lower) of its open and close. The target: Level 3's body, not
  // its wick.
  level3Body: number;
  level3Confirmed: boolean;
  zoneTop: number;
  zoneBottom: number;
  zoneTime: number; // the candle that marks the zone
  status: Status;
  note: string; // why it was invalidated, skipped or expired
  retest: Point; // the candle that retested the zone (its close)
  intrabar: boolean; // the forming candle is in the zone now (not confirmed)
  entry: number; // the open of the entry candle
  entryTime: number;
  stop: number;
  target: number;
  rewardRisk: number; // at the entry (before it: estimated from the retest close)
  historical: boolean; // entered while the history was replayed: never traded
  confirmations: PdArray[]; // the PD arrays that confirmed it
  updated: number; // time of the candle that last changed it
  outcomeTime: number;
  // The hand-over. When a setup of Models 2 to 5 is invalidated, its
  // structure carries on as Model 1 (the Level 2 zone) if Model 1's own rules
  // still allow it; otherwise the structure is closed. With the order of the
  // models, one held back behind the models ahead of it in line (or behind a
  // trade on the structure) carries on when they are invalidated or the
  // trade is stopped out.
  standby: boolean; // held back (invalidated): Model 1 while Model 4 has its structure, or one
                    // while a model before it in line has it or another model trades it; it
                    // follows the market and is armed again when they end (invalidated, stopped)
  leftFor: number; // held back or closed by the order of the models: the model that has (is
                   // trading, or traded) its structure; 0 otherwise
  shiftedFrom: number; // armed again after a hand-over: the model whose invalidation (or stop) left
                       // the structure to it
  shiftedOnStop: boolean; // that model's trade was stopped out (not invalidated)
  handedTo: number; // invalidated (or, with the order of the models, stopped out): the model the
                    // structure carries on as (Models 2 to 5 invalidated: 1)
  // Model 10's mitigation: the test of the area of 2 before the BOS. When the
  // price sweeps beyond it after Level 3 and a candle closes in the area of 2,
  // Model 10 trades too, without waiting for the previous PD array.
  mitigation: number; // its lowest low (bearish: highest high); 0: none
  swept: boolean; // the price went beyond it after Level 3
  sweepExtreme: number; // the sweep's lowest low (bearish: highest high) so far
}

export interface Settings {
  swingStrength: number; // candles on each side of a recorded (internal) swing point: context only (int, clamped 1..10)
  zoneBody: boolean; // zone = low..open of the bearish candle instead of its whole range
  stopBufferAtr: number; // the stop beyond the zone, in ATRs
  // The website's option (not in the C++, which keeps the stop just inside the
  // previous PD array's near edge): the stop beyond the far edge of the
  // previous PD array and of the zone. Unset or false: the C++ rule.
  stopFarEdge?: boolean;
  // The website's option, with stopFarEdge (the C++ takes only a PD array that
  // lies wholly beyond the zone): the previous PD array is the nearest
  // structure that reaches beyond the zone: an order block, demand (supply) or
  // fair value gap, also one that overlaps the zone, or a swing low (bearish:
  // high), Level 2 included. Unset or false: the C++ rule.
  stopNearest?: boolean;
  // The website's option (the C++ takes the lowest bearish candle between Level
  // 1 and the BOS, bearish: the highest bullish one, wherever it stands, and
  // ends the zone at that candle's own wick): the Level 2 zone is marked at
  // Level 2: the last opposite candle at or before it, and out to Level 2's
  // own wick. Unset or false: the C++ rule.
  zoneAtTwo?: boolean;
  // The website's option (the C++ takes the last opposite candle before the
  // BOS): the order block of Models 4 (MCOB) and 5 (SCOB) is the lowest bearish
  // candle, for a sell the highest bullish one, of the same candles: between
  // Level 1 and the BOS, for the SCOB those on the area of 1 after Level 2.
  // Unset or false: the C++ rule.
  blockExtreme?: boolean;
  // The website's option (not in the C++, whose area of 1 is the Level 1
  // candle alone, from its extreme to its body): the area of 1 reaches out
  // to the furthest wick beyond Level 1 before the BOS (a sweep beyond Level
  // 1 that did not close beyond it), the whole wick. Unset or false: the C++ rule.
  areaFullWick?: boolean;
  // The website's option (the C++ engine waits for a close inside the zone):
  // a candle that reaches the zone is its test wherever it closes, inside it
  // or back on the trade side (a buy: above it; a sell: below it). Only a
  // close through the zone (a buy: below it; a sell: above it) ends the
  // setup, as before. Models 9 and 10: after the previous PD array (or the
  // sweep), the close back may also be beyond the area on the trade side.
  wickTest?: boolean;
  // The website's option (the C++ counts every touch made with a new
  // extreme): condition 3's first test is a touch after the price has left
  // the zone. The candles of the breaking move, still in the zone after the
  // BOS before any candle closed fully away from it, are not that test.
  testAfterLeave?: boolean;
  // The website's option (the C++ hands a structure on only after a stop):
  // with the order of the models, when the trade on a structure closes, the
  // next model in line whose setup is still valid carries on at once: at
  // the trade's target too (the C++ closes the others there), and when the
  // account closed it early (its trailing stop, by hand: Engine.release()).
  nextAfterClose?: boolean;
  // The website's option (the C++ hands a structure on after a stop, with the
  // order of the models): a trade on a structure that hits its stop (the
  // engine's own, or the account's: its stop or trailing stop given to
  // Engine.release() as 'stopped') broke the higher low the zone held (a
  // sell: the lower high), a market structure shift. The structure ends
  // there: no model held back behind the trade carries it on, and the models
  // wait for the market to make a new one. A trade at its target, and a model
  // invalidated before any trade (Models 2 to 5 to Model 1), hand it on as before.
  stopEndsStructure?: boolean;
  // The website's option (not in the C++): two candles in a row of the other
  // side, both closing beyond a structure's Level 2 (a buy: two bearish
  // candles closing below its higher low; a sell: two bullish candles
  // closing above its lower high), end every setup still pending on that
  // structure: armed, triggered (no trade yet) or held back, every model. A
  // trade already open keeps its stop and target. The other side trades from
  // its next break of structure (the momentum shift is still not traded).
  twoCandleShift?: boolean;
  // The website's option (not in the C++, which does not look at the previous
  // PD array while the leg after the BOS is still running): only the first
  // test of the previous PD array counts for Models 9 and 10. A candle that
  // reaches it and still makes a new extreme of the leg (a buy: a new high; a
  // sell: a new low) was that test, with no entry: the PD array is mitigated,
  // and the price coming back to it later is not the model's test. Model 9
  // ends there; Model 10 too, unless it can still wait for a sweep of the
  // mitigation (then only its previous PD array is gone). Unset or false: the
  // C++ rule (that touch is not counted, a later one is the test).
  pdFirstTest?: boolean;
  // The website's option (not in the C++, where a confirmed Level 3 stays):
  // while a setup waits for its test, a new extreme of the leg after the BOS
  // (a buy: a new high; a sell: a new low) made after the pullback that
  // confirmed Level 3 is Level 3 from then on. The target is the furthest body
  // of the leg (a buy: the highest open or close since the BOS candle), also
  // when the furthest wick is another candle's. Unset or false: Level 3 stays
  // at the first one and the target is its candle's body.
  level3Follows?: boolean;
  // The website's option (not in the C++, which changes the trend only at a
  // break of the external structure): five waves against the trend, inside
  // its own range, end it. In a bullish structure, from its top: wave 1 down,
  // wave 2 up (not above the top), wave 3 down (a close below wave 1's low),
  // wave 4 up (not above wave 2's high), and the fifth: a candle that closes
  // below wave 3's low. That close is a break of structure: Level 1 is wave
  // 3's low and Level 2 wave 4's high, the structure is bearish from it, and
  // the models trade it (it is not a momentum shift waited past). A bearish
  // structure the other way up. Unset or false: the C++ rule.
  fiveWaves?: boolean;
  model1: boolean; // SBT Model 1: the Level 2 zone
  model2: boolean; // SBT Model 2: the area of 1 with a demand (supply) candle
  model3: boolean; // SBT Model 3: the area of 1 with a fair value gap
  model4: boolean; // SBT Model 4: the MCOB with a fair value gap after it
  model5: boolean; // SBT Model 5: the SCOB (on the area of 1) with a fair value gap after it
  model7a: boolean; // SBT Model 7A: the area of 2 after a support that induces buyers
  model7b: boolean; // SBT Model 7B: the area of 2 after an IDM order block
  model8a: boolean; // SBT Model 8A: the area of 1 (no PD array) after a support
  model8b: boolean; // SBT Model 8B: the area of 1 (no PD array) after an IDM order block
  model9: boolean; // SBT Model 9: the area of 1, no PD array, no inducement, the previous PD array
  model10: boolean; // SBT Model 10: the area of 2, its PD array tested, no inducement, the previous PD array
  conditions: boolean; // the trader's conditions when Models 1 to 5 do not apply
  modelOrder: boolean; // the order of the models: in line, 1 to 10; a stop hands the structure on
  validation: boolean; // the shared structure and impulse-correction validation before every model
  minCorrectionAtr: number; // a pullback must reach this many ATR from the leg's extreme to make it a Level 1 (0 = any pullback)
  strictImpulse: boolean; // the impulse-correction: 1 + 1 and 2 + 2 candles; false: the impulse may take more candles (until the BOS)
  requirePdArray: boolean; // an extra filter; the original 7 rules have no PD arrays
  touchEntry: boolean; // the entry (Models 1-5, 7A, 7B, 8A, 8B): the first touch of the zone's near edge
                       // (bullish: its top), at that price; false: a candle that closes inside the zone,
                       // entry at the next candle's open. Models 9 and 10 keep their own close rule.
  pdDistanceAtr: number; // how far beyond the zone a PD array may lie, in ATRs
  displacementAtr: number; // a candle body this large is a displacement
  minGapAtr: number; // smaller gaps are ignored
  maxArmedCandles: number; // a setup waits this long for its retest (int)
  // Optional fixed exits, as price distances from the entry (the app sets
  // them from pips, off by default). > 0: every model's stop (target) is
  // this far from its entry; 0: the model's own, the stop beyond its demand
  // (supply) zone and the target Level 3's body.
  fixedStop: number;
  fixedTarget: number;
  keepFinished: number; // finished setups kept (the history view keeps many) (int)
}

// The C++ Settings defaults.
export function defaultSettings(): Settings {
  return {
    swingStrength: 2,
    zoneBody: false,
    stopBufferAtr: 0.25,
    model1: true,
    model2: true,
    model3: true,
    model4: true,
    model5: true,
    model7a: true,
    model7b: true,
    model8a: true,
    model8b: true,
    model9: true,
    model10: true,
    conditions: true,
    modelOrder: true,
    validation: true,
    minCorrectionAtr: 1.0,
    strictImpulse: true,
    requirePdArray: false,
    touchEntry: true,
    pdDistanceAtr: 1.5,
    displacementAtr: 1.2,
    minGapAtr: 0.05,
    maxArmedCandles: 200,
    fixedStop: 0,
    fixedTarget: 0,
    keepFinished: 12,
  };
}

export interface Event {
  kind: EventKind;
  setup: Setup; // as it is after the event (a copy)
  live: boolean; // false while the history is replayed
}

export interface Swing {
  point: Point;
  high: boolean;
}

// The website's option (Settings.fiveWaves): the count of the waves against
// the trend, as it stands.
export interface Waves {
  trend: number; // the trend the count runs against: 1 bullish (the waves run down from its top), -1 bearish, 0 none yet
  stage: number; // 0: wave 1 runs; 1: wave 2 runs (wave 1 is a turn); 3: wave 3 runs (it broke wave 1); 4: wave 4 runs
  origin: Point; // the trend's extreme the count starts from
  wave1: Point; // index -1: not there yet
  wave2: Point;
  wave3: Point;
  running: Point; // the extreme of the wave that runs now
}

// The newest five-wave break: the fifth wave closed beyond wave 3's extreme.
export interface WaveShift {
  direction: Direction; // the new structure's
  origin: Point; // the old trend's extreme
  wave1: Point;
  wave2: Point;
  wave3: Point; // Level 1 of the break
  wave4: Point; // Level 2
  bos: Point; // the fifth wave's candle (its close)
}

// The shared validation of one structure, as every model received it.
export interface Validation {
  direction: Direction;
  time: number; // the BOS candle
  level1Time: number;
  passed: boolean; // the models may apply their rules
  pattern: number; // the impulse-correction pattern that held (1, 2, 3), 0 when none
  trend: boolean; // HH and HL (bearish: LL and LH)
  previousLevel2: number; // the previous structure's Level 2 on this side (0: none)
  momentumShift: boolean; // this break was the momentum shift (the first against the old trend): not traded
  msHigh: number; // the momentum shift of the trend in force: the broken lower high (bearish: higher low)
  msLow: number; // and the bottom of the old trend (bearish: its top)
  reason: string; // why it is WAIT
}

// ---- constructors with the C++ default member values ----

export function makePoint(time = 0, price = 0, index = -1): Point {
  return { time, price, index };
}

export const NO_POINT: Readonly<Point> = Object.freeze(makePoint());

export function makeSetup(): Setup {
  return {
    id: "",
    model: 1,
    pullbackIndex: -1,
    obCandidate: -1,
    induced: false,
    inducedByOb: false,
    inducement: makePoint(),
    inducementTop: 0,
    inducementBottom: 0,
    pdTouched: false,
    closedOutside: false,
    testedOnce: false,
    pdMitigated: false,
    waves: false,
    gapTop: 0,
    gapBottom: 0,
    gapTime: 0,
    previousTop: 0,
    previousBottom: 0,
    previousTime: 0,
    previousKind: "",
    demand: makePoint(),
    demandLow: 0,
    demandHigh: 0,
    direction: Direction.Bullish,
    level1: makePoint(),
    level2: makePoint(),
    bos: makePoint(),
    level3: makePoint(),
    level3Body: 0,
    level3Confirmed: false,
    zoneTop: 0,
    zoneBottom: 0,
    zoneTime: 0,
    status: Status.Armed,
    note: "",
    retest: makePoint(),
    intrabar: false,
    entry: 0,
    entryTime: 0,
    stop: 0,
    target: 0,
    rewardRisk: 0,
    historical: false,
    confirmations: [],
    updated: 0,
    outcomeTime: 0,
    standby: false,
    leftFor: 0,
    shiftedFrom: 0,
    shiftedOnStop: false,
    handedTo: 0,
    mitigation: 0,
    swept: false,
    sweepExtreme: 0,
  };
}

export function makeValidation(): Validation {
  return {
    direction: Direction.Bullish,
    time: 0,
    level1Time: 0,
    passed: false,
    pattern: 0,
    trend: false,
    previousLevel2: 0,
    momentumShift: false,
    msHigh: 0,
    msLow: 0,
    reason: "",
  };
}

// C++ value semantics: copies, as std::vector / struct assignment makes them.
export function copyPoint(p: Point): Point {
  return { time: p.time, price: p.price, index: p.index };
}

export function copyPdArray(a: PdArray): PdArray {
  return { ...a };
}

export function copySetup(s: Setup): Setup {
  return {
    ...s,
    inducement: copyPoint(s.inducement),
    demand: copyPoint(s.demand),
    level1: copyPoint(s.level1),
    level2: copyPoint(s.level2),
    bos: copyPoint(s.bos),
    level3: copyPoint(s.level3),
    retest: copyPoint(s.retest),
    confirmations: s.confirmations.map(copyPdArray),
  };
}

export function copyValidation(v: Validation): Validation {
  return { ...v };
}
