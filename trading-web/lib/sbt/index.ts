// SPDX-License-Identifier: GPL-3.0-or-later
//
// The SBT strategy engine (a line-for-line port of the C++ engine in
// applications/trading/core/sbt.{h,cpp}; parity/run-parity.ts proves they
// agree). Feed closed candles with close() and the forming one with forming().

export {
  Engine,
  directionName,
  finished,
  modelPlace,
  impulseCorrection,
  level3Target,
  modelLabel,
  modelOfLabel,
  pdName,
  plannedStop,
  statusName,
  wasEntered,
  zoneName,
  afterInvalidation,
} from "./engine";
export {
  Direction,
  PdKind,
  Status,
  copySetup,
  defaultSettings,
  makePoint,
  makeSetup,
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
