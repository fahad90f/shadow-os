// SPDX-License-Identifier: GPL-3.0-or-later
//
// The hand-drawn charts of applications/trading/tests/test_sbt.cpp, as data:
// the bullish charts of every SBT model, mirror() (the same chart upside
// down, every price p -> 200 - p), trended() (an earlier structure in front,
// for the shared validation) and the variants the C++ tests draw. Used by
// tests/sbt.test.ts and by the parity scenarios (parity/scenarios.ts).

import { defaultSettings, type Candle, type Settings } from "../../lib/sbt";

export function bar(i: number, o: number, h: number, l: number, c: number): Candle {
  return { openTime: 1_700_000_000_000 + i * 60000, open: o, high: h, low: l, close: c, volume: 100, closed: true };
}

// A candle with no time of its own (the pattern tests read only prices).
export function k(o: number, h: number, l: number, c: number): Candle {
  return bar(0, o, h, l, c);
}

// The same chart upside down: every price p becomes 200 - p.
export function mirror(v: readonly Candle[]): Candle[] {
  return v.map((c) => ({ ...c, open: 200 - c.open, close: 200 - c.close, high: 200 - c.low, low: 200 - c.high }));
}

export function side(v: readonly Candle[], bull: boolean): Candle[] {
  return bull ? v.map((c) => ({ ...c })) : mirror(v);
}

// The forming candle of a test: the candle's open only.
export function formingOf(c: Candle): Candle {
  return { ...c, closed: false, high: c.open, low: c.open, close: c.open };
}

function warmUp(v: Candle[]): void {
  for (let i = 0; i < 20; ++i)
    v.push(i % 2 === 0 ? bar(i, 100.0, 100.6, 99.6, 100.3) : bar(i, 100.3, 100.6, 99.6, 100.0));
}

// The hand-drawn bullish SBT: warm-up whose last three small candles are a
// base, a displacement at 20, Level 1 at 22 (103.5), the lowest bearish
// candle at 25 (zone 100.0..101.4, Level 2 100.0), the BOS at 28, Level 3 at
// 30 (106.5), the retest at 34, entry at the open of 35, the target at 36.
export function bullish(): Candle[] {
  const v: Candle[] = [];
  warmUp(v);
  v.push(bar(20, 100.0, 101.6, 99.9, 101.5)); // a displacement out of the base
  v.push(bar(21, 101.5, 102.4, 101.4, 102.2));
  v.push(bar(22, 102.2, 103.5, 102.0, 103.2)); // Level 1
  v.push(bar(23, 103.2, 103.3, 102.0, 102.2));
  v.push(bar(24, 102.2, 102.4, 101.0, 101.2));
  v.push(bar(25, 101.2, 101.4, 100.0, 100.3)); // the lowest bearish candle: Level 2 and the zone
  v.push(bar(26, 100.3, 101.6, 100.2, 101.5));
  v.push(bar(27, 101.5, 102.8, 101.4, 102.7));
  v.push(bar(28, 102.7, 104.6, 102.6, 104.4)); // BOS
  v.push(bar(29, 104.4, 106.0, 104.2, 105.8));
  v.push(bar(30, 105.8, 106.5, 105.0, 105.2)); // Level 3
  v.push(bar(31, 105.2, 105.6, 104.0, 104.2));
  v.push(bar(32, 104.2, 104.4, 103.0, 103.2));
  v.push(bar(33, 103.2, 103.4, 102.0, 102.2));
  v.push(bar(34, 102.2, 102.3, 101.2, 101.3)); // the retest: closes inside the zone
  v.push(bar(35, 101.3, 103.0, 101.2, 102.9)); // entry at its open
  v.push(bar(36, 102.9, 106.6, 102.8, 106.2)); // Level 3 reached
  return v;
}

// The owner's own SBT Model 1 chart (bullish): Level 1 at 6 (128), Level 2
// and the zone at 10 (78..91), the BOS at 14, Level 3 at 17 (182), the test
// at 24 (closes 88 inside the zone), the BUY at 25's open, the target at 28.
export function ownerBullish(): Candle[] {
  return [
    bar(0, 50, 57, 49, 56),
    bar(1, 56, 63, 55, 62),
    bar(2, 62, 71, 61, 70),
    bar(3, 70, 86, 69, 85),
    bar(4, 85, 101, 70, 100), // overlapping wicks: no gaps under the zone
    bar(5, 100, 112, 85, 110),
    bar(6, 110, 128, 109, 122), // 1
    bar(7, 122, 127, 110, 112),
    bar(8, 112, 113, 98, 100),
    bar(9, 100, 101, 88, 90),
    bar(10, 90, 91, 78, 82), // 2: the lowest bearish candle
    bar(11, 82, 94, 79, 92),
    bar(12, 92, 106, 91, 104),
    bar(13, 104, 118, 103, 116),
    bar(14, 116, 135, 115, 133), // BOS: closes above 128
    bar(15, 133, 152, 132, 150),
    bar(16, 150, 167, 149, 165),
    bar(17, 165, 182, 164, 178), // 3
    bar(18, 178, 181, 168, 172),
    bar(19, 172, 173, 156, 158),
    bar(20, 158, 159, 141, 143),
    bar(21, 143, 144, 126, 128),
    bar(22, 128, 129, 110, 112),
    bar(23, 112, 113, 95, 97),
    bar(24, 97, 98, 85, 88), // the test: into the zone, closes inside it
    bar(25, 88, 100, 87, 98), // BUY at its open
    bar(26, 98, 130, 97, 128),
    bar(27, 128, 160, 127, 158),
    bar(28, 158, 185, 157, 183), // Level 3 reached
  ];
}

// External, not internal: internal swing points at 10 and 20 are never
// Level 1; the external BOS is at 19, Level 3 at 24, the test at 31, the BUY
// at 32's open.
export function internalSwings(): Candle[] {
  return [
    bar(0, 50, 57, 49, 56),
    bar(1, 56, 63, 55, 62),
    bar(2, 62, 71, 61, 70),
    bar(3, 70, 86, 69, 85),
    bar(4, 85, 101, 70, 100),
    bar(5, 100, 112, 85, 110),
    bar(6, 110, 128, 109, 122), // 1 (external high)
    bar(7, 122, 124, 104, 106), // closes below 6's low: 128 is confirmed
    bar(8, 106, 107, 96, 98),
    bar(9, 98, 105, 97, 104),
    bar(10, 104, 112, 103, 110), // internal lower high
    bar(11, 110, 111, 100, 102),
    bar(12, 102, 103, 92, 94),
    bar(13, 94, 95, 86, 88),
    bar(14, 88, 89, 78, 80), // 2: the lowest bearish candle
    bar(15, 80, 92, 79, 90),
    bar(16, 90, 104, 89, 102),
    bar(17, 102, 116, 101, 114), // closes above the internal 112: no setup
    bar(18, 114, 124, 112, 122),
    bar(19, 122, 135, 120, 133), // external BOS: closes above 128
    bar(20, 133, 150, 132, 148), // internal pause in the leg
    bar(21, 148, 150, 143, 145),
    bar(22, 145, 147, 140, 142),
    bar(23, 142, 165, 141, 163), // closes above the internal 150: no setup
    bar(24, 163, 182, 162, 178), // 3
    bar(25, 178, 180, 168, 170),
    bar(26, 170, 171, 155, 158), // closes below 24's low: 182 is confirmed
    bar(27, 158, 159, 140, 142),
    bar(28, 142, 143, 124, 126),
    bar(29, 126, 127, 108, 110),
    bar(30, 110, 111, 94, 96),
    bar(31, 96, 97, 84, 87), // the test: into the zone, closes inside it
    bar(32, 87, 100, 86, 98), // BUY at its open
    bar(33, 98, 130, 97, 128),
    bar(34, 128, 160, 127, 158),
    bar(35, 158, 175, 157, 170),
    bar(36, 170, 185, 169, 181), // Level 3 reached (no close above 182)
  ];
}

// SBT Model 2: Level 1 at 22 (area of 1 103.0..103.5), Level 2 at 25, the
// demand candle at 29, the BOS at 30, Level 3 at 32 (107.0), the test at 36,
// entry at 37's open, the target at 38.
export function model2Bullish(): Candle[] {
  const v: Candle[] = [];
  warmUp(v);
  v.push(bar(20, 100.0, 101.6, 99.9, 101.5));
  v.push(bar(21, 101.5, 102.4, 101.4, 102.2));
  v.push(bar(22, 102.2, 103.5, 102.0, 103.0)); // 1: the area of 1 is 103.0..103.5
  v.push(bar(23, 103.0, 103.3, 102.0, 102.2));
  v.push(bar(24, 102.2, 102.4, 101.0, 101.2));
  v.push(bar(25, 101.2, 101.4, 100.0, 100.3)); // 2
  v.push(bar(26, 100.3, 101.6, 100.2, 101.5));
  v.push(bar(27, 101.5, 102.8, 101.4, 102.7));
  v.push(bar(28, 102.7, 103.4, 102.6, 103.2)); // up to the area of 1, no close above 103.5
  v.push(bar(29, 103.2, 103.3, 102.9, 103.0)); // the demand candle: its body touches the area
  v.push(bar(30, 103.0, 104.8, 102.95, 104.6)); // BOS
  v.push(bar(31, 104.6, 106.0, 104.4, 105.8));
  v.push(bar(32, 105.8, 107.0, 105.6, 106.8)); // 3
  v.push(bar(33, 106.8, 106.9, 105.8, 106.0));
  v.push(bar(34, 106.0, 106.1, 104.8, 105.0));
  v.push(bar(35, 105.0, 105.1, 103.8, 104.0));
  v.push(bar(36, 104.0, 104.1, 103.3, 103.4)); // the test: into the area, closes inside it
  v.push(bar(37, 103.4, 105.0, 103.3, 104.9)); // entry at its open
  v.push(bar(38, 104.9, 107.2, 104.8, 107.0)); // the area of 3 reached
  return v;
}

// SBT Model 3: the BOS at 28 leaves its own gap (27's high 102.8 to 29's low
// 103.2) over the area of 1; Level 3 at 30, the test at 34, entry at 35.
export function model3Bullish(): Candle[] {
  const v: Candle[] = [];
  warmUp(v);
  v.push(bar(20, 100.0, 101.6, 99.9, 101.5));
  v.push(bar(21, 101.5, 102.4, 101.4, 102.2));
  v.push(bar(22, 102.2, 103.5, 102.0, 103.0)); // 1: area of 1 103.0..103.5
  v.push(bar(23, 103.0, 103.3, 102.0, 102.2));
  v.push(bar(24, 102.2, 102.4, 101.0, 101.2));
  v.push(bar(25, 101.2, 101.4, 100.0, 100.3)); // 2
  v.push(bar(26, 100.3, 101.6, 100.2, 101.5));
  v.push(bar(27, 101.5, 102.8, 101.4, 102.7)); // the gap's first candle (high 102.8)
  v.push(bar(28, 102.7, 104.6, 102.6, 104.4)); // BOS
  v.push(bar(29, 104.4, 105.4, 103.2, 105.2)); // the gap's third candle (low 103.2): the setup arms
  v.push(bar(30, 105.2, 106.5, 105.0, 106.2)); // 3
  v.push(bar(31, 106.2, 106.3, 105.2, 105.4));
  v.push(bar(32, 105.4, 105.5, 104.3, 104.5));
  v.push(bar(33, 104.5, 104.6, 103.6, 103.8));
  v.push(bar(34, 103.8, 103.9, 103.2, 103.4)); // the test of the area of 1: closes inside it
  v.push(bar(35, 103.4, 105.0, 103.3, 104.9)); // entry at its open
  v.push(bar(36, 104.9, 106.8, 104.8, 106.6)); // the area of 3 reached
  return v;
}

// SBT Model 4: the MCOB at 25 (zone 100.0..101.4), a gap after it (25's high
// 101.4 to 27's low 101.6), the BOS at 28, Level 3 at 30, the test at 34.
export function model4Bullish(): Candle[] {
  const v = bullish();
  v[22] = bar(22, 102.2, 103.5, 102.0, 103.0); // 1
  v[23] = bar(23, 103.0, 103.3, 102.0, 102.2);
  v[26] = bar(26, 100.3, 101.7, 100.2, 101.6);
  v[27] = bar(27, 101.6, 102.8, 101.6, 102.7); // the gap's third candle (low 101.6)
  return v;
}

// SBT Model 5: the SCOB at 29 (on the area of 1), the BOS at 30, the gap
// after the SCOB complete at 31, Level 3 at 32, the test at 36.
export function model5Bullish(): Candle[] {
  const v = model2Bullish();
  v[36] = bar(36, 104.0, 104.1, 103.1, 103.6); // the test of the SCOB: closes inside the gap after it
  v[37] = bar(37, 103.6, 105.0, 103.5, 104.9); // entry at its open
  return v;
}

// The start the charts of Models 7 to 9 share: Level 1 at 22 (area of 1
// 103.0..103.5), Level 2 at 25 (the area of 2, 100.0..101.4).
// The hand-over (bullish): Level 1 at 22 (103.5), the Level 2 zone at 25
// (100.0..101.4), the MCOB at 27 (101.8..102.5) above it, the BOS at 28
// (close 104.4) and the gap after the MCOB complete at 29 (27's high 102.5
// to 29's low 104.2): Model 1, armed at the BOS, leaves the structure to
// Model 4 when 29 closes and is held back. Level 3 at 30 (106.5), confirmed
// by 31's close under 30's low; 32 comes down, not yet at the MCOB.
export function handOverBullish(): Candle[] {
  const v = bullish().slice(0, 31);
  v[26] = bar(26, 100.3, 102.6, 100.2, 102.4);
  v[27] = bar(27, 102.4, 102.5, 101.8, 101.9); // the MCOB
  v[28] = bar(28, 101.9, 104.6, 101.8, 104.4); // BOS
  v.push(bar(31, 105.2, 105.6, 104.0, 104.2));
  v.push(bar(32, 104.2, 104.4, 103.0, 103.2));
  return v;
}

export function warmUpTo25(): Candle[] {
  const v: Candle[] = [];
  warmUp(v);
  v.push(bar(20, 100.0, 101.6, 99.9, 101.5));
  v.push(bar(21, 101.5, 102.4, 101.4, 102.2));
  v.push(bar(22, 102.2, 103.5, 102.0, 103.0)); // 1
  v.push(bar(23, 103.0, 103.3, 102.0, 102.2));
  v.push(bar(24, 102.2, 102.4, 101.0, 101.2));
  v.push(bar(25, 101.2, 101.4, 100.0, 100.3)); // 2: the area of 2
  return v;
}

// SBT Model 7A: the area of 2 tested again at 28 before the BOS at 30, Level
// 3 at 32, the support at 34 (confirmed by 35), broken by 37, the test at 38.
export function model7aBullish(): Candle[] {
  const v = warmUpTo25();
  v.push(bar(26, 100.3, 101.8, 100.2, 101.7));
  v.push(bar(27, 101.7, 102.2, 101.6, 101.8)); // away from the area of 2
  v.push(bar(28, 101.8, 101.9, 101.0, 101.3)); // back in it: tested before the BOS
  v.push(bar(29, 101.3, 102.8, 101.2, 102.7));
  v.push(bar(30, 102.7, 104.6, 102.6, 104.4)); // BOS
  v.push(bar(31, 104.4, 106.0, 104.2, 105.8));
  v.push(bar(32, 105.8, 106.5, 105.0, 105.2)); // 3
  v.push(bar(33, 105.2, 105.6, 104.0, 104.2));
  v.push(bar(34, 104.2, 104.4, 103.0, 103.2)); // the support's low
  v.push(bar(35, 103.2, 104.8, 103.1, 104.6)); // closes above 34's high: the support
  v.push(bar(36, 104.6, 104.7, 103.4, 103.6));
  v.push(bar(37, 103.6, 103.7, 102.4, 102.6)); // breaks it
  v.push(bar(38, 102.6, 102.7, 101.2, 101.3)); // the test of the area of 2: closes inside it
  v.push(bar(39, 101.3, 103.0, 101.2, 102.9)); // entry at its open
  v.push(bar(40, 102.9, 106.7, 102.8, 106.6)); // the area of 3 reached
  return v;
}

// SBT Model 7A with the support made too early (before the final Level 3).
export function model7aEarlySupport(): Candle[] {
  const v = model7aBullish().slice(0, 31);
  v.push(bar(31, 104.4, 105.2, 104.2, 104.9));
  v.push(bar(32, 104.9, 105.0, 104.5, 104.6)); // a dip
  v.push(bar(33, 104.6, 105.1, 104.5, 105.05)); // closes above 32's high: a support, before Level 3
  v.push(bar(34, 105.05, 106.5, 105.0, 105.2)); // a new high: Level 3
  v.push(bar(35, 105.2, 105.3, 104.0, 104.2)); // the pullback confirms it
  v.push(bar(36, 104.2, 104.3, 103.0, 103.2));
  v.push(bar(37, 103.2, 103.3, 102.4, 102.5));
  v.push(bar(38, 102.5, 102.6, 101.2, 101.6)); // the test of the area of 2
  v.push(bar(39, 101.6, 103.0, 101.5, 102.9));
  return v;
}

// SBT Model 7B: the area of 2 tested at 28, the IDM order block at 30 (taken
// out by 31) before the BOS at 32, Level 3 at 34, the test at 38.
export function model7bBullish(): Candle[] {
  const v = warmUpTo25();
  v.push(bar(26, 100.3, 101.8, 100.2, 101.7));
  v.push(bar(27, 101.7, 102.2, 101.6, 101.8));
  v.push(bar(28, 101.8, 101.9, 101.0, 101.3)); // the area of 2 tested
  v.push(bar(29, 101.3, 102.6, 101.2, 102.5));
  v.push(bar(30, 102.5, 102.6, 101.9, 102.0)); // the IDM order block
  v.push(bar(31, 102.0, 103.0, 101.95, 102.9)); // closes above it
  v.push(bar(32, 102.9, 104.6, 102.8, 104.4)); // BOS
  v.push(bar(33, 104.4, 106.0, 104.2, 105.8));
  v.push(bar(34, 105.8, 106.5, 105.0, 105.2)); // 3
  v.push(bar(35, 105.2, 105.6, 104.0, 104.2));
  v.push(bar(36, 104.2, 104.4, 103.0, 103.2));
  v.push(bar(37, 103.2, 103.4, 102.0, 102.2)); // through the order block
  v.push(bar(38, 102.2, 102.3, 101.2, 101.3)); // the test of the area of 2: closes inside it
  v.push(bar(39, 101.3, 103.0, 101.2, 102.9)); // entry at its open
  v.push(bar(40, 102.9, 106.7, 102.8, 106.6)); // the area of 3 reached
  return v;
}

// The rally of Models 8 and 9: a BOS at 28 that leaves nothing on the area of 1.
export function rallyTo29(): Candle[] {
  const v = warmUpTo25();
  v.push(bar(26, 100.3, 103.3, 100.2, 103.1));
  v.push(bar(27, 103.1, 103.6, 102.8, 103.3));
  v.push(bar(28, 103.3, 104.2, 103.2, 104.0)); // BOS
  v.push(bar(29, 104.0, 105.5, 103.7, 105.3));
  return v;
}

// SBT Model 8A: Level 3 at 30, the support at 32 (confirmed by 33), broken
// by 35, the test of the area of 1 at 36.
export function model8aBullish(): Candle[] {
  const v = rallyTo29();
  v.push(bar(30, 105.3, 106.5, 105.1, 106.2)); // 3
  v.push(bar(31, 106.2, 106.3, 104.9, 105.0));
  v.push(bar(32, 105.0, 105.1, 104.2, 104.4)); // the support's low
  v.push(bar(33, 104.4, 105.4, 104.3, 105.2)); // closes above 32's high: the support
  v.push(bar(34, 105.2, 105.3, 104.5, 104.6));
  v.push(bar(35, 104.6, 104.7, 103.8, 103.9)); // breaks it
  v.push(bar(36, 103.9, 104.0, 103.2, 103.4)); // the test of the area of 1: closes inside it
  v.push(bar(37, 103.4, 105.0, 103.3, 104.9)); // entry at its open
  v.push(bar(38, 104.9, 106.7, 104.8, 106.6)); // the area of 3 reached
  return v;
}

// SBT Model 8B: the IDM order block at 30, taken out by 31's new high, the
// test of the area of 1 at 35.
export function model8bBullish(): Candle[] {
  const v = rallyTo29();
  v.push(bar(30, 105.3, 105.4, 104.6, 104.8)); // the IDM order block
  v.push(bar(31, 104.8, 106.6, 104.7, 106.4)); // a new high closing above it
  v.push(bar(32, 106.4, 106.5, 105.4, 105.6));
  v.push(bar(33, 105.6, 105.7, 104.4, 104.5));
  v.push(bar(34, 104.5, 104.6, 103.9, 104.0));
  v.push(bar(35, 104.0, 104.1, 103.2, 103.4)); // the test of the area of 1: closes inside it
  v.push(bar(36, 103.4, 105.0, 103.3, 104.9)); // entry at its open
  v.push(bar(37, 104.9, 106.8, 104.8, 106.7)); // the area of 3 reached
  return v;
}

// SBT Model 9: Level 3 at 30, a straight pullback, 34 wicks into the next PD
// array (the gap 101.4..102.8) and closes within the area of 1.
export function model9Bullish(): Candle[] {
  const v = rallyTo29();
  v.push(bar(30, 105.3, 107.0, 105.1, 106.6)); // 3
  v.push(bar(31, 106.6, 106.7, 104.9, 105.0));
  v.push(bar(32, 105.0, 105.1, 104.2, 104.4));
  v.push(bar(33, 104.4, 104.5, 103.7, 103.8));
  v.push(bar(34, 103.8, 103.9, 102.6, 103.2)); // into the PD array, closes in the area of 1
  v.push(bar(35, 103.2, 104.8, 103.1, 104.7)); // entry at its open
  v.push(bar(36, 104.7, 107.2, 104.6, 107.1)); // the area of 3 reached
  return v;
}

// SBT Model 10: a gap 101.6..102.3, Level 1 at 24, the area of 2 at 27
// tested again at 30 before the BOS at 32, Level 3 at 34, 39 wicks into the
// gap and closes within the area of 2, entry at 40's open.
export function model10Bullish(): Candle[] {
  const v: Candle[] = [];
  warmUp(v);
  v.push(bar(20, 100.0, 101.6, 99.9, 101.5));
  v.push(bar(21, 101.5, 102.6, 101.4, 102.4));
  v.push(bar(22, 102.4, 103.6, 102.3, 103.4)); // the gap 101.6..102.3
  v.push(bar(23, 103.4, 104.6, 103.3, 104.4));
  v.push(bar(24, 104.4, 105.5, 104.3, 105.0)); // 1
  v.push(bar(25, 104.4, 105.2, 104.0, 104.8)); // (a pause: the correction is 26-27)
  v.push(bar(26, 104.6, 104.7, 103.0, 103.2));
  v.push(bar(27, 103.2, 103.4, 102.6, 102.8)); // 2: the area of 2
  v.push(bar(28, 102.8, 103.9, 102.75, 103.8));
  v.push(bar(29, 103.8, 104.2, 103.5, 104.0)); // away from it
  v.push(bar(30, 104.0, 104.1, 103.0, 103.2)); // back in it: tested before the BOS
  v.push(bar(31, 103.2, 104.8, 103.1, 104.6));
  v.push(bar(32, 104.6, 106.0, 104.5, 105.8)); // BOS
  v.push(bar(33, 105.8, 107.0, 105.7, 106.8));
  v.push(bar(34, 106.8, 107.5, 106.6, 107.2)); // 3
  v.push(bar(35, 107.2, 107.3, 106.2, 106.4));
  v.push(bar(36, 106.4, 106.5, 105.0, 105.2));
  v.push(bar(37, 105.2, 105.3, 104.0, 104.2));
  v.push(bar(38, 104.2, 104.3, 103.6, 103.7));
  v.push(bar(39, 103.7, 103.8, 102.0, 103.0)); // into the gap, closes in the area of 2
  v.push(bar(40, 103.0, 104.6, 102.9, 104.5)); // entry at its open
  v.push(bar(41, 104.5, 107.7, 104.4, 107.6)); // the area of 3 reached
  return v;
}

// An earlier bullish structure in front of a chart (Level 1 98.0, Level 2
// 96.2, the BOS 98.5), rising into the chart's warm-up: the chart's own
// structure then has a higher low.
export function trended(v: readonly Candle[]): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < 6; ++i)
    out.push(i % 2 === 0 ? bar(i, 95.0, 95.6, 94.6, 95.3) : bar(i, 95.3, 95.6, 94.6, 95.0));
  out.push(bar(6, 95.0, 96.6, 94.9, 96.5));
  out.push(bar(7, 96.5, 97.5, 96.4, 97.3));
  out.push(bar(8, 97.3, 98.0, 97.1, 97.6)); // 1
  out.push(bar(9, 97.6, 97.7, 96.8, 97.0)); // the pullback
  out.push(bar(10, 97.0, 97.1, 96.2, 96.4)); // 2
  out.push(bar(11, 96.4, 97.6, 96.3, 97.5)); // the impulse
  out.push(bar(12, 97.5, 98.6, 97.4, 98.5)); // BOS
  out.push(bar(13, 98.5, 99.6, 98.4, 99.5));
  out.push(bar(14, 99.5, 100.6, 99.4, 100.3));
  const shift = out.length;
  for (const c of v)
    out.push({ ...c, openTime: c.openTime + shift * 60000 });
  return out;
}

// ---- settings of the C++ tests ----

// The models' own rules, without the shared validation.
export function all(): Settings {
  // The close rule (the touch tests set it on); each model's own rules side by
  // side (the order of the models has its own tests).
  return { ...defaultSettings(), validation: false, touchEntry: false, modelOrder: false };
}

// Model 1 alone (the other models find setups of their own on the same charts).
export function modelOne(s: Settings = all()): Settings {
  return {
    ...s,
    model2: false, model3: false, model4: false, model5: false,
    model7a: false, model7b: false, model8a: false, model8b: false, model9: false, model10: false,
  };
}

// Only one model on, the shared validation on.
export function only(model: number): Settings {
  return {
    ...defaultSettings(),
    model1: model === 1,
    model2: model === 2,
    model3: model === 3,
    model4: model === 4,
    model5: model === 5,
    model7a: model === 71,
    model7b: model === 72,
    model8a: model === 81,
    model8b: model === 82,
    model9: model === 9,
    model10: model === 10,
  };
}

// 'extra' more candles of the chart's alternating warm-up in front of it.
export function longBase(v: readonly Candle[], extra: number): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < extra; ++i) out.push({ ...v[i % 2], openTime: bar(i, 0, 0, 0, 0).openTime });
  for (const c of v) out.push({ ...c, openTime: c.openTime + extra * 60000 });
  return out;
}

function edit(v: Candle[], changes: [number, number, number, number, number][]): Candle[] {
  for (const [i, o, h, l, c] of changes) {
    const b = bar(i, o, h, l, c);
    if (i < v.length) v[i] = b;
    else v.push(b);
  }
  return v;
}

// The website's pdFirstTest (a mitigated PD array is not traded again): the
// charts of Models 9 and 10 with their previous PD array reached by a candle
// that still makes a new extreme of the leg.
// Model 9: candle 29, the leg's next candle (a new high, 105.5), also wicks
// into the gap 101.4..102.8 (102.7).
export function model9TouchedInLeg(): Candle[] {
  const v = model9Bullish();
  v[29] = bar(29, 104.0, 105.5, 102.7, 105.3);
  return v;
}

// Model 9: Level 3 (107.0) is confirmed at 31; then 32 reaches the gap and
// makes a new high above Level 3 (it closes under 31's high: no order block,
// no inducement).
export function model9TouchedAfterLevel3(): Candle[] {
  const v = model9Bullish();
  v[32] = bar(32, 105.0, 107.4, 102.7, 106.0);
  return v;
}

// Model 10: candle 33, a new high of the leg (107.0), reaches the gap
// 101.6..102.3 (102.2) before 39 goes below the mitigation (103.0) into it
// and closes in the area of 2.
export function model10TouchedInLeg(): Candle[] {
  const v = model10Bullish();
  v[33] = bar(33, 105.8, 107.0, 102.2, 106.8);
  return v;
}

export function pdFirstTestCharts(): { name: string; candles: Candle[] }[] {
  return [
    { name: "model9/touchedInLeg", candles: model9TouchedInLeg() },
    { name: "model9/touchedAfterLevel3", candles: model9TouchedAfterLevel3() },
    { name: "model10/touchedInLeg", candles: model10TouchedInLeg() },
  ];
}

// The website's level3Follows (Level 3 and the target follow a new extreme):
// a chart whose Level 3 (30) is confirmed by candle 'confirmed', and then
// three candles more before the way back to the zone: the first makes a new
// high (107.6) and closes at 106.3 (under 30's high: no new break of
// structure), the other two come back to where the pullback was. The chart's
// own candles follow, and one more that goes above the new high.
function goesOnAfterLevel3(v: readonly Candle[], confirmed: number): Candle[] {
  const p = v[confirmed].close;
  const out = v.slice(0, confirmed + 1);
  const add = (o: number, h: number, l: number, c: number) => out.push(bar(out.length, o, h, l, c));
  add(p, 107.6, p - 0.1, 106.3);
  add(106.3, 106.4, 105.0, 105.1);
  add(105.1, 105.2, p - 0.1, p);
  for (const c of v.slice(confirmed + 1)) add(c.open, c.high, c.low, c.close);
  const last = out[out.length - 1].close;
  add(last, 107.8, last - 0.2, 107.7);
  return out;
}

// The same option, the target's other half: the leg's furthest body is not
// that of the candle with the furthest wick (30, up to 106.5).
// 30 has a long wick and a small body (up to 105.1): 29's body (105.8) is higher.
function longWickAtLevel3(v: Candle[]): Candle[] {
  v[30] = bar(30, 105.1, 106.5, 104.9, 105.0);
  return v;
}

// 31, after Level 3, opens higher (106.2) than 30's body reaches (105.8) and
// makes no new high.
function higherBodyAfterLevel3(v: Candle[]): Candle[] {
  v[31] = bar(31, 106.2, 106.4, 104.0, 104.2);
  return v;
}

// 'body': the candle with the leg's highest body, 'first' what its Level 3 candle's own body gives.
export function level3BodyCharts(): { name: string; model: number; body: number; first: number; target: number; candles: Candle[] }[] {
  return [
    { name: "model1/longWick", model: 1, body: 29, first: 105.1, target: 105.8, candles: longWickAtLevel3(bullish()) },
    { name: "model4/longWick", model: 4, body: 29, first: 105.1, target: 105.8, candles: longWickAtLevel3(model4Bullish()) },
    { name: "model1/higherBody", model: 1, body: 31, first: 105.8, target: 106.2, candles: higherBodyAfterLevel3(bullish()) },
    { name: "model4/higherBody", model: 4, body: 31, first: 105.8, target: 106.2, candles: higherBodyAfterLevel3(model4Bullish()) },
  ];
}

// 'extreme': the candle that makes the new high.
export function level3FollowsCharts(): { name: string; model: number; extreme: number; candles: Candle[] }[] {
  return [
    { name: "model1/goesOn", model: 1, extreme: 32, candles: goesOnAfterLevel3(bullish(), 31) },
    { name: "model3/goesOn", model: 3, extreme: 33, candles: goesOnAfterLevel3(model3Bullish(), 32) },
    { name: "model4/goesOn", model: 4, extreme: 32, candles: goesOnAfterLevel3(model4Bullish(), 31) },
  ];
}

// The website's fiveWaves (the 5 waves rule): five waves down inside the
// bullish structure of bullish() (Level 1 103.5, Level 2 100.0, the BOS at 28).
// The top 106.5 at 29; wave 1 down to 103.9 (31), a turn at 32; wave 2 up to
// 105.9 (33); wave 3 from the close below wave 1 at 35, down to 102.6 (36), a
// turn at 37; wave 4 up to 104.4 (38); the fifth wave closes below wave 3 at
// 40 (102.3): a bearish break with Level 1 102.6 and Level 2 104.4, all of it
// above the bullish structure's Level 2 (100.0). Then Level 3 at 41, the
// Level 2 zone tested at 43, a sell at 44's open and its target at 45.
export function fiveWavesDown(): Candle[] {
  const v = bullish().slice(0, 29);
  v.push(bar(29, 104.4, 106.5, 104.3, 106.2)); // the top
  v.push(bar(30, 106.2, 106.3, 105.0, 105.1));
  v.push(bar(31, 105.1, 105.2, 103.9, 104.0)); // closes below the top candle's low; wave 1's low
  v.push(bar(32, 104.0, 105.6, 103.95, 105.5)); // closes above 31's high: wave 1 ended
  v.push(bar(33, 105.5, 105.9, 105.2, 105.3)); // wave 2's high
  v.push(bar(34, 105.3, 105.4, 104.2, 104.3));
  v.push(bar(35, 104.3, 104.4, 103.2, 103.3)); // closes below wave 1's low: wave 3
  v.push(bar(36, 103.3, 103.4, 102.6, 102.7)); // wave 3's low
  v.push(bar(37, 102.7, 103.8, 102.65, 103.7)); // closes above 36's high: wave 3 ended
  v.push(bar(38, 103.7, 104.4, 103.5, 104.2)); // wave 4's high
  v.push(bar(39, 104.2, 104.3, 103.0, 103.1));
  v.push(bar(40, 103.1, 103.2, 102.2, 102.3)); // closes below wave 3's low: the fifth wave
  v.push(bar(41, 102.3, 102.4, 101.2, 101.4)); // Level 3
  v.push(bar(42, 101.4, 102.6, 101.3, 102.5));
  v.push(bar(43, 102.5, 103.9, 102.4, 103.7)); // back in the Level 2 zone
  v.push(bar(44, 103.7, 103.8, 102.0, 102.1)); // a sell at its open
  v.push(bar(45, 102.1, 102.2, 100.9, 101.0)); // the target
  return v;
}

// Wave 4 goes above wave 2's high (106.0 at 38): no lower high, so wave 3's
// low becomes wave 1 and the count goes on; the fifth wave is the close at 45.
export function fiveWavesWave4Over(): Candle[] {
  const v = fiveWavesDown();
  v[38] = bar(38, 103.7, 106.0, 103.5, 104.2);
  return v;
}

// Wave 2 goes above the top (106.6 at 33): the count starts again from there.
export function fiveWavesNewTop(): Candle[] {
  const v = fiveWavesDown();
  v[33] = bar(33, 105.5, 106.6, 105.2, 105.3);
  return v;
}

// A wick below wave 3's low at 39 is not the fifth wave: only the close at 40 is.
export function fiveWavesWick(): Candle[] {
  const v = fiveWavesDown();
  v[39] = bar(39, 104.2, 104.3, 102.5, 103.1);
  return v;
}

export function fiveWavesCharts(): { name: string; candles: Candle[] }[] {
  return [
    { name: "fiveWaves/down", candles: fiveWavesDown() },
    { name: "fiveWaves/wave4Over", candles: fiveWavesWave4Over() },
    { name: "fiveWaves/newTop", candles: fiveWavesNewTop() },
    { name: "fiveWaves/wick", candles: fiveWavesWick() },
  ];
}

// The model charts with the model they show.
export const MODEL_CHARTS: [number, () => Candle[]][] = [
  [1, bullish], [2, model2Bullish], [3, model3Bullish], [4, model4Bullish], [5, model5Bullish],
  [71, model7aBullish], [72, model7bBullish], [81, model8aBullish], [82, model8bBullish],
  [9, model9Bullish], [10, model10Bullish],
];

// Every chart the C++ tests draw (bullish; mirror() gives the bearish one),
// by name.
export function namedCharts(): { name: string; candles: Candle[] }[] {
  const list: { name: string; candles: Candle[] }[] = [
    { name: "bullish", candles: bullish() },
    { name: "owner", candles: ownerBullish() },
    { name: "internalSwings", candles: internalSwings() },
    { name: "model2", candles: model2Bullish() },
    { name: "model3", candles: model3Bullish() },
    { name: "model4", candles: model4Bullish() },
    { name: "model5", candles: model5Bullish() },
    { name: "model7a", candles: model7aBullish() },
    { name: "model7aEarlySupport", candles: model7aEarlySupport() },
    { name: "model7b", candles: model7bBullish() },
    { name: "model8a", candles: model8aBullish() },
    { name: "model8b", candles: model8bBullish() },
    { name: "model9", candles: model9Bullish() },
    { name: "model10", candles: model10Bullish() },
    // Model 1's variants.
    { name: "bullish/closeThrough", candles: edit(bullish(), [[34, 102.2, 102.3, 99.5, 99.8]]) },
    { name: "bullish/wickBelowCloseInside", candles: edit(bullish(), [[34, 102.2, 102.3, 99.9, 100.5]]) },
    { name: "bullish/earlyRetest", candles: edit(bullish().slice(0, 29), [[29, 104.4, 104.5, 101.3, 101.35]]) },
    { name: "bullish/newHighAndZone", candles: edit(bullish().slice(0, 29), [[29, 104.4, 105.5, 101.3, 101.8]]) },
    { name: "bullish/level2Wick", candles: edit(bullish(), [[26, 100.3, 101.6, 99.7, 101.5]]) },
    { name: "bullish/newerBos", candles: edit(bullish().slice(0, 33), [[33, 103.2, 107.5, 103.1, 107.2]]) },
    { name: "bullish/retestWick", candles: edit(bullish(), [[34, 102.2, 102.3, 99.5, 101.0]]) },
    {
      name: "bullish/closesInsideLater",
      candles: edit(bullish().slice(0, 34), [
        [34, 102.2, 102.3, 101.2, 101.6], [35, 101.6, 101.8, 101.0, 101.2], [36, 101.2, 103.0, 101.1, 102.9],
      ]),
    },
    { name: "bullish/noBosWithoutClose", candles: edit(bullish(), [[28, 102.7, 104.6, 102.6, 103.4]]).slice(0, 29) },
    {
      name: "bullish/expiry",
      candles: (() => {
        const v = bullish().slice(0, 30);
        for (let i = 30; i < 36; ++i) v.push(bar(i, 105.8, 106.2 + i * 0.1, 105.5, 106.0 + i * 0.1));
        return v;
      })(),
    },
    {
      name: "bullish/noBearishAtLevel2",
      candles: edit(bullish(), [[23, 101.9, 103.3, 101.8, 102.2], [24, 100.9, 102.4, 100.8, 101.2], [25, 100.0, 101.4, 99.9, 100.3]]),
    },
    { name: "bullish/secondTest", candles: edit(bullish(), [[29, 104.4, 106.0, 101.3, 105.8]]) },
    {
      name: "bullish/oldAreaOf1",
      candles: edit(bullish().slice(0, 32), [
        [32, 104.2, 104.4, 103.4, 103.6], [33, 103.6, 103.8, 103.1, 103.3], [34, 103.3, 104.8, 103.2, 104.6],
        [35, 104.6, 106.0, 104.5, 105.8], [36, 105.8, 107.4, 105.7, 107.2],
      ]),
    },
    {
      name: "bullish/minCorrection",
      candles: edit(bullish().slice(0, 30), [
        [30, 105.8, 106.5, 105.7, 106.3], [31, 106.3, 106.4, 105.6, 105.65], [32, 105.65, 107.5, 105.6, 107.3],
        [33, 107.3, 107.4, 105.0, 105.2],
      ]),
    },
    { name: "bullish/bosGapOnly", candles: edit(bullish(), [[28, 102.7, 104.6, 101.5, 104.4]]) },
    // The hand-over to Model 1 (Model 4 holds the structure, then is invalidated or trades it).
    { name: "handOver/armed", candles: edit(handOverBullish(), [[33, 103.2, 103.4, 101.5, 101.6], [34, 101.6, 101.7, 101.2, 101.3], [35, 101.3, 103.0, 101.2, 102.9], [36, 102.9, 106.6, 102.8, 106.2]]) },
    { name: "handOver/retestAtOnce", candles: edit(handOverBullish(), [[33, 103.2, 103.4, 101.0, 101.2], [34, 101.2, 103.0, 101.1, 102.9], [35, 102.9, 106.6, 102.8, 106.2]]) },
    { name: "handOver/fourTrades", candles: edit(handOverBullish(), [[33, 103.2, 103.4, 101.3, 102.0], [34, 102.0, 102.1, 101.0, 101.2]]) },
    { name: "handOver/bothThrough", candles: edit(handOverBullish(), [[33, 103.2, 103.4, 99.7, 99.8]]) },
    {
      name: "handOver/heldFromTheBos",
      candles: edit(handOverBullish().slice(0, 28), [
        [28, 101.9, 103.4, 101.8, 103.3], [29, 103.3, 105.0, 102.9, 104.8], [30, 104.8, 106.5, 104.6, 105.2],
        [31, 105.2, 105.6, 104.0, 104.2], [32, 104.2, 104.4, 103.0, 103.2], [33, 103.2, 103.4, 101.5, 101.6],
      ]),
    },
    { name: "handOver/newerBos", candles: edit(handOverBullish(), [[33, 103.2, 107.2, 103.1, 107.0], [34, 107.0, 107.1, 101.5, 101.6]]) },
    {
      name: "handOver/model3",
      candles: edit(model3Bullish().slice(0, 34), [[34, 103.8, 103.9, 102.6, 102.7], [35, 102.7, 102.8, 101.2, 101.3], [36, 101.3, 103.0, 101.2, 102.9]]),
    },
    { name: "bullish/noGapAnywhere", candles: edit(bullish(), [[28, 102.7, 104.6, 101.5, 104.4], [29, 104.4, 106.0, 102.8, 105.8]]) },
    {
      name: "bullish/invalidFormation",
      candles: edit(bullish(), [[26, 100.3, 101.3, 100.2, 101.2], [27, 101.2, 101.5, 100.8, 100.9], [28, 100.9, 104.6, 100.8, 104.4]]),
    },
    {
      name: "bullish/insideBarFormation",
      candles: edit(bullish(), [[26, 100.3, 101.3, 100.2, 101.2], [27, 101.2, 101.6, 101.1, 101.5], [28, 100.9, 104.6, 100.8, 104.4]]),
    },
    { name: "owner/broken", candles: edit(ownerBullish(), [[24, 97, 98, 74, 76]]) },
    // Model 2's.
    { name: "model2/noDemand", candles: edit(model2Bullish(), [[28, 102.7, 102.95, 102.6, 102.9], [29, 102.9, 102.95, 102.5, 102.6]]) },
    { name: "model2/closeThrough", candles: edit(model2Bullish(), [[36, 104.0, 104.1, 102.7, 102.8]]) },
    // Model 3's.
    { name: "model3/noGap", candles: edit(model3Bullish(), [[29, 104.4, 105.4, 102.7, 105.2]]) },
    { name: "model3/closeThrough", candles: edit(model3Bullish(), [[34, 103.8, 103.9, 102.6, 102.7]]) },
    {
      name: "model3/testedBeforeLevel3",
      candles: edit(model3Bullish().slice(0, 29), [
        [29, 104.4, 104.5, 103.2, 104.3], [30, 104.3, 104.4, 103.1, 103.4], [31, 103.4, 105.0, 103.3, 104.9],
      ]),
    },
    {
      name: "model3/newerBos",
      candles: edit(model3Bullish().slice(0, 31), [
        [31, 106.2, 106.3, 105.2, 105.4], [32, 105.4, 105.5, 104.3, 104.5], [33, 104.5, 107.0, 104.4, 106.9],
      ]),
    },
    // Model 4's.
    {
      name: "model4/lastBearish",
      candles: edit(model4Bullish(), [[27, 101.6, 101.7, 101.0, 101.2], [28, 101.2, 104.6, 101.1, 104.4], [29, 104.4, 106.0, 102.0, 105.8]]),
    },
    { name: "model4/earlierGap", candles: edit(model4Bullish(), [[27, 101.9, 102.0, 101.6, 101.7], [29, 104.4, 106.0, 101.9, 105.8]]) },
    { name: "model4/closeThrough", candles: edit(model4Bullish(), [[34, 102.2, 102.3, 99.8, 99.9]]) },
    {
      name: "model4/mitigated",
      candles: edit(model4Bullish().slice(0, 28), [[28, 102.7, 103.0, 101.3, 102.9], [29, 102.9, 104.6, 102.8, 104.4], [30, 104.4, 106.0, 104.2, 105.8]]),
    },
    // Model 5's.
    { name: "model5/underArea", candles: edit(model5Bullish(), [[28, 102.7, 102.95, 102.6, 102.9], [29, 102.9, 102.95, 102.5, 102.6]]) },
    { name: "model5/noGap", candles: edit(model5Bullish(), [[31, 104.6, 106.0, 103.2, 105.8]]) },
    { name: "model5/closeThrough", candles: edit(model5Bullish(), [[36, 104.0, 104.1, 102.7, 102.8]]) },
    // Models 7 to 10's.
    {
      name: "model7a/straightPullback",
      candles: edit(model7aBullish(), [[35, 103.2, 103.3, 102.4, 102.6], [36, 102.6, 102.7, 101.9, 102.0], [37, 102.0, 102.1, 101.6, 101.8]]),
    },
    { name: "model7a/notTested", candles: edit(model7aBullish(), [[28, 101.8, 102.0, 101.5, 101.6], [29, 101.6, 102.8, 101.5, 102.7]]) },
    {
      name: "model9/secondCondition",
      candles: edit(model9Bullish(), [
        [34, 103.8, 103.9, 102.6, 102.9], [35, 102.9, 103.4, 102.7, 103.2], [36, 103.2, 104.8, 103.1, 104.7], [37, 104.7, 107.2, 104.6, 107.1],
      ]),
    },
    { name: "model9/closesBeyond", candles: edit(model9Bullish(), [[34, 103.8, 103.9, 102.6, 103.7]]) },
    { name: "model9/belowPd", candles: edit(model9Bullish(), [[34, 103.8, 103.9, 101.2, 101.3]]) },
    {
      name: "model10/secondCondition",
      candles: edit(model10Bullish(), [
        [39, 103.7, 103.8, 102.0, 102.4], [40, 102.4, 103.2, 102.2, 103.0], [41, 103.0, 104.6, 102.9, 104.5], [42, 104.5, 107.7, 104.4, 107.6],
      ]),
    },
    { name: "model10/belowPd", candles: edit(model10Bullish(), [[39, 103.7, 103.8, 101.0, 101.4]]) },
    { name: "model10/inducement", candles: edit(model10Bullish(), [[37, 105.2, 106.8, 105.1, 106.6], [38, 106.6, 106.7, 103.6, 103.7]]) },
    {
      name: "model10/noPd",
      candles: edit(model10Bullish(), [
        [23, 103.4, 104.6, 102.5, 104.4], [29, 103.8, 104.2, 103.4, 104.0], [30, 104.0, 104.1, 103.5, 103.7], [31, 103.7, 104.8, 103.6, 104.6],
      ]),
    },
  ];
  // Not in the C++ tests (parity coverage): a long flat base under Model 1's
  // chart. With a small 'displacementAtr' every bullish base candle leaves a
  // demand zone (99.6..100.3) on the zone: the retest has dozens of tied
  // confirmations, and std::sort's (unstable) order picks the four kept.
  list.push({ name: "bullish/longBase", candles: longBase(bullish(), 70) });
  list.push({ name: "model4/longBase", candles: longBase(model4Bullish(), 45) });
  // The entry candle gaps beyond
  // the stop or beyond Level 3 (both skip the setup).
  list.push(
    { name: "gap/model1-stop", candles: edit(bullish(), [[35, 99.0, 103.0, 98.9, 102.9]]) },
    { name: "gap/model1-target", candles: edit(bullish(), [[35, 106.8, 107.0, 106.6, 106.9]]) },
    { name: "gap/model9-stop", candles: edit(model9Bullish(), [[35, 100.8, 104.8, 100.7, 104.7]]) },
    { name: "gap/model9-target", candles: edit(model9Bullish(), [[35, 107.3, 107.5, 107.1, 107.4]]) },
    { name: "gap/model10-stop", candles: edit(model10Bullish(), [[40, 101.0, 104.6, 100.9, 104.5]]) },
    { name: "gap/model10-target", candles: edit(model10Bullish(), [[40, 107.8, 108.0, 107.6, 107.9]]) },
    { name: "gap/model8a-stop", candles: edit(model8aBullish(), [[37, 102.0, 105.0, 101.9, 104.9]]) },
    { name: "gap/model7b-target", candles: edit(model7bBullish(), [[39, 106.8, 107.0, 106.6, 106.9]]) },
  );
  // The trended charts (the shared validation passes on them).
  for (const [model, chart] of MODEL_CHARTS)
    list.push({ name: `trended/${model}`, candles: trended(chart()) });
  {
    const v = trended(bullish()).slice(0, 15 + 37);
    const t = (i: number, o: number, h: number, l: number, c: number) => bar(15 + i, o, h, l, c);
    v.push(t(37, 106.2, 106.3, 104.5, 104.7));
    v.push(t(38, 104.7, 105.0, 104.0, 104.9));
    v.push(t(39, 104.9, 105.0, 101.0, 101.2)); // the correction: 39 and 40
    v.push(t(40, 101.2, 101.3, 99.5, 100.4)); // Level 2 99.5, closing above 100.0
    v.push(t(41, 100.4, 103.0, 100.3, 102.9));
    v.push(t(42, 102.9, 105.2, 102.8, 105.1)); // the impulse closes above 105.0
    v.push(t(43, 105.1, 106.8, 105.0, 106.7)); // closes above 106.5: a bullish BOS
    list.push({ name: "trended/notHigherLow", candles: v });
  }
  list.push({ name: "trended/invalidFormation", candles: trended(list.find((x) => x.name === "bullish/invalidFormation")!.candles) });
  list.push({ name: "trended/insideBarFormation", candles: trended(list.find((x) => x.name === "bullish/insideBarFormation")!.candles) });
  return list;
}

// The long random walk of testLongRun (its LCG; the two wick draws taken in
// argument order left to right).
export function longRun(count = 6000): Candle[] {
  let x = 12345 >>> 0;
  const rnd = () => {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    return ((x >>> 8) & 0xffff) / 65535.0;
  };
  let p = 100;
  const v: Candle[] = [];
  for (let i = 0; i < count; ++i) {
    const o = p;
    p += (rnd() - 0.5) * 2.0;
    const c = p;
    const h = Math.max(o, c) + rnd();
    const l = Math.min(o, c) - rnd();
    v.push(bar(i, o, h, l, c));
  }
  return v;
}
