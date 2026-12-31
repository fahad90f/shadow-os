// SPDX-License-Identifier: GPL-3.0-or-later
//
// The SBT engine: a line-for-line TypeScript port of the C++ engine in
// applications/trading/core/sbt.cpp (rules documented in core/sbt.h, kept
// below in short). Same names in camelCase, same order of work, same
// arithmetic: a differential test (parity/run-parity.ts) runs both on the
// same candles and requires identical events and state.
//
// Porting notes (what keeps it identical):
// - std::min / std::max are min()/max() below (b < a ? b : a, a < b ? b : a),
//   not Math.min/max (they differ on signed zeros).
// - C++ value semantics: a Setup passed or stored by value is copied
//   (copySetup); a Point is never changed in place, only replaced.
// - std::sort (unstable) is stdSort(), libstdc++'s algorithm.
// - std::to_string of an integer is String(n).
//
// ---- The rules (from sbt.h) ----------------------------------------------
//
// Bullish (bearish mirrors it):
//  1. A proper 1-2-3 of the EXTERNAL structure: Level 1 is the external high
//     (the top of the last leg, confirmed by a real pullback), Level 2 the
//     low of the pullback after it. Swings inside a leg (internal structure)
//     are never Level 1, 2 or 3.
//  2. A break of structure (BOS): a candle CLOSES above Level 1.
//  3. The lowest BEARISH candle between Level 1 and the BOS marks the Level 2
//     zone (its range: low to high, or low to open with zone = body).
//  4. Level 3 is the high of the leg after the BOS; it is confirmed by a
//     valid pullback (a candle closing below the low of the candle that made
//     it) without a new high first. Once confirmed it stays where it is; with
//     'level3Follows' (the website's) a new high made before the zone is
//     tested still moves it, and the target is the highest body of the leg.
//  5. Wait for a closed candle whose low reaches the zone (without making a
//     new high) AND that CLOSES INSIDE it (for Models 3 to 5 also inside its
//     fair value gap). A candle that CLOSES below the zone invalidates it.
//  6. PD arrays (fair value gaps, order blocks, demand/supply zones) at or
//     below the zone, unbroken, reached by the move into the zone, are listed
//     with it; only with 'requirePdArray' must one confirm the retest. The
//     candle that marks the zone never counts as its own confirmation.
//  7. Entry at the OPEN of the next candle; target Level 3's body; the stop below
//     the zone, Level 2 and (Model 1) the testing candle's own wick by a
//     fraction of the ATR. No reward/risk minimum.
//
// Model 2: the area of 1 (the Level 1 candle from its high down to its body)
//   overlaps a demand candle (the last bearish candle before the BOS whose
//   body touches the area); the zone is the area of 1.
// Model 3: a fair value gap of the move through Level 1 overlaps the area of
//   1 (maybe the BOS candle's own, complete one candle later); Level 3 must
//   be a new extreme made after the BOS candle.
// Model 4: the MCOB (the last bearish candle before the BOS) with a fair
//   value gap after it; Model 1 and Model 4 never share a structure.
// Model 5: the SCOB (the last bearish candle on the area of 1) with a fair
//   value gap right after it; an MCOB on the area of 1 is Model 5's.
// Models 7A / 7B: the area of 2 already tested before the BOS; 7A waits for
//   a support above it after Level 3, 7B has an IDM order block before the
//   BOS; the test before the inducement ends the setup.
// Models 8A / 8B: the area of 1 with no PD array on it; 8A a support after
//   Level 3, 8B an IDM order block in the leg to Level 3.
// Model 9: the area of 1, no PD array, no inducement: the previous PD array below
//   it is waited for (a wick into it closing within the area, or a close
//   back in the area after closing below it). Model 10: the same at the area
//   of 2 (its PD array tested or overlapping). With 'pdFirstTest' (the
//   website's), a previous PD array reached by a candle that still made a
//   new extreme of the leg is mitigated: Model 9 ends, Model 10 keeps only
//   its sweep of the mitigation.
//
// THE SHARED VALIDATION ('validation'): once per break, before any model:
//  1. the momentum shift (the first break against the trend) is not traded;
//  2. the BOS (Level 1 an external point: the pullback from it closes below
//     its candle's low AND reaches 'minCorrectionAtr' ATRs);
//  3. an impulse-correction at Level 2 (Patterns 1, 2, 3 = inside bar);
//  4. HH and HL (bearish: LL and LH).
// When it fails no model is armed (a "wait" event with the reason).
//
// The trader's conditions ('conditions') when Models 1 to 5 do not apply:
// the zone already tested before the BOS (mitigated); no PD array; a second
// test; the area of 2 overlapping the previous structure's area of 1.
//
// Only closed candles decide. The forming candle is used for the open of the
// entry candle and an "intrabar" note (shown, never acted on).

import { stdSort } from "./stdsort";
import {
  Direction,
  PdKind,
  Status,
  copyPoint,
  copySetup,
  defaultSettings,
  makePoint,
  makeSetup,
  makeValidation,
  type Candle,
  type Event,
  type EventKind,
  type PdArray,
  type Point,
  type Settings,
  type Setup,
  type Swing,
  type Validation,
  type WaveShift,
  type Waves,
} from "./types";

const kMinWindow = 400; // closed candles kept at least
const kMaxWindow = 3000; // and at most
const kMaxArrays = 80;
const kAtrPeriod = 14;

// std::min / std::max (not Math.min / Math.max: those differ on -0).
function min(a: number, b: number): number {
  return b < a ? b : a;
}
function max(a: number, b: number): number {
  return a < b ? b : a;
}
function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : hi < v ? hi : v;
}

function bullishCandle(c: Candle): boolean {
  return c.close > c.open;
}
function bearishCandle(c: Candle): boolean {
  return c.close < c.open;
}
function body(c: Candle): number {
  return Math.abs(c.close - c.open);
}

// std::to_string of an integer (long long, int).
function toString(n: number): string {
  return String(n);
}

export function directionName(d: Direction): string {
  return d === Direction.Bullish ? "bullish" : "bearish";
}

// A setup that became a trade (entered, then at its target or stop). A
// skipped setup has an entry time but was never entered.
export function wasEntered(s: Status): boolean {
  return s === Status.Entered || s === Status.Target || s === Status.Stopped;
}

export function statusName(s: Status): string {
  switch (s) {
    case Status.Armed: return "armed";
    case Status.Triggered: return "triggered";
    case Status.Entered: return "entered";
    case Status.Target: return "target";
    case Status.Stopped: return "stopped";
    case Status.Invalidated: return "invalidated";
    case Status.Skipped: return "skipped";
    case Status.Expired: return "expired";
  }
  return "armed";
}

// No further change can come.
export function finished(s: Status): boolean {
  return s === Status.Target || s === Status.Stopped || s === Status.Invalidated || s === Status.Skipped
    || s === Status.Expired;
}

// "fvg" | "order_block" | "demand" | "supply"
export function pdName(kind: PdKind, bullish: boolean): string {
  switch (kind) {
    case PdKind.FairValueGap: return "fvg";
    case PdKind.OrderBlock: return "order_block";
    case PdKind.Zone: return bullish ? "demand" : "supply";
  }
  return "fvg";
}

// The target of a setup: the body of the Level 3 candle (bullish: the higher
// of its open and close; bearish: the lower), not its wick. Level 3 itself,
// the extreme of the leg, stays the wick: the structure is read from it.
export function level3Target(s: Setup): number {
  return s.level3Body > 0 ? s.level3Body : s.level3.price;
}

// The body edge of 'c' on the side of a leg: its top for a bullish one, its
// bottom for a bearish one.
function bodyEdge(c: Candle, bull: boolean): number {
  return bull ? max(c.open, c.close) : min(c.open, c.close);
}

// The further of two body edges of a leg: the higher (bearish: the lower).
function furtherBody(a: number, b: number, bull: boolean): number {
  return bull ? max(a, b) : min(a, b);
}

// The stop of a setup before its entry: just below the top of its previous
// PD array (bearish: just above its bottom) by 'buffer'; without one, beyond
// its zone and, for Models 1, 4, 7A, 7B and 10, Level 2, for Model 2 the
// demand (supply) candle, by 'buffer'.
export function plannedStop(s: Setup, buffer: number, farEdge = false): number {
  const bull = s.direction === Direction.Bullish;
  // The website's option (Settings.stopFarEdge): beyond the whole previous PD
  // array and the zone, below both bottoms (bearish: above both tops), so the
  // price has to break through all of the PD array to stop the trade.
  if (farEdge && s.previousTop > s.previousBottom)
    return bull ? min(s.previousBottom, s.zoneBottom) - buffer : max(s.previousTop, s.zoneTop) + buffer;
  // Every model: just below the previous PD array's top (bearish: just above
  // its bottom), when there is one.
  if (s.previousTop > s.previousBottom)
    return bull ? s.previousTop - buffer : s.previousBottom + buffer;
  // None: beyond the zone.
  if (s.model === 2)
    return bull ? min(s.zoneBottom, s.demandLow) - buffer : max(s.zoneTop, s.demandHigh) + buffer;
  if (s.model === 3)
    return bull ? min(s.zoneBottom, s.gapBottom) - buffer : max(s.zoneTop, s.gapTop) + buffer;
  if (s.model === 5 || s.model === 81 || s.model === 82)
    return bull ? s.zoneBottom - buffer : s.zoneTop + buffer;
  // Models 4, 7A, 7B, 10 (and 1): beyond the zone and Level 2.
  return bull ? min(s.zoneBottom, s.level2.price) - buffer : max(s.zoneTop, s.level2.price) + buffer;
}

// "Level 2 zone", "area of 1", "area of 2", "MCOB zone" or "SCOB zone".
export function zoneName(s: Setup): string {
  switch (s.model) {
    case 1: return "Level 2 zone";
    case 4: return "MCOB zone";
    case 5: return "SCOB zone";
    case 71:
    case 72:
    case 10: return "area of 2";
    default: return "area of 1";
  }
}

// What follows an invalidated setup, for the log: Models 2 to 5 hand their
// structure to Model 1 when it can take it (Setup.handedTo), a model to the
// next one in line held back behind it; a setup held back says what it waits
// for; every other model is closed and waits for the market to make a new
// structure. Empty after a newer break of structure (its note says so already).
export function afterInvalidation(s: Setup): string {
  if (s.note.startsWith("a newer break of structure"))
    return "";
  if (s.standby && s.leftFor !== 0)
    return "Held back while SBT Model " + modelLabel(s.leftFor) + " trades the structure: if its stop is hit, "
      + "it carries on as SBT Model " + modelLabel(s.model) + "; at its target, it is closed.";
  if (s.model === 1 && s.standby)
    return "Held back: if SBT Model 4 is invalidated, the structure carries on as SBT Model 1.";
  if (s.leftFor !== 0)
    return "Closed: the bot waits for the market to make a new structure.";
  if (s.handedTo === 1)
    return "The structure carries on as SBT Model 1 (the Level 2 zone).";
  if (s.handedTo !== 0)
    return "The structure carries on as SBT Model " + modelLabel(s.handedTo) + ".";
  if (s.model >= 2 && s.model <= 5)
    return "SBT Model 1 cannot take it over (it is off, already over, or its own rules ended it): "
      + "closed, the bot waits for the market to make a new structure.";
  return "Closed: the bot waits for the market to make a new structure.";
}

function againstTrend(x: Candle, bull: boolean): boolean {
  return bull ? x.close < x.open : x.close > x.open;
}

// Patterns 1 and 2 on 'c'. The correction is the run of candles against the
// trend at the turn (the turn candle, or the one before it when the turn
// candle itself goes with the trend, and the candles of the same kind next
// to it). The impulse is what follows: it may take any number of candles,
// until one closes beyond the correction's far end (bullish: above its
// highest high), no later than 'last'. A run of 1 candle is Pattern 1, of 2
// Pattern 2; a longer run, or no close beyond it, is neither (0).
function correctionImpulse(c: readonly Candle[], turn: number, last: number, bull: boolean, strict: boolean): number {
  const size = c.length;
  if (turn < 0 || turn >= size)
    return 0;
  let s = -1;
  if (againstTrend(c[turn], bull))
    s = turn;
  else if (turn > 0 && againstTrend(c[turn - 1], bull))
    s = turn - 1;
  if (s < 0)
    return 0;
  let e = s;
  while (s > 0 && againstTrend(c[s - 1], bull))
    --s;
  while (e + 1 < size && e + 1 <= last && againstTrend(c[e + 1], bull))
    ++e;
  const run = e - s + 1;
  if (run > 2)
    return 0;
  let edge = bull ? c[s].high : c[s].low;
  for (let k = s + 1; k <= e; ++k)
    edge = bull ? max(edge, c[k].high) : min(edge, c[k].low);
  // The impulse: as many candles as the correction had (1 + 1, 2 + 2), one
  // of them closing beyond the correction, no later than 'last' (the BOS).
  for (let k = e + 1; (!strict || k <= e + run) && k <= last && k < size; ++k) {
    if (bull ? c[k].close > edge : c[k].close < edge)
      return run;
  }
  return 0;
}

// The impulse-correction at a turn (bullish: a low; bearish: a high): 'turn'
// is its index in 'c', 'last' the last candle that may complete the impulse.
// 1, 2 or 3: the first of the three patterns that holds; 0: none (WAIT).
// 'strict': the impulse has as many candles as the correction (1 + 1, 2 + 2);
// otherwise it may take more, until 'last'.
export function impulseCorrection(c: readonly Candle[], turn: number, last: number, bullish: boolean, strict = true): number {
  if (turn < 0 || turn >= c.length)
    return 0;
  last = min(last, c.length - 1);
  const p = correctionImpulse(c, turn, last, bullish, strict);
  if (p !== 0)
    return p;
  // Pattern 3, the inside bar rule: a candle within the previous candle's
  // range is merged into that mother candle; Pattern 1 or 2 is read on the
  // candles that are left.
  const merged: Candle[] = [];
  const at: number[] = new Array<number>(c.length).fill(0);
  let inside = false;
  for (let i = 0; i < c.length; ++i) {
    if (merged.length > 0 && c[i].high <= merged[merged.length - 1].high && c[i].low >= merged[merged.length - 1].low) {
      inside = true;
    } else {
      merged.push(c[i]);
    }
    at[i] = merged.length - 1;
  }
  if (!inside)
    return 0;
  // (C++: at[size_t(last)] with last < 0 reads out of bounds; the engine
  // never passes one.)
  return correctionImpulse(merged, at[turn], at[last], bullish, strict) !== 0 ? 3 : 0;
}

// The model as the trader names it: "1" to "5", "7A", "7B", "8A", "8B", "9", "10".
export function modelLabel(model: number): string {
  switch (model) {
    case 71: return "7A";
    case 72: return "7B";
    case 81: return "8A";
    case 82: return "8B";
    default: return toString(model);
  }
}

// The order of the models: a model's place in line, 0 for Model 1 to 10 for
// Model 10 (1, 2, 3, 4, 5, 7A, 7B, 8A, 8B, 9, 10); 11 for any other number.
const LINE = [1, 2, 3, 4, 5, 71, 72, 81, 82, 9, 10];
export function modelPlace(model: number): number {
  for (let i = 0; i < LINE.length; ++i) {
    if (LINE[i] === model)
      return i;
  }
  return LINE.length;
}

// The model number of a label ("7A": 71); 0 when there is none.
export function modelOfLabel(label: string): number {
  for (const m of [1, 2, 3, 4, 5, 71, 72, 81, 82, 9, 10]) {
    if (modelLabel(m) === label)
      return m;
  }
  return 0;
}

// The area of 1 of the last structure on each side (condition 4).
interface Area {
  top: number;
  bottom: number;
  valid: boolean;
}

function makeArea(): Area {
  return { top: 0, bottom: 0, valid: false };
}

function makePd(kind: PdKind, bullish: boolean, top: number, bottom: number, time: number, index: number): PdArray {
  return { kind, bullish, top, bottom, time, index, formed: 0, broken: false, filled: false, touched: false };
}

export class Engine {
  private m_settings: Settings;
  private m_window: Candle[] = []; // the newest closed candles
  private m_first = 0; // engine index of m_window[0]
  // Trades the account closed early (release()): the setup, the open time of
  // the candle it closed in, and the candle it was applied on (0: not yet;
  // -1: the setup was not trading then, so nothing to release); 'stopped':
  // closed at the account's stop or trailing stop.
  private m_released: { id: string; time: number; at: number; stopped: boolean }[] = [];
  private m_count = 0; // closed candles seen
  private m_atr = 0;
  private m_atrCount = 0;
  private m_swings: Swing[] = [];
  private m_extHigh: Point = makePoint(); // external high not yet broken
  private m_extLow: Point = makePoint(); // external low not yet broken
  private m_legHigh: Point = makePoint(); // the leg up after a bullish break, until its pullback
  private m_legLow: Point = makePoint(); // the leg down after a bearish break
  private m_legHighAtr = 0; // the ATR when m_legHigh was made (the 1-ATR pullback is measured with it)
  private m_legLowAtr = 0;
  private m_trend = 0; // the trend in force: 1 bullish, -1 bearish, 0 none yet (no momentum shift)
  private m_msHigh = 0; // that trend's momentum shift (see Validation)
  private m_msLow = 0;
  private m_legHighDip = 0; // the deepest pullback from m_legHigh so far
  private m_legLowDip = 0; // the highest bounce from m_legLow so far
  private m_legHighBroke = false; // a close went below the low of m_legHigh's candle
  private m_legLowBroke = false; // a close went above the high of m_legLow's candle
  // False for the first candle's range the structure starts from: a break
  // of it starts the structure but is not a setup.
  private m_extHighReal = false;
  private m_extLowReal = false;
  private m_setups: Setup[] = [];
  // Model 3 (4, 5) structures whose gap may be the BOS candle's own: checked
  // when the next candle closes.
  private m_waitingGap: Setup[] = [];
  private m_heldTests: Setup[] = []; // this candle: Model 1 setups held back whose zone it tested (see follow())
  private m_previousOneBull: Area = makeArea();
  private m_previousOneBear: Area = makeArea();
  // The shared validation: the previous structure's Level 2 on each side
  // (for HL / LH), and the newest result.
  private m_previousTwoBull: Point = makePoint();
  private m_previousTwoBear: Point = makePoint();
  private m_validation: Validation = makeValidation();
  // The website's option (Settings.fiveWaves): the count of the waves
  // against the trend (countWaves), and the newest five-wave break.
  private m_waveSide = 0; // the trend the count runs against (m_trend when it began); 0: no count yet
  private m_waveStage = 0; // 0: wave 1 runs; 1: wave 2; 3: wave 3 (it broke wave 1); 4: wave 4
  private m_waveOrigin: Point = makePoint(); // the trend's extreme the count starts from
  private m_waveOriginEdge = 0; // the other side of its candle: a close beyond it makes the extreme a turn
  private m_waveTurned = false; // that close came
  private m_waveRun: Point = makePoint(); // the extreme of the wave that runs now
  private m_waveRunEdge = 0; // the other side of its candle: a close beyond it ends the wave there
  private m_waveBack: Point = makePoint(); // the other extreme of the candles after it: where the next wave runs from
  private m_waveBackEdge = 0; // the other side of that candle
  private m_wave1: Point = makePoint();
  private m_wave2: Point = makePoint();
  private m_wave3: Point = makePoint();
  private m_waveShift: WaveShift | null = null;
  private m_bosNow = false; // this candle broke a structure (checkBos)
  private m_arrays: PdArray[] = [];
  private m_formingTime = 0; // the forming candle last seen
  private m_live = false;
  private m_prefix = "";

  /** The C++ Settings defaults for any field not given. */
  constructor(settings: Partial<Settings> = {}) {
    const s = defaultSettings();
    for (const key of Object.keys(settings) as (keyof Settings)[]) {
      const value = settings[key];
      if (value !== undefined)
        (s as unknown as Record<string, unknown>)[key] = value;
    }
    this.m_settings = s;
    this.m_settings.swingStrength = clamp(this.m_settings.swingStrength, 1, 10);
  }

  // Back to a new engine with the same settings and live flag (as C++: the
  // id prefix is not kept).
  reset(): void {
    const keep = this.m_settings;
    const live = this.m_live;
    Object.assign(this, new Engine(keep));
    this.m_live = live;
  }

  // The website's option (Settings.nextAfterClose): the trade of setup 'id'
  // was closed on the account (its trailing stop, by hand) in the candle that
  // opened at 'time'. From that candle's close the setup no longer holds its
  // structure, and the next model in line carries on (handOver). Given once;
  // ignored without the option or for a setup not trading then. 'stopped':
  // the account closed it at its stop or trailing stop (stopEndsStructure:
  // that ends the structure).
  release(id: string, time: number, stopped = false): void {
    for (const r of this.m_released) {
      if (r.id === id)
        return;
    }
    this.m_released.push({ id, time, at: 0, stopped });
  }

  // While false, events are history: an entry made then is "historical".
  setLive(live: boolean): void {
    this.m_live = live;
  }
  // Put in front of every setup id ("BTCUSDT:15m:"), so ids are unique
  // across markets and the same setup read again has the same id.
  setIdPrefix(prefix: string): void {
    this.m_prefix = prefix;
  }
  live(): boolean {
    return this.m_live;
  }

  setups(): readonly Setup[] {
    return this.m_setups; // oldest first
  }
  pdArrays(): readonly PdArray[] {
    return this.m_arrays;
  }
  swings(): readonly Swing[] {
    return this.m_swings;
  }
  // The structure being watched for a BOS: the external high (bullish) or
  // low (bearish); index -1 while a leg is still running (no pullback yet).
  candidate(d: Direction): Point {
    return copyPoint(d === Direction.Bullish ? this.m_extHigh : this.m_extLow);
  }
  // The leg after the last break, until a valid pullback confirms its end
  // as the new external point; index -1 when there is none.
  leg(d: Direction): Point {
    return copyPoint(d === Direction.Bullish ? this.m_legHigh : this.m_legLow);
  }
  atr(): number {
    return this.m_atr;
  }
  closedCount(): number {
    return this.m_count;
  }
  // The shared validation of the newest structure (time 0 before the first).
  validation(): Readonly<Validation> {
    return this.m_validation;
  }
  // The website's option (Settings.fiveWaves): the count of the waves against
  // the trend as it stands, and the newest five-wave break (null: none yet).
  waves(): Readonly<Waves> {
    return {
      trend: this.m_waveSide, stage: this.m_waveStage, origin: this.m_waveOrigin,
      wave1: this.m_wave1, wave2: this.m_wave2, wave3: this.m_wave3, running: this.m_waveRun,
    };
  }
  waveShift(): Readonly<WaveShift> | null {
    return this.m_waveShift;
  }
  lastTime(): number {
    return this.m_window.length === 0 ? 0 : this.m_window[this.m_window.length - 1].openTime;
  }
  settings(): Readonly<Settings> {
    return this.m_settings;
  }

  private inWindow(index: number): boolean {
    return index >= this.m_first && index < this.m_first + this.m_window.length;
  }

  // By engine index; must be in the window.
  private at(index: number): Candle {
    return this.m_window[index - this.m_first];
  }

  private updateAtr(c: Candle): void {
    let tr = c.high - c.low;
    if (this.m_window.length >= 2) {
      const prev = this.m_window[this.m_window.length - 2];
      tr = max(max(tr, Math.abs(c.high - prev.close)), Math.abs(c.low - prev.close));
    }
    ++this.m_atrCount;
    if (this.m_atrCount <= kAtrPeriod)
      this.m_atr += (tr - this.m_atr) / this.m_atrCount; // the plain average while there are fewer than 14
    else
      this.m_atr = (this.m_atr * (kAtrPeriod - 1) + tr) / kAtrPeriod;
  }

  private emit(kind: EventKind, s: Setup, events: Event[]): void {
    events.push({ kind, setup: copySetup(s), live: this.m_live });
  }

  // The next closed candle, in order. A candle not newer than the last one
  // is ignored (returns nothing).
  close(input: Candle): Event[] {
    const events: Event[] = [];
    if (this.m_window.length > 0 && input.openTime <= this.m_window[this.m_window.length - 1].openTime)
      return events;
    const c: Candle = { ...input, closed: true };
    const n = this.m_count;
    this.m_window.push(c);
    ++this.m_count;
    this.updateAtr(c);

    if (this.m_settings.nextAfterClose === true)
      this.applyReleases(c);
    // With the order of the models, read in line: on one candle the first in
    // line takes the structure, and the others wait behind its trade.
    for (const i of this.inLine()) {
      const s = this.m_setups[i];
      if (s.status === Status.Triggered) {
        this.enter(s, c, events); // no forming candle was seen: this one opened the trade
      } else if (s.status === Status.Entered && c.openTime >= s.entryTime) {
        this.outcome(s, c, true, events); // never from a candle before the entry
      } else if (s.status === Status.Armed && s.bos.index < n) {
        const trade = this.m_settings.modelOrder ? this.tradeOn(s) : null;
        if (trade) {
          this.holdBack(s, trade, false, c, events);
          this.follow(s, c);
        } else {
          this.advance(s, c, events);
        }
      } else if (s.standby && s.bos.index < n) {
        this.follow(s, c);
      }
    }
    this.updateArrays(c);
    this.detectArrays();
    if (n === 0) {
      // The structure starts from the first candle's range; the first
      // break and the first valid pullbacks put the external points in place.
      this.m_extHigh = makePoint(c.openTime, c.high, 0);
      this.m_extLow = makePoint(c.openTime, c.low, 0);
      this.m_extHighReal = this.m_extLowReal = false;
    }
    this.updateLegs(c);
    // Model 3 structures waiting for the BOS candle's own gap: this candle completes it.
    if (this.m_waitingGap.length > 0) {
      const waiting = this.m_waitingGap;
      this.m_waitingGap = [];
      for (const m of waiting) {
        // This candle completes the gap: it is part of the move away from
        // the area (its wick into the area of 1 is the gap's own edge),
        // not a return to it, so it only extends Level 3.
        const bull = m.direction === Direction.Bullish;
        const body = m.level3Body;
        if (c.high > m.level3.price && bull) {
          m.level3 = makePoint(c.openTime, c.high, n);
          m.level3Body = bodyEdge(c, true);
        } else if (!bull && c.low < m.level3.price) {
          m.level3 = makePoint(c.openTime, c.low, n);
          m.level3Body = bodyEdge(c, false);
        }
        if (this.m_settings.level3Follows === true)
          m.level3Body = furtherBody(body, bodyEdge(c, bull), bull);
        if (m.model === 4) {
          // Model 1 and Model 4 never share a structure: one that Model 1
          // already traded (or is trading) is not Model 4's; once Model 4
          // is made, Model 1's setup on it is left.
          let one: Setup | null = null;
          const oneId = this.m_prefix + directionName(m.direction) + ":" + toString(m.level1.time);
          for (const s of this.m_setups) {
            if (s.id === oneId)
              one = s;
          }
          if (one && (one.status === Status.Triggered || one.status === Status.Entered
                      || one.status === Status.Target || one.status === Status.Stopped))
            continue;
          if (this.armModel4(m, n, n, events) && this.m_setups[this.m_setups.length - 1].status === Status.Armed) {
            for (const s of this.m_setups) {
              if (s.id === oneId && s.status === Status.Armed) {
                s.status = Status.Invalidated;
                s.note = "Model 4's structure: a fair value gap followed the MCOB";
                s.outcomeTime = c.openTime;
                s.standby = true; // armed again if Model 4 is invalidated
                this.emit("invalidated", s, events);
              }
            }
          }
        } else {
          // The order of the models: a model completed a candle after
          // the BOS is not armed when another model already traded its
          // structure to the target (or skipped it); behind a trade
          // still open it is held back (order()), and after a stop it is
          // armed.
          let taken = false;
          const next = this.m_settings.nextAfterClose === true; // a target leaves the structure to the next model
          for (const s of this.m_setups) {
            taken = taken
              || (this.m_settings.modelOrder && s.direction === m.direction && s.level1.time === m.level1.time
                  && ((s.status === Status.Target && !next) || s.status === Status.Skipped));
          }
          if (taken)
            continue;
          if (m.model === 5)
            this.armModel4(m, n, n, events);
          else
            this.armModel3(m, n, n, events);
        }
      }
    }
    if (this.m_settings.twoCandleShift === true)
      this.twoCandleShift(c, n, events);
    this.checkBos(c, events);
    if (this.m_settings.fiveWaves === true)
      this.countWaves(c);
    this.confirmSwing();
    this.order(c, events);
    this.handOver(c, events);
    for (const s of this.m_setups) {
      if (s.status === Status.Armed)
        s.intrabar = false;
    }
    this.trim();
    return events;
  }

  // The website's option (Settings.twoCandleShift): this candle and the one
  // before it both of the other side, both closing beyond a structure's
  // Level 2 (a buy: bearish candles closing below its higher low; a sell:
  // bullish candles closing above its lower high). Every setup still pending
  // on that structure ends: armed or triggered (invalidated), or held back
  // (its claim ends). A trade already open is left to its stop and target.
  private twoCandleShift(c: Candle, n: number, events: Event[]): void {
    if (n < 1 || !this.inWindow(n - 1))
      return;
    const p = this.at(n - 1);
    for (const s of this.m_setups) {
      const pending = s.status === Status.Armed || s.status === Status.Triggered || s.standby;
      if (!pending || s.model === 0 || s.level2.index < 0 || s.bos.index >= n - 1)
        continue;
      const bull = s.direction === Direction.Bullish;
      const two = s.level2.price;
      const against = (x: Candle) => (bull ? x.close < x.open && x.close < two : x.close > x.open && x.close > two);
      if (!against(p) || !against(c))
        continue;
      const note = bull
        ? "two bearish candles in a row closed below Level 2 (the higher low): the bullish structure is over, and bearish setups come from the next bearish break of structure"
        : "two bullish candles in a row closed above Level 2 (the lower high): the bearish structure is over, and bullish setups come from the next bullish break of structure";
      const armed = s.status === Status.Armed || s.status === Status.Triggered;
      s.standby = false;
      if (!armed) { // held back, recorded as invalidated already: its card says why its claim ended
        s.note = note;
        s.updated = c.openTime;
        continue;
      }
      s.status = Status.Invalidated;
      s.note = note;
      s.outcomeTime = c.openTime;
      s.updated = c.openTime;
      this.emit("invalidated", s, events);
    }
  }

  // A setup held back (Model 1 while Model 4 has its structure; with the order
  // of the models, one while a model before it in line has the structure or
  // another model trades it) follows the market as if it were armed, without
  // trading: a close through its zone or the time limit ends its claim on the
  // structure. A test of its zone is kept for the hand-over: on the candle that
  // invalidates the model ahead of it (or stops its trade out), it is the held
  // setup's retest; while that model still has the structure, the first test is
  // gone with it.
  private follow(s: Setup, c: Candle): void {
    const next = copySetup(s);
    next.status = Status.Armed;
    const none: Event[] = [];
    this.advance(next, c, none);
    if ((next.status as Status) === Status.Triggered || wasEntered(next.status)) { // tested (touchEntry: entered, maybe ended)
      this.m_heldTests.push(next);
      return;
    }
    if (next.status !== Status.Armed) {
      s.standby = false;
      if (s.leftFor !== 0 && next.note !== "") { // held back by the order of the models: its own rules ended it
        s.note = next.note;
        s.updated = c.openTime;
      }
      return;
    }
    next.status = s.status;
    next.note = s.note;
    next.outcomeTime = s.outcomeTime;
    next.updated = s.updated;
    Object.assign(s, next);
  }

  // The order of the models (see the header), once every rule of this candle
  // has run and before the hand-over: an armed setup is held back while another
  // model trades its structure (triggered or entered), and closed when another
  // model traded it to its target (or skipped it). A trade stopped out holds
  // nothing: the ones held back carry on (handOver). Model 1 held back behind
  // Model 4 (its structure) waits for a trade on it too.
  private order(c: Candle, events: Event[]): void {
    if (!this.m_settings.modelOrder)
      return;
    const next = this.m_settings.nextAfterClose === true;
    for (const s of this.m_setups) {
      if (s.status !== Status.Armed && !(s.standby && s.leftFor === 0))
        continue;
      let by: Setup | null = null;
      let closed = false;
      for (const f of this.m_setups) {
        if (f === s || f.direction !== s.direction || f.level1.time !== s.level1.time)
          continue;
        if ((f.status === Status.Target && !next) || f.status === Status.Skipped) {
          by = f;
          closed = true;
          break;
        }
        if ((f.status === Status.Triggered || f.status === Status.Entered) && !by && !this.released(f))
          by = f;
      }
      if (by)
        this.holdBack(s, by, closed, c, events);
    }
  }

  // The order of the models: the setups' indices in line (1 to 10), or as
  // they are without the order.
  private inLine(): number[] {
    const line = this.m_setups.map((_, i) => i);
    if (this.m_settings.modelOrder)
      line.sort((a, b) => modelPlace(this.m_setups[a].model) - modelPlace(this.m_setups[b].model)); // stable
    return line;
  }

  // Another model's trade on the setup's structure (triggered or entered, and
  // not closed by the account: release()); null: none.
  private tradeOn(s: Setup): Setup | null {
    for (const f of this.m_setups) {
      if (f !== s && f.direction === s.direction && f.level1.time === s.level1.time
          && (f.status === Status.Triggered || f.status === Status.Entered) && !this.released(f))
        return f;
    }
    return null;
  }

  // The releases due by candle 'c' (release()): applied to a setup trading
  // then, dropped for one that is not; the ones whose setup ended are gone.
  private applyReleases(c: Candle): void {
    const keep: { id: string; time: number; at: number; stopped: boolean }[] = [];
    for (const r of this.m_released) {
      let s: Setup | null = null;
      for (const x of this.m_setups) {
        if (x.id === r.id)
          s = x;
      }
      const trading = s !== null && (s.status === Status.Triggered || s.status === Status.Entered);
      if (r.at === 0 && r.time <= c.openTime)
        r.at = trading ? c.openTime : -1;
      if (r.at === 0 || (r.at > 0 && trading))
        keep.push(r);
    }
    this.m_released = keep;
  }

  // The candle on which the account's close of 's' was applied (release());
  // 0: none (or the option is off, or 's' is no longer trading).
  private releasedAt(s: Setup): number {
    if (this.m_settings.nextAfterClose !== true || (s.status !== Status.Triggered && s.status !== Status.Entered))
      return 0;
    for (const r of this.m_released) {
      if (r.id === s.id && r.at > 0)
        return r.at;
    }
    return 0;
  }

  private released(s: Setup): boolean {
    return this.releasedAt(s) > 0;
  }

  // The account closed the trade of 's' at its stop or trailing stop (release()).
  private releasedByStop(s: Setup): boolean {
    if (!this.released(s))
      return false;
    for (const r of this.m_released) {
      if (r.id === s.id && r.at > 0)
        return r.stopped;
    }
    return false;
  }

  // Held back while 'by' trades the structure, or closed when 'by' traded it.
  private holdBack(s: Setup, by: Setup, closed: boolean, c: Candle, events: Event[]): void {
    const wasArmed = s.status === Status.Armed;
    if (wasArmed) {
      s.status = Status.Invalidated;
      s.outcomeTime = c.openTime;
      s.updated = c.openTime;
    }
    s.leftFor = by.model;
    s.standby = !closed;
    s.note = "SBT Model " + modelLabel(by.model)
      + (closed ? " traded the structure first"
         : this.m_settings.nextAfterClose === true ? " is trading the structure (when its trade closes, this model carries on)"
         : " is trading the structure (if its stop is hit, this model carries on)");
    // Armed on this candle: it is shown as left, not as armed.
    let shown = false;
    for (const e of events) {
      if (e.setup.id === s.id && (e.kind === "armed" || e.kind === "invalidated")) {
        e.kind = "invalidated";
        e.setup = copySetup(s);
        shown = true;
      }
    }
    if (!shown && wasArmed)
      this.emit("invalidated", s, events);
  }

  // The hand-over, once every rule of this candle has run. When a setup of
  // Models 2 to 5 is invalidated, its structure carries on as SBT Model 1 (the
  // Level 2 zone): the Model 1 setup armed on it goes on, and one held back
  // while Model 4 had the structure is armed now. When Model 1 cannot take it
  // (its own rules ended it, it is off, or it already traded), the structure
  // is closed and the models wait for the market to make a new one. Models 7A
  // to 10 are never handed on: invalidated, they are closed. With the order of
  // the models, the ones held back behind a trade on the structure carry on at
  // once when it is stopped out, read in line (the first one in line tested on
  // that candle takes the structure).
  private handOver(c: Candle, events: Event[]): void {
    const modelOne = (m: Setup): Setup | null => {
      const id = this.m_prefix + directionName(m.direction) + ":" + toString(m.level1.time);
      for (const s of this.m_setups) {
        if (s.id === id)
          return s;
      }
      return null;
    };
    // A setup held back waits while a model ahead of it on its structure is
    // armed, held back itself or trading it (unless this candle tested its
    // zone: its first test is gone). Ahead of it: Model 4 for Model 1 (its
    // structure); with the order of the models, any other model trading the
    // structure. When the last of them is invalidated or stopped out on this
    // candle, it carries on, armed, or triggered when this candle was the
    // retest of its zone; anything else (one of them reached its target,
    // skipped it or ran out of time) ends its claim. Without the order, Model
    // 4 trading the structure ends Model 1's. Read in line: one carrying on
    // with a trade (its test on this candle) holds the next ones back.
    const line = this.m_settings.modelOrder;
    const next = line && this.m_settings.nextAfterClose === true;
    // stopEndsStructure: a trade on the structure that hit its stop (a market
    // structure shift) ends it for every model held back behind it.
    const stopEnds = this.m_settings.stopEndsStructure === true;
    for (const i of this.inLine()) {
      const held = this.m_setups[i];
      if (!held.standby)
        continue;
      let tested: Setup | null = null;
      for (const s of this.m_heldTests) {
        if (s.id === held.id)
          tested = s;
      }
      let pending = false, over = false;
      let from: Setup | null = null;
      // For its card: the model still ahead of it (one trading before one
      // armed, before one held back), and the one that ended its claim (one
      // that traded before one skipped as the same trade, before one that
      // ran out of time).
      let ahead: Setup | null = null, took: Setup | null = null, ended: Setup | null = null;
      const rank = (x: Setup) =>
        x.status === Status.Triggered || wasEntered(x.status) ? 3 : x.status === Status.Skipped ? 2 : 1;
      const rankAhead = (x: Setup) =>
        x.status === Status.Triggered || x.status === Status.Entered ? 3 : x.status === Status.Armed ? 2 : 1;
      for (const b of this.m_setups) {
        if (b.id === held.id || b.direction !== held.direction || b.level1.time !== held.level1.time)
          continue;
        const structure = held.model === 1 && b.model === 4;
        const trade = line && (b.status === Status.Triggered || wasEntered(b.status) || b.status === Status.Skipped);
        if (!structure && !trade)
          continue;
        // nextAfterClose: a trade the account closed (release()) or one at its
        // target leaves the structure as a stop does.
        const closedNow = next ? this.releasedAt(b) : 0;
        if (stopEnds && (b.status === Status.Stopped || (closedNow > 0 && this.releasedByStop(b)))) {
          over = true;
          if (!ended)
            ended = b;
        } else if (closedNow === 0 && (b.standby || b.status === Status.Armed
            || (line && (b.status === Status.Triggered || b.status === Status.Entered)))) {
          pending = true;
          if (!ahead || rankAhead(b) > rankAhead(ahead))
            ahead = b;
        } else if (closedNow > 0) {
          if (closedNow === c.openTime && b.leftFor === 0 && !from)
            from = b;
        } else if (b.status === Status.Invalidated || (line && b.status === Status.Stopped)
                   || (next && b.status === Status.Target)) {
          if (b.outcomeTime === c.openTime && b.leftFor === 0 && !from)
            from = b;
        } else {
          over = true;
          if (!took || rank(b) > rank(took))
            took = b;
        }
      }
      if (pending && !tested)
        continue;
      held.standby = false;
      // Held back by the order of the models and not carrying on: its card says why.
      if (held.leftFor !== 0 && (took || ahead || ended)) {
        if (ended)
          held.note = "SBT Model " + modelLabel(ended.model) + " was stopped out on the structure: a market structure shift ended it";
        else if (took && took.status === Status.Expired)
          held.note = "SBT Model " + modelLabel(took.model) + " had the structure until it ran out of time";
        else if (took)
          held.note = "SBT Model " + modelLabel(took.model) + " traded the structure first";
        else
          held.note = "its zone was tested while SBT Model " + modelLabel(ahead!.model)
            + (rankAhead(ahead!) === 3 ? " was trading the structure" : " had the structure")
            + " (only the first test counts)";
        held.updated = c.openTime;
      }
      if (pending || over || !from)
        continue;
      const final = tested ? tested.status : Status.Armed;
      if (tested)
        Object.assign(held, copySetup(tested));
      else
        held.status = Status.Armed;
      held.standby = false;
      held.leftFor = 0;
      held.note = "";
      held.updated = c.openTime;
      held.shiftedFrom = from.model;
      // Its trade closed (stopped out; nextAfterClose: also at its target or by the account), not invalidated.
      held.shiftedOnStop = from.status === Status.Stopped
        || (next && (from.status === Status.Target || this.released(from)));
      // The model it carries on from says so in its log.
      if (from.handedTo === 0) {
        from.handedTo = held.model;
        for (const e of events) {
          if ((e.kind === "invalidated" || e.kind === "stopped") && e.setup.id === from.id)
            e.setup.handedTo = held.model;
        }
      }
      if (final === Status.Armed || final === Status.Triggered) {
        held.outcomeTime = 0;
        this.emit(final === Status.Armed ? "armed" : "triggered", held, events);
        continue;
      }
      // The touch opened the trade (touchEntry), and this candle may have ended it.
      const opened = copySetup(held);
      opened.status = Status.Entered;
      opened.outcomeTime = 0;
      this.emit("entered", opened, events);
      if (final === Status.Entered)
        Object.assign(held, copySetup(opened));
      else
        this.emit(statusName(final) as EventKind, held, events);
    }
    this.m_heldTests = [];
    // Every setup of Models 2 to 5 invalidated on this candle (also one the
    // trader's conditions rule out at its BOS; not one held back or closed by
    // the order of the models): does Model 1 carry its structure on? Its
    // invalidation event says so too.
    for (const e of events) {
      if (e.kind !== "invalidated" || e.setup.model < 2 || e.setup.model > 5 || e.setup.leftFor !== 0)
        continue;
      const one = modelOne(e.setup);
      if (!one || (one.status !== Status.Armed && one.status !== Status.Triggered))
        continue;
      e.setup.handedTo = 1;
      for (const m of this.m_setups) {
        if (m.id === e.setup.id)
          m.handedTo = 1;
      }
      one.shiftedFrom = e.setup.model;
    }
  }

  // The forming candle (newer than the last closed one): the entry of a
  // triggered setup at its open, the intrabar note, targets and stops.
  forming(c: Candle): Event[] {
    const events: Event[] = [];
    if (this.m_window.length === 0 || c.openTime <= this.m_window[this.m_window.length - 1].openTime)
      return events;
    this.m_formingTime = c.openTime;
    for (const i of this.inLine()) {
      const s = this.m_setups[i];
      if (s.status === Status.Triggered) {
        this.enter(s, c, events);
      } else if (s.status === Status.Entered && c.openTime >= s.entryTime) {
        this.outcome(s, c, false, events);
      } else if (s.status === Status.Armed) {
        const bull = s.direction === Direction.Bullish;
        const inZone = bull ? c.low <= s.zoneTop : c.high >= s.zoneBottom;
        const newExtreme = bull ? c.high > s.level3.price : c.low < s.level3.price;
        // With the order of the models, another model's trade on the
        // structure holds it back: no touch, until that trade is stopped out.
        const free = !this.m_settings.modelOrder || !this.tradeOn(s);
        // The first touch of the zone opens the trade now, on live prices
        // (touchEntry); Models 9 and 10 wait for their close.
        if (this.m_settings.touchEntry && s.model !== 9 && s.model !== 10 && inZone && !newExtreme && free) {
          s.level3Confirmed = true; // reached without a new extreme: Level 3 is plain (as advance())
          if (this.touch(s, c, this.m_count, false, events))
            continue;
        }
        // Shown only: with touchEntry off, a retest counts when the candle has closed.
        s.intrabar = inZone && !newExtreme && free;
      }
    }
    return events;
  }

  // A swing point 'k' candles back, now that 'k' candles have closed after it.
  // Recorded as context only: swing points of this size are internal
  // structure and never Level 1, 2 or 3.
  private confirmSwing(): void {
    const k = this.m_settings.swingStrength;
    const p = this.m_count - 1 - k;
    if (p - k < this.m_first || p < 0)
      return;
    const mid = this.at(p);
    let high = true, low = true;
    for (let i = 1; i <= k; ++i) {
      high = high && mid.high > this.at(p - i).high && mid.high >= this.at(p + i).high;
      low = low && mid.low < this.at(p - i).low && mid.low <= this.at(p + i).low;
    }
    if (high)
      this.m_swings.push({ point: makePoint(mid.openTime, mid.high, p), high: true });
    if (low)
      this.m_swings.push({ point: makePoint(mid.openTime, mid.low, p), high: false });
    if (this.m_swings.length > 60)
      this.m_swings.splice(0, this.m_swings.length - 60);
  }

  // The leg after a break follows new extremes; a valid pullback (a close
  // beyond the far side of the candle that made the extreme) ends it, and its
  // extreme becomes the external point.
  private updateLegs(c: Candle): void {
    // A leg's extreme becomes a Level 1 once a candle closes beyond the far
    // side of the extreme candle and the pullback from the extreme is at
    // least minCorrectionAtr deep. A smaller dip inside a move does not make
    // a structure: when the move goes on to a new extreme, the leg simply
    // continues from there.
    const n = this.m_count - 1;
    const depth = max(0.0, this.m_settings.minCorrectionAtr);
    if (this.m_legHigh.index >= 0) {
      if (c.high > this.m_legHigh.price) {
        this.m_legHigh = makePoint(c.openTime, c.high, n);
        this.m_legHighAtr = this.m_atr;
        this.m_legHighDip = 0;
        this.m_legHighBroke = false;
      } else {
        this.m_legHighDip = max(this.m_legHighDip, this.m_legHigh.price - c.low);
        if (this.inWindow(this.m_legHigh.index) && c.close < this.at(this.m_legHigh.index).low)
          this.m_legHighBroke = true;
        if (this.m_legHighBroke && this.m_legHighDip >= depth * this.m_legHighAtr) {
          this.m_extHigh = this.m_legHigh;
          this.m_extHighReal = true;
          this.m_legHigh = makePoint();
        }
      }
    }
    if (this.m_legLow.index >= 0) {
      if (c.low < this.m_legLow.price) {
        this.m_legLow = makePoint(c.openTime, c.low, n);
        this.m_legLowAtr = this.m_atr;
        this.m_legLowDip = 0;
        this.m_legLowBroke = false;
      } else {
        this.m_legLowDip = max(this.m_legLowDip, c.high - this.m_legLow.price);
        if (this.inWindow(this.m_legLow.index) && c.close > this.at(this.m_legLow.index).high)
          this.m_legLowBroke = true;
        if (this.m_legLowBroke && this.m_legLowDip >= depth * this.m_legLowAtr) {
          this.m_extLow = this.m_legLow;
          this.m_extLowReal = true;
          this.m_legLow = makePoint();
        }
      }
    }
  }

  // The website's option (Settings.fiveWaves): the count of the waves against
  // the trend, one closed candle further (after checkBos).
  //
  // In a bullish trend, from its top (the highest high since the count
  // began): wave 1 down, wave 2 up, wave 3 down, wave 4 up. A wave's extreme
  // is a turn once a candle closes beyond the other side of the candle that
  // made it (the valid pullback of the external structure, without its ATR
  // depth); the top itself is a turn the same way before wave 1 counts. Wave
  // 3 begins with a close below wave 1's low. With wave 4 running, a close
  // below wave 3's low is the fifth wave: a break of structure (checkBos).
  // The count begins again at every break of structure and at a new extreme
  // of the trend (a high above the top), and wave 3's low becomes wave 1
  // when the price goes above wave 2's high (wave 4 has to stay a lower
  // high). A bearish trend the other way up.
  private countWaves(c: Candle): void {
    const n = this.m_count - 1;
    if (this.m_trend === 0)
      return;
    const up = this.m_trend > 0;
    const far = up ? c.high : c.low; // this candle's end with the trend
    const deep = up ? c.low : c.high; // and against it
    const further = (a: number, b: number): boolean => (up ? a > b : a < b); // a is beyond b with the trend
    const deeper = (a: number, b: number): boolean => (up ? a < b : a > b); // and against it
    if (this.m_bosNow || this.m_waveSide !== this.m_trend || this.m_waveOrigin.index < 0
        || further(far, this.m_waveOrigin.price)) {
      // From this candle: a break of structure, the trend's first count, or a new extreme of the trend.
      this.m_waveSide = this.m_trend;
      this.m_waveStage = 0;
      this.m_waveOrigin = makePoint(c.openTime, far, n);
      this.m_waveOriginEdge = deep;
      this.m_waveTurned = false;
      this.m_waveRun = makePoint();
      this.m_waveRunEdge = 0;
      this.m_waveBack = makePoint();
      this.m_waveBackEdge = 0;
      this.m_wave1 = makePoint();
      this.m_wave2 = makePoint();
      this.m_wave3 = makePoint();
      return;
    }
    // The running wave's extreme is this candle's (with the trend: waves 2
    // and 4; against it: waves 1 and 3); nothing lies after it yet.
    const runHere = (withTrend: boolean): void => {
      this.m_waveRun = makePoint(c.openTime, withTrend ? far : deep, n);
      this.m_waveRunEdge = withTrend ? deep : far;
      this.m_waveBack = makePoint();
      this.m_waveBackEdge = 0;
    };
    // This candle came after the running wave's extreme: its other end may be
    // where the next wave runs from.
    const noteBack = (withTrend: boolean): void => {
      const v = withTrend ? far : deep;
      if (this.m_waveBack.index < 0 || (withTrend ? further(v, this.m_waveBack.price) : deeper(v, this.m_waveBack.price))) {
        this.m_waveBack = makePoint(c.openTime, v, n);
        this.m_waveBackEdge = withTrend ? deep : far;
      }
    };
    // The running wave ended at its extreme: the next one runs from the other
    // extreme of the candles since (this candle among them).
    const next = (): void => {
      this.m_waveRun = this.m_waveBack;
      this.m_waveRunEdge = this.m_waveBackEdge;
      this.m_waveBack = makePoint();
      this.m_waveBackEdge = 0;
    };
    if (this.m_waveStage === 0) {
      if (deeper(c.close, this.m_waveOriginEdge))
        this.m_waveTurned = true; // the trend's extreme is a turn
      if (this.m_waveRun.index < 0 || deeper(deep, this.m_waveRun.price)) {
        runHere(false);
        return;
      }
      noteBack(true);
      if (this.m_waveTurned && further(c.close, this.m_waveRunEdge)) {
        this.m_wave1 = this.m_waveRun; // wave 1 ended there; wave 2 runs
        this.m_waveStage = 1;
        next();
      }
      return;
    }
    if (this.m_waveStage === 1) {
      const extreme = further(far, this.m_waveRun.price);
      if (extreme) runHere(true); else noteBack(false);
      if (deeper(c.close, this.m_wave1.price)) {
        this.m_wave2 = this.m_waveRun; // wave 2 ended at its extreme; wave 3 runs
        this.m_waveStage = 3;
        if (extreme) runHere(false); else next();
      }
      return;
    }
    // Waves 3 and 4. The price beyond wave 2's extreme: no lower high (bullish:
    // higher low) can follow it, and the count goes on from the deepest
    // extreme so far as wave 1, with this move as its wave 2.
    if (further(far, this.m_wave2.price)) {
      this.m_wave1 = this.m_waveStage === 3 ? this.m_waveRun : this.m_wave3;
      this.m_wave2 = makePoint();
      this.m_wave3 = makePoint();
      this.m_waveStage = 1;
      runHere(true);
      return;
    }
    if (this.m_waveStage === 3) {
      if (deeper(deep, this.m_waveRun.price)) {
        runHere(false);
        return;
      }
      noteBack(true);
      if (further(c.close, this.m_waveRunEdge)) {
        this.m_wave3 = this.m_waveRun; // wave 3 ended there; wave 4 runs
        this.m_waveStage = 4;
        next();
      }
      return;
    }
    // Wave 4 runs. (A close beyond wave 3's extreme is the fifth wave, read by
    // checkBos before this; one it did not take, wave 3 out of the window, ends the count.)
    if (deeper(c.close, this.m_wave3.price)) {
      this.m_waveOrigin = makePoint();
      return;
    }
    if (further(far, this.m_waveRun.price)) runHere(true); else noteBack(false);
  }

  private checkBos(c: Candle, events: Event[]): void {
    const n = this.m_count - 1;
    this.m_bosNow = false;
    for (const d of [Direction.Bullish, Direction.Bearish]) {
      const bull = d === Direction.Bullish;
      const level1 = bull ? this.m_extHigh : this.m_extLow;
      const broken = level1.index >= 0 && (bull ? c.close > level1.price : c.close < level1.price);
      // The website's option (Settings.fiveWaves): the fifth wave. Four waves
      // against the trend stand (countWaves) and this candle closes beyond
      // wave 3's extreme: a break of structure this way, with wave 3 as its
      // Level 1. (The external level on this side lies further away and is
      // not waited for; a candle that closes beyond it too breaks that one.)
      const waves = !broken && this.m_settings.fiveWaves === true && this.m_waveStage === 4
        && this.m_waveSide === (bull ? -1 : 1) && this.m_waveSide === this.m_trend && this.inWindow(this.m_wave3.index)
        && (bull ? c.close > this.m_wave3.price : c.close < this.m_wave3.price);
      if (!broken && !waves)
        continue;
      this.m_bosNow = true;
      const one = waves ? copyPoint(this.m_wave3) : level1;
      const real = waves || (bull ? this.m_extHighReal : this.m_extLowReal);
      if (bull) this.m_extHigh = makePoint(); else this.m_extLow = makePoint(); // broken once
      // Every model trades only the present structure: a newer break of
      // structure (either way) replaces it, and a setup still waiting for
      // its test on an older one ends with it. (Model 10's 2nd condition is
      // a close below the area of 2, which is below Level 2: an opposite
      // break is part of that rule, and its own end is a close beyond its
      // previous PD array.)
      for (const s of this.m_setups) {
        if (s.status === Status.Armed && s.bos.index < n && !(s.model === 10 && s.direction !== d)) {
          s.status = Status.Invalidated;
          s.note = "a newer break of structure replaced its structure";
          s.outcomeTime = c.openTime;
          s.updated = c.openTime;
          this.emit("invalidated", s, events);
        }
        if (s.standby && s.bos.index < n) {
          s.standby = false; // its structure is gone: never handed on
          if (s.leftFor !== 0) { // held back by the order of the models: its card says why it ended
            s.note = "a newer break of structure replaced its structure";
            s.updated = c.openTime;
          }
        }
      }
      // Level 2: the extreme between Level 1 and the BOS. It is the new
      // external point on the other side; the leg after the break is
      // followed until its pullback. (Level 1 on the candle just before:
      // that candle's other end.)
      let l2 = -1;
      const from = max(this.m_first, min(one.index + 1, n - 1));
      for (let i = from; i < n; ++i) {
        const x = this.at(i);
        if (l2 < 0 || (bull ? x.low < this.at(l2).low : x.high > this.at(l2).high))
          l2 = i;
      }
      if (l2 >= 0) {
        const p = makePoint(this.at(l2).openTime, bull ? this.at(l2).low : this.at(l2).high, l2);
        if (bull) {
          this.m_extLow = p;
          this.m_extLowReal = true;
        } else {
          this.m_extHigh = p;
          this.m_extHighReal = true;
        }
      }
      if (bull) {
        this.m_legHigh = makePoint(c.openTime, c.high, n);
        this.m_legLow = makePoint(); // a leg of the other side ends here
      } else {
        this.m_legLow = makePoint(c.openTime, c.low, n);
        this.m_legHigh = makePoint();
      }
      this.m_legHighDip = this.m_legLowDip = 0;
      this.m_legHighBroke = this.m_legLowBroke = false;
      this.m_legHighAtr = this.m_legLowAtr = this.m_atr;
      if (!real || l2 < 0 || n - one.index < 2 || !this.inWindow(one.index) || l2 <= one.index)
        continue;
      if (waves) {
        this.m_waveShift = {
          direction: d, origin: copyPoint(this.m_waveOrigin), wave1: copyPoint(this.m_wave1), wave2: copyPoint(this.m_wave2),
          wave3: copyPoint(one), wave4: makePoint(this.at(l2).openTime, bull ? this.at(l2).low : this.at(l2).high, l2),
          bos: makePoint(c.openTime, c.close, n),
        };
      }
      // ---- THE SHARED VALIDATION, once for this structure, before every model.
      const check = makeValidation();
      check.direction = d;
      check.time = c.openTime;
      check.level1Time = one.time;
      {
        // 2-3. A valid impulse-correction at Level 2, any one of the three patterns.
        const start = max(this.m_first, l2 - 8);
        const around: Candle[] = [];
        for (let i = start; i <= n; ++i)
          around.push(this.at(i));
        check.pattern = impulseCorrection(around, l2 - start, n - start, bull, this.m_settings.strictImpulse);
        // 5. HH and HL (bearish: LL and LH): Level 2 beyond the previous
        // structure's Level 2 on this side. (The BOS, 6, is this candle's
        // close beyond Level 1, the external point of 4.)
        let previous = bull ? this.m_previousTwoBull : this.m_previousTwoBear;
        const two = bull ? this.at(l2).low : this.at(l2).high;
        const dir = bull ? 1 : -1;
        const setPrevious = (p: Point) => {
          if (bull) this.m_previousTwoBull = p; else this.m_previousTwoBear = p;
        };
        if (waves) {
          // The fifth wave: the old trend ended inside its own range, and
          // this break is the new trend's first structure. It is not a
          // momentum shift waited past: the waves were the shift, and wave
          // 2's extreme stands where the previous Level 2 would (wave 4,
          // this Level 2, has to be the lower high after it; bullish: the
          // higher low).
          this.m_trend = dir;
          this.m_msHigh = one.price;
          this.m_msLow = two;
          previous = copyPoint(this.m_wave2);
          if (bull) this.m_previousTwoBear = makePoint(); else this.m_previousTwoBull = makePoint();
        }
        if (this.m_trend !== dir) {
          // 1. The momentum shift: the first close beyond the old
          // trend's last lower high (bearish: higher low). It switches
          // the trend and is not traded; the next BOS this way is, with
          // a Level 2 beyond this one (the bottom of the old trend).
          this.m_trend = dir;
          this.m_msHigh = one.price;
          this.m_msLow = two;
          check.momentumShift = true;
          check.trend = false;
          check.previousLevel2 = 0;
          setPrevious(makePoint(this.at(l2).openTime, two, l2));
          if (bull) this.m_previousTwoBear = makePoint(); else this.m_previousTwoBull = makePoint();
          check.reason = bull ? "momentum shift: the bearish trend is broken (a close above its last lower high); "
                                + "not traded, the next bullish BOS is"
                              : "momentum shift: the bullish trend is broken (a close below its last higher low); "
                                + "not traded, the next bearish BOS is";
          check.passed = false;
        } else {
          // 4. HH and HL (bearish: LL and LH): Level 2 beyond the
          // previous Level 2 of this trend (the momentum shift's at first).
          check.previousLevel2 = previous.index >= 0 ? previous.price : 0;
          check.trend = previous.index >= 0 && (bull ? two > previous.price : two < previous.price);
          setPrevious(makePoint(this.at(l2).openTime, two, l2));
          if (check.pattern === 0)
            check.reason = "no valid impulse-correction at Level 2 (none of the three patterns)";
          else if (!check.trend)
            check.reason = bull ? "Level 2 is not a higher low" : "Level 2 is not a lower high";
          check.passed = check.pattern !== 0 && check.trend;
        }
        check.msHigh = this.m_msHigh;
        check.msLow = this.m_msLow;
      }
      this.m_validation = check;
      if (this.m_settings.validation && !check.passed) {
        // WAIT: no model is armed on this structure.
        const wait = makeSetup();
        wait.model = 0;
        wait.direction = d;
        wait.level1 = one;
        wait.bos = makePoint(c.openTime, c.close, n);
        wait.level2 = makePoint(this.at(l2).openTime, bull ? this.at(l2).low : this.at(l2).high, l2);
        wait.status = Status.Invalidated;
        wait.waves = waves;
        wait.note = "WAIT: " + check.reason;
        wait.updated = c.openTime;
        this.emit("wait", wait, events);
        // The structure is still the external one: Model 1-5's condition 4
        // compares the next one with this area of 1.
        const area: Area = this.areaOfOne(one.index, n, bull);
        if (bull) this.m_previousOneBull = area; else this.m_previousOneBear = area;
        continue;
      }
      const base = makeSetup();
      base.direction = d;
      base.waves = waves;
      base.level1 = one;
      base.bos = makePoint(c.openTime, c.close, n);
      base.updated = c.openTime;
      base.level2 = makePoint(this.at(l2).openTime, bull ? this.at(l2).low : this.at(l2).high, l2);
      base.level3 = makePoint(c.openTime, bull ? c.high : c.low, n);
      base.level3Body = bodyEdge(c, bull);
      const known = (id: string): boolean => {
        for (const other of this.m_setups) {
          if (other.id === id)
            return true;
        }
        return false;
      };
      // The area of 1 (Models 2, 3 and 5): bullish, the Level 1 candle from
      // its high down to the top of its body; bearish, from its low up to
      // the bottom of its body. A candle is on it when its range touches it.
      const oneCandle = this.at(one.index);
      const oneArea = this.areaOfOne(one.index, n, bull);
      const oneTop = oneArea.top;
      const oneBottom = oneArea.bottom;
      const onArea = (x: Candle): boolean => x.high >= oneBottom && x.low <= oneTop;
      // The Level 2 zone (Model 1) and the area of 2 (Models 7A, 7B): the
      // lowest bearish candle (bullish setup) or the highest bullish candle
      // (bearish setup) between Level 1 and the BOS.
      let z = -1;
      for (let i = one.index + 1; i < n; ++i) {
        const x = this.at(i);
        if (bull ? !bearishCandle(x) : !bullishCandle(x))
          continue;
        if (z < 0 || (bull ? x.low < this.at(z).low : x.high > this.at(z).high))
          z = i;
      }
      let zTop = 0, zBottom = 0;
      const mark = (): void => {
        const zc = this.at(z);
        if (bull) {
          zBottom = zc.low;
          zTop = this.m_settings.zoneBody ? max(zc.open, zc.close) : zc.high;
        } else {
          zTop = zc.high;
          zBottom = this.m_settings.zoneBody ? min(zc.open, zc.close) : zc.low;
        }
      };
      if (z >= 0)
        mark();
      // Condition 4 of Models 1 to 5 (below) reads the area as marked here.
      const overTop = zTop, overBottom = zBottom;
      // The website's option (Settings.zoneAtTwo): the candle the price made
      // Level 2 with, the last such one at or before Level 2 (when there is
      // none, the one above), and out to Level 2 itself, its whole wick.
      if (this.m_settings.zoneAtTwo && z >= 0) {
        for (let i = l2; i > one.index; --i) {
          if (bull ? bearishCandle(this.at(i)) : bullishCandle(this.at(i))) {
            z = i;
            mark();
            break;
          }
        }
        if (bull) zBottom = min(zBottom, base.level2.price);
        else zTop = max(zTop, base.level2.price);
      }
      // When Models 1 to 5 do not apply (the trader's conditions; Models
      // 7A to 10 are for these markets). 4: the area of 2 overlaps the
      // previous structure's area of 1 on the same side (the old area of 1
      // became the new area of 2: both demands overlap).
      const prev: Area = { ...(bull ? this.m_previousOneBull : this.m_previousOneBear) };
      const area: Area = { top: oneTop, bottom: oneBottom, valid: true };
      if (bull) this.m_previousOneBull = area; else this.m_previousOneBear = area;
      const conditions = this.m_settings.conditions;
      let overlap = "";
      if (conditions && prev.valid && z >= 0 && overTop >= prev.bottom && overBottom <= prev.top)
        overlap = "the area of 2 overlaps the previous structure's area of 1";
      // 1: a zone already tested before the BOS (price left it and came
      // back into it) is mitigated.
      const mitigated = (zoneIndex: number, top: number, bottom: number): boolean => {
        let left = false;
        for (let i = zoneIndex + 1; i < n; ++i) {
          const inZone = bull ? this.at(i).low <= top : this.at(i).high >= bottom;
          if (!inZone)
            left = true;
          else if (left)
            return true;
        }
        return false;
      };
      const notApplied = (m: Setup, why: string): void => {
        if (why.length > 0 && m.status !== Status.Invalidated) {
          m.status = Status.Invalidated;
          m.note = why;
        }
      };
      // SBT Model 2: the area of 1 (the Level 1 candle from its extreme to
      // its body) and the last opposite candle before the BOS whose body
      // touches it: a demand candle (bullish setup) or a supply candle.
      if (this.m_settings.model2) {
        // The area of 1: bullish, the Level 1 candle from its high down to
        // the top of its body; bearish, from its low up to the bottom of its body.
        const oc = this.at(one.index);
        const areaTop = oneTop;
        const areaBottom = oneBottom;
        let dc = -1;
        for (let i = n - 1; i > l2; --i) {
          const x = this.at(i);
          if (bull ? !bearishCandle(x) : !bullishCandle(x))
            continue;
          // Its body touches the area of 1 (and so the candle overlaps it).
          if (max(x.open, x.close) >= areaBottom && min(x.open, x.close) <= areaTop) {
            dc = i;
            break;
          }
        }
        const m = copySetup(base);
        m.model = 2;
        m.id = this.m_prefix + "m2:" + directionName(d) + ":" + toString(one.time);
        if (dc >= 0 && !known(m.id)) {
          const x = this.at(dc);
          m.zoneTime = oc.openTime;
          m.zoneTop = areaTop;
          m.zoneBottom = areaBottom;
          m.demand = makePoint(x.openTime, bull ? x.low : x.high, dc);
          m.demandLow = x.low;
          m.demandHigh = x.high;
          notApplied(m, overlap);
          this.add(m, events);
        }
      }
      // SBT Model 3: a fair value gap of the move through Level 1 that
      // overlaps the area of 1. Gaps complete by now are looked at here; the
      // BOS candle's own gap when the next candle closes.
      if (this.m_settings.model3) {
        const oc = this.at(one.index);
        const m = copySetup(base);
        m.model = 3;
        m.id = this.m_prefix + "m3:" + directionName(d) + ":" + toString(one.time);
        m.zoneTime = oc.openTime;
        m.zoneTop = oneTop;
        m.zoneBottom = oneBottom;
        notApplied(m, overlap);
        if (!known(m.id) && !this.armModel3(m, max(this.m_first + 2, l2 + 2), n, events))
          this.m_waitingGap.push(copySetup(m));
      }
      // SBT Model 4: the last bearish candle before the BOS (bearish: the last
      // bullish one) is the MCOB, and a fair value gap must follow it: the
      // first one of the move after it, up to the BOS. When none is complete
      // yet, the BOS candle's own gap is checked when the next candle closes.
      // A structure Model 4 takes is not Model 1's (and the other way round).
      let fourMade = false;
      if (this.m_settings.model4) {
        // The website's option (Settings.blockExtreme): the lowest bearish
        // (highest bullish) candle of the move, not the last one.
        let mc = -1;
        for (let i = n - 1; i > one.index; --i) {
          const x = this.at(i);
          if (bull ? !bearishCandle(x) : !bullishCandle(x))
            continue;
          if (mc < 0 || (bull ? x.low < this.at(mc).low : x.high > this.at(mc).high))
            mc = i;
          if (!this.m_settings.blockExtreme)
            break;
        }
        // On the area of 1 the candle is a SCOB: Model 5's setup.
        if (mc >= 0 && this.m_settings.model5 && mc > l2 && onArea(this.at(mc)))
          mc = -1;
        const m = copySetup(base);
        m.model = 4;
        m.id = this.m_prefix + "m4:" + directionName(d) + ":" + toString(one.time);
        if (mc >= 0 && !known(m.id)) {
          const x = this.at(mc);
          m.demand = makePoint(x.openTime, bull ? x.low : x.high, mc);
          m.demandLow = x.low;
          m.demandHigh = x.high;
          m.zoneTime = x.openTime;
          m.zoneTop = x.high;
          m.zoneBottom = x.low;
          notApplied(m, overlap);
          if (conditions && mitigated(mc, x.high, x.low))
            notApplied(m, "the MCOB zone was already tested before the BOS (mitigated)");
          if (mc + 2 <= n && this.armModel4(m, mc + 2, n, events))
            fourMade = this.m_setups[this.m_setups.length - 1].status === Status.Armed;
          else
            this.m_waitingGap.push(copySetup(m));
        }
      }
      // SBT Model 5: the last bearish candle on the area of 1 before the BOS
      // (bearish: the last bullish one) is the SCOB, and a fair value gap
      // must follow it.
      if (this.m_settings.model5) {
        let sc = -1;
        for (let i = n - 1; i > l2; --i) {
          const x = this.at(i);
          if ((bull ? !bearishCandle(x) : !bullishCandle(x)) || !onArea(x))
            continue;
          if (sc < 0 || (bull ? x.low < this.at(sc).low : x.high > this.at(sc).high))
            sc = i;
          if (!this.m_settings.blockExtreme) // the option: the lowest (highest) one on the area
            break;
        }
        const m = copySetup(base);
        m.model = 5;
        m.id = this.m_prefix + "m5:" + directionName(d) + ":" + toString(one.time);
        if (sc >= 0 && !known(m.id)) {
          const x = this.at(sc);
          m.demand = makePoint(x.openTime, bull ? x.low : x.high, sc);
          m.demandLow = x.low;
          m.demandHigh = x.high;
          m.zoneTime = x.openTime;
          m.zoneTop = x.high;
          m.zoneBottom = x.low;
          notApplied(m, overlap);
          if (conditions && mitigated(sc, x.high, x.low))
            notApplied(m, "the SCOB zone was already tested before the BOS (mitigated)");
          if (sc + 2 <= n)
            this.armModel4(m, sc + 2, sc + 2, events);
          else
            this.m_waitingGap.push(copySetup(m));
        }
      }
      const arm = (input: Setup): void => {
        const m = copySetup(input);
        m.status = Status.Armed;
        this.markPrevious(m);
        this.m_setups.push(m);
        this.emit("armed", m, events);
      };
      // SBT Models 7A and 7B: the area of 2, already tested before the BOS
      // (price left it and came back into it).
      if ((this.m_settings.model7a || this.m_settings.model7b || this.m_settings.model10) && z >= 0) {
        let left = false, tested = false;
        for (let i = z + 1; i < n && !tested; ++i) {
          const inZone = bull ? this.at(i).low <= zTop : this.at(i).high >= zBottom;
          if (!inZone)
            left = true;
          else if (left)
            tested = true;
        }
        // Model 10's mitigation: that test, its lowest low (bearish: its
        // highest high) after the price had left the area.
        let mitigation = 0;
        {
          let away = false;
          for (let i = z + 1; i < n; ++i) {
            const x = this.at(i);
            const inZone = bull ? x.low <= zTop : x.high >= zBottom;
            if (!inZone)
              away = true;
            else if (away)
              mitigation = mitigation === 0 ? (bull ? x.low : x.high)
                : bull ? Math.min(mitigation, x.low) : Math.max(mitigation, x.high);
          }
        }
        const m = copySetup(base);
        m.zoneTime = this.at(z).openTime;
        m.zoneTop = zTop;
        m.zoneBottom = zBottom;
        if (tested && this.m_settings.model7a) {
          m.model = 71;
          m.id = this.m_prefix + "m7a:" + directionName(d) + ":" + toString(one.time);
          if (!known(m.id))
            arm(m);
        }
        if (tested && this.m_settings.model7b) {
          // The IDM order block: an opposite candle above the area of 2,
          // before the BOS, whose high (bearish: low) a later candle
          // closed beyond; the one nearest the area.
          let ob = -1;
          for (let i = z + 1; i < n; ++i) {
            const x = this.at(i);
            if (bull ? !bearishCandle(x) : !bullishCandle(x))
              continue;
            if (bull ? x.low <= zTop : x.high >= zBottom)
              continue;
            let taken = false;
            for (let k = i + 1; k <= n && !taken; ++k)
              taken = bull ? this.at(k).close > x.high : this.at(k).close < x.low;
            if (taken && (ob < 0 || (bull ? x.low < this.at(ob).low : x.high > this.at(ob).high)))
              ob = i;
          }
          m.model = 72;
          m.id = this.m_prefix + "m7b:" + directionName(d) + ":" + toString(one.time);
          if (ob >= 0 && !known(m.id)) {
            const x = this.at(ob);
            m.induced = m.inducedByOb = true;
            m.inducement = makePoint(x.openTime, bull ? x.low : x.high, ob);
            m.inducementTop = x.high;
            m.inducementBottom = x.low;
            arm(m);
          }
        }
        // SBT Model 10: a PD array tested at the area of 2 (the test above)
        // or one of the setup's side overlapping it, and the previous PD array
        // below it (bearish: above), the nearest unbroken one.
        if (this.m_settings.model10) {
          let pd = tested;
          let next: PdArray | null = null;
          for (const a of this.m_arrays) {
            if (a.bullish !== bull || a.broken)
              continue;
            if (a.top >= zBottom && a.bottom <= zTop)
              pd = true;
            if (a.kind === PdKind.FairValueGap && a.filled)
              continue;
            if (bull ? a.top >= zBottom : a.bottom <= zTop) {
              // One that starts right where Level 2's wick ended lies beyond the area.
              if (!this.m_settings.zoneAtTwo || (bull ? a.top > zBottom : a.bottom < zTop))
                continue;
            }
            if (!next || (bull ? a.top > next.top : a.bottom < next.bottom))
              next = a;
          }
          const t = copySetup(base);
          t.zoneTime = this.at(z).openTime;
          t.zoneTop = zTop;
          t.zoneBottom = zBottom;
          t.model = 10;
          t.id = this.m_prefix + "m10:" + directionName(d) + ":" + toString(one.time);
          // It waits for the previous PD array, or for a sweep of the
          // mitigation (then it needs no previous PD array).
          if (pd && (next || mitigation > 0) && !known(t.id)) {
            if (next) {
              t.gapTop = next.top;
              t.gapBottom = next.bottom;
              t.gapTime = next.time;
            }
            t.mitigation = mitigation;
            arm(t);
          }
        }
      }
      // SBT Models 8A, 8B and 9: the area of 1 with no PD array on it or
      // overlapping it: no fair value gap, order block or demand (supply)
      // zone of the setup's side from around Level 1 on, and no opposite
      // candle on it between Level 2 and the BOS (Models 2 and 5).
      if (this.m_settings.model8a || this.m_settings.model8b || this.m_settings.model9) {
        let pd = false;
        for (const a of this.m_arrays) {
          if (a.bullish === bull && !a.broken && a.index >= one.index - 2
              && a.top >= oneBottom && a.bottom <= oneTop)
            pd = true;
        }
        for (let i = l2 + 1; i < n && !pd; ++i)
          pd = (bull ? bearishCandle(this.at(i)) : bullishCandle(this.at(i))) && onArea(this.at(i));
        const m = copySetup(base);
        m.zoneTime = oneCandle.openTime;
        m.zoneTop = oneTop;
        m.zoneBottom = oneBottom;
        if (!pd && this.m_settings.model8a) {
          m.model = 81;
          m.id = this.m_prefix + "m8a:" + directionName(d) + ":" + toString(one.time);
          if (!known(m.id))
            arm(m);
        }
        if (!pd && this.m_settings.model8b) {
          m.model = 82;
          m.id = this.m_prefix + "m8b:" + directionName(d) + ":" + toString(one.time);
          if (!known(m.id))
            arm(m);
        }
        if (!pd && this.m_settings.model9) {
          // The previous PD array: the nearest unbroken one of the setup's
          // side below the area of 1 (bearish: above), not beyond Level 2.
          let next: PdArray | null = null;
          for (const a of this.m_arrays) {
            if (a.bullish !== bull || a.broken || (a.kind === PdKind.FairValueGap && a.filled) || a.index < l2 - 3)
              continue;
            if (bull ? (a.top >= oneBottom || a.bottom < base.level2.price)
                     : (a.bottom <= oneTop || a.top > base.level2.price))
              continue;
            if (!next || (bull ? a.top > next.top : a.bottom < next.bottom))
              next = a;
          }
          m.model = 9;
          m.id = this.m_prefix + "m9:" + directionName(d) + ":" + toString(one.time);
          if (next && !known(m.id)) {
            m.gapTop = next.top;
            m.gapBottom = next.bottom;
            m.gapTime = next.time;
            arm(m);
          }
        }
      }
      if (!this.m_settings.model1)
        continue;
      const s = copySetup(base);
      s.id = this.m_prefix + directionName(d) + ":" + toString(one.time);
      if (known(s.id))
        continue;
      if (z < 0) {
        s.status = Status.Invalidated;
        s.note = bull ? "no bearish candle at Level 2" : "no bullish candle at Level 2";
        this.m_setups.push(copySetup(s));
        this.emit("invalidated", s, events);
        continue;
      }
      s.zoneTime = this.at(z).openTime;
      s.zoneTop = zTop;
      s.zoneBottom = zBottom;
      notApplied(s, overlap);
      if (conditions && mitigated(z, zTop, zBottom))
        notApplied(s, "the Level 2 zone was already tested before the BOS (mitigated)");
      if (fourMade && s.status !== Status.Invalidated) {
        notApplied(s, "Model 4's structure: a fair value gap followed the MCOB");
        s.standby = true; // armed again if Model 4 is invalidated
      }
      this.add(s, events);
    }
  }

  // A setup found at a BOS: armed, or, when one of the trader's conditions
  // says the model does not apply, recorded as invalidated with the reason.
  // The area of 1 of a structure: its Level 1 candle 'one' and its BOS candle
  // 'bos' (engine indexes). Bullish, the Level 1 candle from its high down to
  // the top of its body; bearish, from its low up to the bottom of its body.
  // The website's option (Settings.areaFullWick): the whole wick, out to the
  // furthest wick beyond Level 1 before the BOS (a sweep beyond Level 1 that
  // did not close beyond it). Unset or false: the C++ rule.
  private areaOfOne(one: number, bos: number, bull: boolean): Area {
    const oc = this.at(one);
    let top = bull ? oc.high : min(oc.open, oc.close);
    let bottom = bull ? max(oc.open, oc.close) : oc.low;
    if (this.m_settings.areaFullWick === true) {
      for (let i = one + 1; i < bos; ++i) {
        const x = this.at(i);
        if (bull) top = max(top, x.high);
        else bottom = min(bottom, x.low);
      }
    }
    return { top, bottom, valid: true };
  }

  // Whether the price left the setup's zone between its BOS candle and
  // candle 'n' (not included): a candle wholly beyond it on the trade side
  // (bullish: its low above the zone; bearish: its high below it). Before
  // that, the candles still in the zone are the breaking move
  // (Settings.testAfterLeave, the website's option).
  private leftZone(s: Setup, n: number): boolean {
    const bull = s.direction === Direction.Bullish;
    for (let i = max(s.bos.index, this.m_first); i < n; ++i) {
      const x = this.at(i);
      if (bull ? x.low > s.zoneTop : x.high < s.zoneBottom)
        return true;
    }
    return false;
  }

  private add(input: Setup, events: Event[]): void {
    const m = copySetup(input);
    if (m.status !== Status.Invalidated)
      m.status = Status.Armed;
    this.markPrevious(m);
    this.m_setups.push(m);
    this.emit(m.status === Status.Invalidated ? "invalidated" : "armed", m, events);
  }

  // The previous PD array of a setup, where its stop sits: Models 9 and 10 the
  // one they wait for; every other model the nearest unbroken one of its side
  // beyond its zone (bullish: below it; bearish: above it), a fair value gap
  // not yet filled. None: the stop stays beyond the zone (plannedStop).
  private markPrevious(s: Setup): void {
    const bull = s.direction === Direction.Bullish;
    if (s.model === 9 || s.model === 10) {
      if (s.gapTop > s.gapBottom) {
        s.previousTop = s.gapTop;
        s.previousBottom = s.gapBottom;
        s.previousTime = s.gapTime;
      }
      return;
    }
    if (this.m_settings.stopNearest === true && this.m_settings.stopFarEdge === true) {
      this.markNearest(s);
      return;
    }
    let next: PdArray | null = null;
    for (const a of this.m_arrays) {
      if (a.bullish !== bull || a.broken || (a.kind === PdKind.FairValueGap && a.filled))
        continue;
      if (bull ? a.top >= s.zoneBottom : a.bottom <= s.zoneTop)
        continue;
      if (!next || (bull ? a.top > next.top : a.bottom < next.bottom))
        next = a;
    }
    if (next) {
      s.previousTop = next.top;
      s.previousBottom = next.bottom;
      s.previousTime = next.time;
    }
  }

  // The website's option (Settings.stopNearest): the stop goes beyond the
  // nearest structure whose far side is past the zone (bullish: below it): a
  // PD array of the setup's side, also one that overlaps the zone, Model 2's
  // own order block (the last opposite candle before the BOS), a swing low
  // (bearish: high) or Level 2. One the price has traded through since, by a
  // wick too, does not count. At the area of 2 the zone reaches to Level 2.
  private markNearest(s: Setup): void {
    const bull = s.direction === Direction.Bullish;
    const n = this.m_count - 1;
    let edge = bull ? s.zoneBottom : s.zoneTop;
    if (s.model === 1 || s.model === 71 || s.model === 72)
      edge = bull ? min(edge, s.level2.price) : max(edge, s.level2.price);
    s.previousTop = s.previousBottom = 0;
    s.previousTime = 0;
    s.previousKind = "";
    let best = 0;
    const consider = (top: number, bottom: number, time: number, index: number, kind: string): void => {
      const far = bull ? bottom : top;
      if (top <= bottom || (bull ? far >= edge : far <= edge))
        return;
      if (s.previousKind !== "" && (bull ? far <= best : far >= best))
        return;
      for (let i = max(index + 1, this.m_first); i <= n; ++i) {
        if (bull ? this.at(i).low < far : this.at(i).high > far)
          return;
      }
      best = far;
      s.previousTop = top;
      s.previousBottom = bottom;
      s.previousTime = time;
      s.previousKind = kind;
    };
    if (s.model === 2)
      consider(s.demandHigh, s.demandLow, s.demand.time, s.demand.index, "order_block");
    for (const a of this.m_arrays) {
      if (a.bullish === bull && !a.broken && !(a.kind === PdKind.FairValueGap && a.filled))
        consider(a.top, a.bottom, a.time, a.index, pdName(a.kind, a.bullish));
    }
    const swing = (p: Point): void => {
      if (this.inWindow(p.index))
        consider(this.at(p.index).high, this.at(p.index).low, p.time, p.index, bull ? "low" : "high");
    };
    swing(s.level2);
    for (const w of this.m_swings) {
      if (w.high !== bull)
        swing(w.point);
    }
  }

  // Arms a Model 3 setup when a fair value gap whose third candle is one of
  // 'from'..'to' (engine indexes) overlaps the area of 1. False when none does.
  private armModel3(input: Setup, from: number, to: number, events: Event[]): boolean {
    const m = copySetup(input);
    const bull = m.direction === Direction.Bullish;
    const minGap = this.m_settings.minGapAtr * this.m_atr;
    for (let i = to; i >= from; --i) {
      if (!this.inWindow(i - 2) || !this.inWindow(i))
        continue;
      const a = this.at(i - 2), c = this.at(i);
      const bottom = bull ? a.high : c.high;
      const top = bull ? c.low : a.low;
      if (top - bottom <= max(minGap, 0.0) || top <= bottom)
        continue;
      if (top < m.zoneBottom || bottom > m.zoneTop)
        continue; // does not overlap the area of 1
      m.gapTop = top;
      m.gapBottom = bottom;
      m.gapTime = this.at(i - 1).openTime;
      m.updated = c.openTime;
      this.add(m, events);
      return true;
    }
    return false;
  }

  // Arms a Model 4 (5) setup when a fair value gap follows the MCOB (SCOB):
  // the first gap, in the direction of the move, whose third candle is one of
  // 'from'..'to' (engine indexes) and whose first candle is the MCOB or later
  // (bullish: a candle's high below the low of the candle two later). Model 5
  // asks for the gap right after its SCOB ('from' = 'to' = SCOB + 2). False
  // when there is none.
  private armModel4(input: Setup, from: number, to: number, events: Event[]): boolean {
    const m = copySetup(input);
    const bull = m.direction === Direction.Bullish;
    const mc = m.demand.index;
    for (let i = max(from, mc + 2); i <= to; ++i) {
      if (!this.inWindow(i - 2) || !this.inWindow(i))
        continue;
      const a = this.at(i - 2), c = this.at(i);
      const bottom = bull ? a.high : c.high;
      const top = bull ? c.low : a.low;
      if (top <= bottom || top - bottom <= this.m_settings.minGapAtr * this.m_atr)
        continue;
      m.gapTop = top;
      m.gapBottom = bottom;
      m.gapTime = this.at(i - 1).openTime;
      m.updated = c.openTime;
      this.add(m, events);
      return true;
    }
    return false;
  }

  private advance(s: Setup, c: Candle, events: Event[]): void {
    const n = this.m_count - 1;
    const bull = s.direction === Direction.Bullish;
    // Level 3 follows the leg after the BOS until a valid pullback confirms
    // it (a close beyond the far side of the candle that made it), the
    // external way. A candle that reaches the zone without a new extreme
    // confirms it too: the turn is plain.
    const newExtreme = bull ? c.high > s.level3.price : c.low < s.level3.price;
    const reached = bull ? c.low <= s.zoneTop : c.high >= s.zoneBottom;
    const pullback = this.inWindow(s.level3.index)
      && (bull ? c.close < this.at(s.level3.index).low : c.close > this.at(s.level3.index).high);
    const body = s.level3Body;
    if (newExtreme && !s.level3Confirmed) {
      s.level3 = makePoint(c.openTime, bull ? c.high : c.low, n);
      s.level3Body = bodyEdge(c, bull);
      // 7A/8A: the support must come after Level 3; one made earlier in
      // the leg does not count once the leg makes a new extreme.
      if ((s.model === 71 || s.model === 81) && s.induced && !s.inducedByOb) {
        s.induced = false;
        s.inducement = makePoint();
        s.pullbackIndex = -1;
      }
    } else if (!s.level3Confirmed && (pullback || reached)) {
      // Once confirmed, Level 3 (the target) stays where it is.
      s.level3Confirmed = true;
    } else if (newExtreme && this.m_settings.level3Follows === true) {
      // The website's option (Settings.level3Follows): the leg went on after
      // that pullback, before any test of the zone. Its new extreme is Level 3;
      // what the pullback left (an inducement) stands.
      s.level3 = makePoint(c.openTime, bull ? c.high : c.low, n);
    }
    // The same option: the target is the furthest body of the leg, which need
    // not be that of the candle with the furthest wick. A candle that comes
    // back to the zone counts with its open only: the rest is the test.
    if (this.m_settings.level3Follows === true)
      s.level3Body = furtherBody(body, reached && !newExtreme ? c.open : bodyEdge(c, bull), bull);
    // The nearest structure for the stop, read again once the BOS candle's own
    // gap is complete, and at the test.
    if (this.m_settings.stopNearest === true && (n === s.bos.index + 1 || reached))
      this.markPrevious(s);
    s.updated = c.openTime;
    // Models 9 and 10 wait for the previous PD array.
    const nine = s.model === 9 || s.model === 10;
    const end = (status: Status, why: string): void => {
      s.status = status;
      s.note = why;
      s.outcomeTime = c.openTime;
      this.emit(statusName(status) as EventKind, s, events);
    };
    // Models 8A, 8B and 9: a fair value gap the BOS candle leaves on the area
    // of 1 is a PD array there (complete now, one candle after the BOS).
    if ((s.model === 81 || s.model === 82 || s.model === 9) && n === s.bos.index + 1 && this.inWindow(n - 2)) {
      const a = this.at(n - 2);
      const bottom = bull ? a.high : c.high, top = bull ? c.low : a.low;
      if (top > bottom && top >= s.zoneBottom && bottom <= s.zoneTop) {
        end(Status.Invalidated, "a fair value gap is on the area of 1");
        return;
      }
    }
    // The inducement: a support (bearish: a resistance) the pullback makes
    // above the zone (7A, 8A), or an IDM order block above it in the leg to
    // Level 3 (8B). Model 9 watches for both: either one ends it. Only a
    // candle that does not reach the zone can confirm one.
    const wantSupport = s.model === 71 || s.model === 81 || nine;
    const wantOb = s.model === 82 || nine;
    const aboveZone = bull ? c.low > s.zoneTop : c.high < s.zoneBottom;
    if (!s.induced && wantSupport) {
      if (newExtreme) {
        s.pullbackIndex = -1;
      } else {
        if (s.pullbackIndex >= 0 && this.inWindow(s.pullbackIndex) && !reached) {
          const p = this.at(s.pullbackIndex);
          if (bull ? c.close > p.high : c.close < p.low) {
            s.induced = true;
            s.inducedByOb = false;
            s.inducement = makePoint(p.openTime, bull ? p.low : p.high, s.pullbackIndex);
            s.inducementTop = p.high;
            s.inducementBottom = p.low;
          }
        }
        if (!s.induced && aboveZone
            && (s.pullbackIndex < 0 || !this.inWindow(s.pullbackIndex)
                || (bull ? c.low < this.at(s.pullbackIndex).low : c.high > this.at(s.pullbackIndex).high)))
          s.pullbackIndex = n;
      }
    }
    if (!s.induced && wantOb) {
      if (s.obCandidate >= 0 && this.inWindow(s.obCandidate) && newExtreme) {
        const x = this.at(s.obCandidate);
        if (bull ? c.close > x.high : c.close < x.low) {
          s.induced = s.inducedByOb = true;
          s.inducement = makePoint(x.openTime, bull ? x.low : x.high, s.obCandidate);
          s.inducementTop = x.high;
          s.inducementBottom = x.low;
        }
      }
      if (!s.induced && aboveZone && (bull ? bearishCandle(c) : bullishCandle(c)))
        s.obCandidate = n;
    }
    if (nine) {
      if (s.induced) {
        end(Status.Invalidated, (s.inducedByOb ? "an order block" : bull ? "a support" : "a resistance")
                                + (bull ? " formed above the " : " formed below the ") + zoneName(s) + ": an inducement (Model "
                                + (s.model === 10 ? "7" : "8") + ")");
        return;
      }
      const pdRange = s.gapTop > s.gapBottom;
      if (pdRange && (bull ? c.close < s.gapBottom : c.close > s.gapTop)) {
        end(Status.Invalidated, (bull ? "a candle closed below" : "a candle closed above") + " the previous PD array");
        return;
      }
      // The website's option (Settings.pdFirstTest): only the first test of
      // the previous PD array counts. A candle that reaches it and still makes
      // a new extreme of the leg was that test, and no entry (the engine does
      // not enter on a candle that carries the leg on): the PD array is
      // mitigated, and the price coming back to it is not the model's test.
      // Model 10 can still wait for a sweep of the mitigation, without it.
      if (this.m_settings.pdFirstTest === true && pdRange && !s.pdMitigated && newExtreme
          && (bull ? c.low <= s.gapTop : c.high >= s.gapBottom)) {
        if (s.model !== 10 || !(s.mitigation > 0)) {
          end(Status.Invalidated, "the previous PD array was tested by a candle that made a new "
                                  + (bull ? "high" : "low") + ": it is mitigated");
          return;
        }
        s.pdMitigated = true;
      }
      // A mitigated PD array is no longer waited for.
      const hasPd = pdRange && !s.pdMitigated;
      const touch = hasPd && (bull ? c.low <= s.gapTop : c.high >= s.gapBottom);
      const outside = bull ? c.close < s.zoneBottom : c.close > s.zoneTop;
      // A close beyond the far edge of the area is not "within" it.
      const beyond = bull ? c.close > s.zoneTop : c.close < s.zoneBottom;
      if (s.level3Confirmed && !newExtreme) {
        s.pdTouched = s.pdTouched || touch;
        // Model 10: the price sweeps beyond the mitigation (the test of the
        // area of 2 before the BOS).
        if (s.model === 10 && s.mitigation > 0 && (bull ? c.low < s.mitigation : c.high > s.mitigation)) {
          s.swept = true;
          s.sweepExtreme = s.sweepExtreme === 0 ? (bull ? c.low : c.high)
            : bull ? Math.min(s.sweepExtreme, c.low) : Math.max(s.sweepExtreme, c.high);
        }
        const byPd = hasPd && s.pdTouched && (touch || s.closedOutside);
        if (outside) {
          s.closedOutside = true;
        } else if ((!beyond || this.m_settings.wickTest === true) && (byPd || s.swept)) {
          // 1st condition: the wick into the PD array closed within the
          // area of 1; 2nd: a close back in the area after closing beyond it;
          // Model 10 also: a close in the area of 2 after the mitigation was swept.
          s.retest = makePoint(c.openTime, c.close, n);
          s.confirmations = this.confirmationsFor(s, c);
          s.target = level3Target(s);
          s.stop = plannedStop(s, this.m_settings.stopBufferAtr * this.m_atr, this.m_settings.stopFarEdge === true);
          if (!byPd) { // the sweep: beyond it, the area of 2 and Level 2
            const buffer = this.m_settings.stopBufferAtr * this.m_atr;
            s.stop = bull ? Math.min(s.zoneBottom, s.level2.price, s.sweepExtreme) - buffer
              : Math.max(s.zoneTop, s.level2.price, s.sweepExtreme) + buffer;
          }
          const risk = bull ? c.close - s.stop : s.stop - c.close;
          s.rewardRisk = risk > 0 ? (bull ? s.target - c.close : c.close - s.target) / risk : 0;
          this.fixedExits(s, c.close);
          s.status = Status.Triggered;
          this.emit("triggered", s, events);
          return;
        }
      }
      if (n - s.bos.index > this.m_settings.maxArmedCandles)
        end(Status.Expired, (s.model === 10 && s.mitigation > 0
          ? (hasPd ? "no test of the previous PD array or sweep of the mitigation" : "no sweep of the mitigation")
          : "no test of the previous PD array") + " within " + toString(this.m_settings.maxArmedCandles) + " candles");
      return;
    }
    // Entry on the first touch of the zone (touchEntry): before the candle
    // closed, so a close through the zone after the touch is the open trade's
    // business (its stop), not an invalidation.
    if (this.m_settings.touchEntry && this.touch(s, c, n, newExtreme, events))
      return;
    // A close through the zone ends it, retest or not.
    if (bull ? c.close < s.zoneBottom : c.close > s.zoneTop) {
      s.status = Status.Invalidated;
      s.note = (bull ? "a candle closed below the " : "a candle closed above the ") + zoneName(s);
      s.outcomeTime = c.openTime;
      this.emit("invalidated", s, events);
      return;
    }
    // The test is a candle that CLOSES inside the latest order block or fair
    // value gap of the setup: its zone, or for Models 3 to 5 also the gap. A
    // candle that only touches it and closes outside is waited past (it is
    // not the test); one that closes through the zone ended it above.
    const hasGap = s.model >= 3 && s.model <= 5 && s.gapTop > s.gapBottom;
    // With wickTest (the website's), the touch is the test wherever the
    // candle closes, short of through the zone (that ended it above).
    const closesIn = this.m_settings.wickTest === true
      || (bull ? c.close <= s.zoneTop : c.close >= s.zoneBottom)
      || (hasGap && c.close >= s.gapBottom && c.close <= s.gapTop);
    const tested = reached && closesIn;
    // Model 3: Level 3 is the leg after the break, a new extreme made after
    // the BOS candle. The area of 1 tested before there is one (the market
    // back at it right after the BOS candle) is not the model's test.
    if (s.model === 3 && tested && !newExtreme && s.level3.index <= s.bos.index) {
      end(Status.Invalidated, "the area of 1 was tested before Level 3 formed (no leg after the BOS)");
      return;
    }
    // Condition 3 (Models 1 to 5): only the first test of the zone counts. A
    // candle that reached it while still making a new extreme was that test
    // (with testAfterLeave, the website's, only once the price had left the zone).
    const upToFive = s.model >= 1 && s.model <= 5;
    if (upToFive && this.m_settings.conditions && reached && newExtreme
        && (this.m_settings.testAfterLeave !== true || this.leftZone(s, n)))
      s.testedOnce = true;
    if (s.level3Confirmed && tested && !newExtreme) {
      if (upToFive && this.m_settings.conditions && s.testedOnce) {
        end(Status.Invalidated, "the market came back to the " + zoneName(s) + " a second time");
        return;
      }
      // Models 7 and 8: the zone is tested only after the inducement formed.
      if ((s.model === 71 || s.model === 72 || s.model === 81 || s.model === 82) && !s.induced) {
        end(Status.Invalidated, "the " + zoneName(s) + " was tested before "
                                + (s.model === 72 || s.model === 82 ? "an order block"
                                   : bull ? "a support" : "a resistance")
                                + " formed above it");
        return;
      }
      s.retest = makePoint(c.openTime, c.close, n);
      s.confirmations = this.confirmationsFor(s, c);
      s.target = level3Target(s);
      // Past the zone and Level 2 (a wick below the zone candle is part of the structure).
      s.stop = plannedStop(s, this.m_settings.stopBufferAtr * this.m_atr, this.m_settings.stopFarEdge === true);
      // Model 1 without a previous PD array: also past the testing candle's
      // own wick (the trader's pictures put the stop beyond the whole retest).
      if (s.model === 1 && !(s.previousTop > s.previousBottom))
        s.stop = bull ? min(s.stop, c.low - this.m_settings.stopBufferAtr * this.m_atr)
                      : max(s.stop, c.high + this.m_settings.stopBufferAtr * this.m_atr);
      const risk = bull ? c.close - s.stop : s.stop - c.close;
      s.rewardRisk = risk > 0 ? (bull ? s.target - c.close : c.close - s.target) / risk : 0;
      this.fixedExits(s, c.close);
      if (this.m_settings.requirePdArray && s.confirmations.length === 0) {
        s.status = Status.Skipped;
        s.note = bull ? "no PD array (FVG, order block, demand) at or below Level 2 confirms the retest"
                      : "no PD array (FVG, order block, supply) at or above Level 2 confirms the retest";
        s.outcomeTime = c.openTime;
        this.emit("skipped", s, events);
        return;
      }
      s.status = Status.Triggered;
      this.emit("triggered", s, events);
      return;
    }
    if (n - s.bos.index > this.m_settings.maxArmedCandles) {
      s.status = Status.Expired;
      s.note = "no retest within " + toString(this.m_settings.maxArmedCandles) + " candles";
      s.outcomeTime = c.openTime;
      this.emit("expired", s, events);
    }
  }

  // The first touch of the zone's near edge (Settings.touchEntry): the trade
  // opens at that price, as a resting order would, or at the candle's open when
  // it opened inside the zone already. The model's own conditions are checked at
  // the touch: Level 3 confirmed and no new extreme, Model 3's leg after the
  // BOS, only the first test (condition 3), Models 7 and 8 the inducement
  // first. The stop sits beyond the zone and Level 2 (the touching candle's own
  // wick is not known yet). False when the candle does not touch the zone.
  private touch(s: Setup, c: Candle, n: number, newExtreme: boolean, events: Event[]): boolean {
    const bull = s.direction === Direction.Bullish;
    const reached = bull ? c.low <= s.zoneTop : c.high >= s.zoneBottom;
    if (!reached || newExtreme || !s.level3Confirmed)
      return false;
    const end = (status: Status, why: string): boolean => {
      s.status = status;
      s.note = why;
      s.outcomeTime = c.openTime;
      s.updated = c.openTime;
      this.emit(statusName(status) as EventKind, s, events);
      return true;
    };
    if (s.model === 3 && s.level3.index <= s.bos.index)
      return end(Status.Invalidated, "the area of 1 was tested before Level 3 formed (no leg after the BOS)");
    const upToFive = s.model >= 1 && s.model <= 5;
    if (upToFive && this.m_settings.conditions && s.testedOnce)
      return end(Status.Invalidated, "the market came back to the " + zoneName(s) + " a second time");
    if ((s.model === 71 || s.model === 72 || s.model === 81 || s.model === 82) && !s.induced)
      return end(Status.Invalidated, "the " + zoneName(s) + " was tested before "
                                     + (s.model === 72 || s.model === 82 ? "an order block"
                                        : bull ? "a support" : "a resistance")
                                     + " formed above it");
    const price = bull ? min(c.open, s.zoneTop) : max(c.open, s.zoneBottom);
    s.retest = makePoint(c.openTime, price, n);
    s.confirmations = this.confirmationsFor(s, c);
    s.target = level3Target(s);
    s.stop = plannedStop(s, this.m_settings.stopBufferAtr * this.m_atr, this.m_settings.stopFarEdge === true);
    if (this.m_settings.requirePdArray && s.confirmations.length === 0)
      return end(Status.Skipped, bull ? "no PD array (FVG, order block, demand) at or below Level 2 confirms the retest"
                                      : "no PD array (FVG, order block, supply) at or above Level 2 confirms the retest");
    this.enter(s, { ...c, open: price }, events); // the entry
    return true;
  }

  // The fixed exits (Settings.fixedStop, fixedTarget), measured from 'entry':
  // the close of the retest for the plan, the next candle's open at the entry.
  private fixedExits(s: Setup, entry: number): void {
    const bull = s.direction === Direction.Bullish;
    if (this.m_settings.fixedStop > 0)
      s.stop = bull ? entry - this.m_settings.fixedStop : entry + this.m_settings.fixedStop;
    if (this.m_settings.fixedTarget > 0)
      s.target = bull ? entry + this.m_settings.fixedTarget : entry - this.m_settings.fixedTarget;
    const risk = bull ? entry - s.stop : s.stop - entry;
    s.rewardRisk = risk > 0 ? (bull ? s.target - entry : entry - s.target) / risk : 0;
  }

  private enter(s: Setup, e: Candle, events: Event[]): void {
    const bull = s.direction === Direction.Bullish;
    s.entry = e.open;
    this.fixedExits(s, s.entry);
    s.entryTime = e.openTime;
    s.updated = e.openTime;
    s.intrabar = false;
    const risk = bull ? s.entry - s.stop : s.stop - s.entry;
    const reward = bull ? s.target - s.entry : s.entry - s.target;
    s.rewardRisk = risk > 0 && reward > 0 ? reward / risk : 0;
    let why = "";
    if (reward <= 0)
      why = "the entry candle opened at or beyond the target (Level 3's body)";
    else if (risk <= 0)
      why = "the entry candle opened beyond the stop";
    // No reward/risk minimum: a setup the rules made is entered whatever its
    // reward/risk (only an entry already beyond the target or the stop,
    // which cannot be a trade, is skipped).
    if (why.length > 0) {
      s.status = Status.Skipped;
      s.note = why;
      s.outcomeTime = e.openTime;
      this.emit("skipped", s, events);
      return;
    }
    // One trade per structure: another model already entered the identical
    // trade (the same entry candle, stop and target) on it.
    for (const o of this.m_setups) {
      if (o !== s && o.direction === s.direction && o.entryTime === s.entryTime && wasEntered(o.status)
          && Math.abs(o.stop - s.stop) < 1e-9 && Math.abs(o.target - s.target) < 1e-9) {
        s.status = Status.Skipped;
        s.note = "the same trade as SBT Model " + modelLabel(o.model) + " (one trade per structure)";
        s.outcomeTime = e.openTime;
        this.emit("skipped", s, events);
        return;
      }
    }
    s.status = Status.Entered;
    s.historical = !this.m_live;
    this.emit("entered", s, events);
    // A closed entry candle happened after the entry: its whole range counts.
    // (C++ Candle::closed defaults to true: a candle without it is closed.)
    if (e.closed !== false)
      this.outcome(s, e, true, events);
  }

  private outcome(s: Setup, c: Candle, _closed: boolean, events: Event[]): void {
    const bull = s.direction === Direction.Bullish;
    // Within one candle the order of high and low is unknown: the stop is
    // assumed to come first.
    const stop = bull ? c.low <= s.stop : c.high >= s.stop;
    const target = bull ? c.high >= s.target : c.low <= s.target;
    if (!stop && !target)
      return;
    s.status = stop ? Status.Stopped : Status.Target;
    s.outcomeTime = c.openTime;
    s.updated = c.openTime;
    this.emit(stop ? "stopped" : "target", s, events);
  }

  private confirmationsFor(s: Setup, r: Candle): PdArray[] {
    const found: PdArray[] = [];
    const bull = s.direction === Direction.Bullish;
    const reach = this.m_settings.pdDistanceAtr * this.m_atr;
    const slack = 0.1 * this.m_atr;
    const n = this.m_count - 1;
    for (const a of this.m_arrays) {
      if (a.bullish !== bull || a.formed >= n || a.broken)
        continue;
      if (a.time === s.zoneTime)
        continue; // the zone's own candle is not an additional confirmation
      if (a.kind === PdKind.FairValueGap && a.filled)
        continue;
      const overlap = a.top >= s.zoneBottom && a.bottom <= s.zoneTop;
      let placed: boolean, reached: boolean;
      if (bull) {
        // At or below Level 2: its top no higher than the zone's, not too far under it.
        placed = a.top <= s.zoneTop + slack && a.top >= s.zoneBottom - reach;
        reached = r.low <= a.top || overlap;
        if (r.close < a.bottom)
          continue; // the retest closed through it
      } else {
        placed = a.bottom >= s.zoneBottom - slack && a.bottom <= s.zoneTop + reach;
        reached = r.high >= a.bottom || overlap;
        if (r.close > a.top)
          continue;
      }
      if (placed && reached)
        found.push({ ...a });
    }
    // Nearest to the zone first; a few are enough.
    stdSort(found, (x, y) => {
      const dx = bull ? s.zoneTop - x.top : x.bottom - s.zoneBottom;
      const dy = bull ? s.zoneTop - y.top : y.bottom - s.zoneBottom;
      return Math.abs(dx) < Math.abs(dy);
    });
    if (found.length > 4)
      found.length = 4;
    return found;
  }

  private detectArrays(): void {
    if (this.m_atrCount < 5 || this.m_atr <= 0)
      return;
    const n = this.m_count - 1;
    const c = this.at(n);
    const add = (a: PdArray): void => {
      for (const o of this.m_arrays) {
        if (o.kind === a.kind && o.bullish === a.bullish && o.index === a.index)
          return;
      }
      a.formed = n;
      this.m_arrays.push(a);
    };
    // Fair value gaps: candle n-1 left a gap between candles n-2 and n.
    if (n - 2 >= this.m_first) {
      const a = this.at(n - 2), mid = this.at(n - 1);
      if (c.low > a.high && c.low - a.high >= this.m_settings.minGapAtr * this.m_atr)
        add(makePd(PdKind.FairValueGap, true, c.low, a.high, mid.openTime, n - 1));
      if (c.high < a.low && a.low - c.high >= this.m_settings.minGapAtr * this.m_atr)
        add(makePd(PdKind.FairValueGap, false, a.low, c.high, mid.openTime, n - 1));
    }
    // A displacement: a large body. Before it, an order block (the last
    // opposite candle) and a demand or supply zone (the small-bodied base).
    const up = bullishCandle(c) && body(c) >= this.m_settings.displacementAtr * this.m_atr;
    const down = bearishCandle(c) && body(c) >= this.m_settings.displacementAtr * this.m_atr;
    if (!up && !down)
      return;
    for (let j = n - 1; j >= n - 3 && j >= this.m_first; --j) {
      const x = this.at(j);
      if (up && bearishCandle(x) && c.close > x.high) {
        add(makePd(PdKind.OrderBlock, true, x.high, x.low, x.openTime, j));
        break;
      }
      if (down && bullishCandle(x) && c.close < x.low) {
        add(makePd(PdKind.OrderBlock, false, x.high, x.low, x.openTime, j));
        break;
      }
    }
    let base = 0;
    let low = 0, high = 0;
    let time = 0;
    let first = n;
    for (let j = n - 1; j >= n - 3 && j >= this.m_first; --j) {
      const x = this.at(j);
      if (body(x) > 0.5 * this.m_atr)
        break;
      const bodyHigh = max(x.open, x.close), bodyLow = min(x.open, x.close);
      if (base === 0) {
        low = up ? x.low : bodyLow;
        high = up ? bodyHigh : x.high;
      } else {
        low = min(low, up ? x.low : bodyLow);
        high = max(high, up ? bodyHigh : x.high);
      }
      ++base;
      time = x.openTime;
      first = j;
    }
    if (base > 0 && high > low)
      add(makePd(PdKind.Zone, up, high, low, time, first));
  }

  private updateArrays(c: Candle): void {
    const n = this.m_count - 1;
    for (const a of this.m_arrays) {
      if (a.formed >= n)
        continue;
      if (a.bullish) {
        a.broken = a.broken || c.close < a.bottom;
        a.touched = a.touched || c.low <= a.top;
        if (a.kind === PdKind.FairValueGap)
          a.filled = a.filled || c.low <= a.bottom;
      } else {
        a.broken = a.broken || c.close > a.top;
        a.touched = a.touched || c.high >= a.bottom;
        if (a.kind === PdKind.FairValueGap)
          a.filled = a.filled || c.high >= a.top;
      }
    }
  }

  private trim(): void {
    const n = this.m_count - 1;
    // PD arrays: the ones that can still matter.
    const kept: PdArray[] = [];
    for (const a of this.m_arrays) {
      const dead = a.broken || (a.kind === PdKind.FairValueGap && a.filled);
      if (!(dead && n - a.formed > 50) && n - a.formed <= kMaxWindow)
        kept.push(a);
    }
    if (kept.length > kMaxArrays)
      kept.splice(0, kept.length - kMaxArrays);
    this.m_arrays = kept;
    // Setups: every open one, and the newest finished ones.
    // (A Model 1 setup held back for a hand-over is still open.)
    const over = (s: Setup) => finished(s.status) && !s.standby;
    let done = 0;
    for (const s of this.m_setups)
      done += over(s) ? 1 : 0;
    const keep = max(0, this.m_settings.keepFinished);
    if (done > keep) {
      let drop = done - keep;
      const next: Setup[] = [];
      for (const s of this.m_setups) {
        if (drop > 0 && over(s)) {
          --drop;
          continue;
        }
        next.push(s);
      }
      this.m_setups = next;
    }
    // Candles: back to the oldest external point or leg still watched, and
    // the Level 3 candle of every open setup, within limits.
    let need = n - kMinWindow;
    for (const p of [this.m_extHigh, this.m_extLow, this.m_legHigh, this.m_legLow]) {
      if (p.index >= 0)
        need = min(need, p.index - this.m_settings.swingStrength - 1);
    }
    for (const s of this.m_setups) {
      if (over(s) || s.level3.index < 0)
        continue;
      need = min(need, s.level3.index);
    }
    need = max(need, n - kMaxWindow);
    if (need > this.m_first) {
      this.m_window.splice(0, need - this.m_first);
      this.m_first = need;
    }
    // An external point older than the window stays the structure; only a
    // setup cannot be drawn from it.
  }
}
