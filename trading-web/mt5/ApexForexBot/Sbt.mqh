// SPDX-License-Identifier: GPL-3.0-or-later
//
// Sbt.mqh: the SBT strategy engine for MetaTrader 5 (the ApexForexBot Expert
// Advisor). A line-for-line MQL5 port of the C++ engine
// (applications/trading/core/sbt.h and sbt.cpp), with the website's one
// extra option, SbtSettings::stopFarEdge (trading-web/lib/sbt/engine.ts).
// Same rules, same order of work, same arithmetic: `npm run parity:mql` in
// trading-web compiles this very file as C++ (parity/mql) and requires the
// same output as the C++ engine, line for line, on thousands of scenarios.
//
// One self-contained include:
//
//   #include "Sbt.mqh"
//   CSbtEngine engine;                 // the default settings
//   SbtSettings settings;              // or your own:
//   settings.touchEntry = false;
//   engine.Init(settings);
//   SbtEvent events[];
//   engine.Close(candle, events);      // every CLOSED candle, oldest first
//   engine.Forming(candle, events);    // the forming candle (optional)
//   // events[]: what happened, in order; engine.setups[]: every setup.
//
// Porting notes (what keeps it identical to the C++):
// - Setups and PD arrays are referred to by their index in the engine's
//   arrays (-1: none), never by pointer; structs are copied field by field.
// - SbtMax / SbtMin are std::max / std::min (a < b ? b : a, b < a ? b : a),
//   not MathMax / MathMin.
// - The confirmations are ordered by SbtStdSort, libstdc++'s std::sort:
//   std::sort is not stable, and its order of ties is the C++ engine's.
// - Every division has a divisor that cannot be 0 (the C++ guards each one).
// - Times are long (ms since the epoch), as the C++ Candle::openTime.
//
// ---- The rules (from sbt.h) ----------------------------------------------
//
// The trader's own strategy, "SBT Model 1" (and Model 2 below), in one engine for both
// directions, unit-tested in C++ (tests/test_sbt.cpp) and ported here unchanged.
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
//     it) without a new high first. Once confirmed it stays where it is: a
//     later new high moves neither Level 3 nor the target.
//  5. Wait for the market to come back to the zone: a closed candle whose
//     low reaches the zone (without making a new high: that candle also
//     confirms Level 3) AND that CLOSES INSIDE it, the latest order block
//     (for Models 3 to 5 also inside its fair value gap); every model waits
//     for that close. A candle that only touches the zone and closes outside
//     it is not the test. If a candle CLOSES below the zone, the setup is
//     invalid.
//  6. PD arrays (fair value gaps, order blocks, demand zones; for a bearish
//     setup supply zones) at or below the zone, unbroken, and reached by the
//     move into the zone, are listed with it. They are not part of the
//     original rules: only with 'requirePdArray' (off by default) must one
//     confirm the retest. The candle that marks the zone never counts as its
//     own confirmation.
//  7. Entry at the OPEN of the next candle; target Level 3's body; the stop below
//     the zone, Level 2 and the testing candle's own wick by a fraction of
//     the ATR. Entered whatever its reward/risk (there is no minimum).
//
// THE STOP OF EVERY MODEL: just below the TOP of the PREVIOUS PD ARRAY
// (bearish: just above its bottom), by the same fraction of the ATR: the
// nearest unbroken PD array of the setup's side beyond its zone (bullish:
// below it), a fair value gap not yet filled; for Models 9 and 10 the PD
// array they wait for. Only without one does a model keep its own stop
// (beyond its zone, as described with each model). Model 10's sweep entry
// (the 3rd condition) keeps its stop below the sweep.
//
// SBT Models 7A and 7B (bullish; bearish mirrors them): the zone is the AREA
// OF 2 (Model 1's zone: the lowest bearish candle at Level 2), and
//  2. that demand was already tested before the BOS (price left it and came
//     back into it);
//  3. 7A: after Level 3 the market creates a SUPPORT above the area of 2 (the
//     pullback's low, confirmed by a candle closing above the high of the
//     candle that made it; one made before the final Level 3 does not
//     count) to induce buyers to buy early; 7B: before the BOS
//     the market created an IDM ORDER BLOCK above the area of 2 (a bearish
//     candle whose high a later candle closed above);
//  4. the market breaks that support (order block) and tests the area of 2;
//     a test before the inducement formed ends the setup;
//  5. the testing candle must not close below the zone;
//  6. entry at the next candle's open; 7. target the area of 3.
// The stop sits below the zone and Level 2, as in Model 1.
//
// SBT Models 8A and 8B (bullish; bearish mirrors them): the zone is the AREA
// OF 1, and
//  2. no PD array is on the area of 1 or overlaps it (no fair value gap,
//     order block or demand zone, and no bearish candle on it between Level 2
//     and the BOS; a gap the BOS candle leaves on it ends the setup);
//  3. 8A: after Level 3 the market creates a SUPPORT above the area of 1 (as
//     in 7A); 8B: after the BOS the market creates an IDM ORDER BLOCK above
//     the area of 1 (a bearish candle in the leg to Level 3, whose high a
//     candle making a new high closed above);
//  4. the market breaks it and tests the area of 1;
//  5. the testing candle must not close below the zone;
//  6. entry at the next candle's open; 7. target the area of 3.
// The stop sits below the area of 1.
//
// SBT Model 9 (bullish; bearish mirrors it): the zone is the area of 1, no PD
// array on it (as in Model 8) and no inducement (neither 8A's support nor
// 8B's order block forms; when one does, the setup ends). The PREVIOUS PD ARRAY
// below the area of 1 (the nearest unbroken one above Level 2) is waited for:
//  1st condition: a candle wicks into it and closes within the area of 1
//     (a close beyond the area's far edge is not within it): entry at the
//     next candle's open;
//  2nd condition: a candle touches it and closes below the area of 1: entry
//     only after a candle closes back in the area of 1, at the next open.
// A close below the PD array ends the setup; the stop sits just below its top
// (bearish: just above its bottom); target the area of 3.
//
// SBT Model 10 (bullish; bearish mirrors it): Model 9 at the AREA OF 2
// (Model 1's zone): a PD array was already tested at the area of 2 (the
// demand there tested before the BOS) or overlaps it, and there is no
// inducement above it (7A's support or an IDM order block in the leg to
// Level 3 ends it). The previous PD array below the area of 2 (the nearest
// unbroken one) is waited for: a wick into it that closes within the area
// of 2 (1st condition), or, after a candle touched it and closed below the
// area of 2, a candle that closes back in it (2nd condition); entry at the
// next candle's open. A close below that PD array ends the setup; the stop
// sits just below its top (bearish: just above its bottom); target the area
// of 3.
//
// THE SHARED VALIDATION ('validation', on by default): the trader's order of
// work. Before any model looks at a structure, one check runs once per break,
// in this order, and every model uses its result; when it fails no model is
// armed on that structure (WAIT, with the step's reason):
//  1. the MOMENTUM SHIFT: the first close beyond the old trend's last lower
//     high (bearish: last higher low), i.e. the first break against the trend
//     (or the first break at all), switches the trend. It is NOT traded; its
//     Level 1 and Level 2 are the shift's high and low (msHigh, msLow);
//  2. the BREAK OF STRUCTURE: the next close beyond Level 1 in the new trend
//     (Level 1 an external point: a high becomes one only when the pullback
//     from it closes below its candle's low AND reaches 'minCorrectionAtr'
//     ATRs, measured with the ATR of when the high was made; smaller dips are
//     not a structure). A newer break, either way, replaces the structure:
//     every model's setup still waiting on an older one ends (Model 10 not by
//     an opposite break, which its 2nd condition allows);
//  3. a valid IMPULSE-CORRECTION at Level 2, ANY ONE of three patterns
//     (bullish; bearish mirrors it):
//       Pattern 1: one correction (bearish) candle, then one impulse candle
//                  closing above its high;
//       Pattern 2: two correction candles in a row, then two impulse
//                  candles, one closing above their highest high;
//       Pattern 3 (inside bar): inside bars are merged into their mother
//                  candle and Pattern 1 or 2 is read on what is left;
//     three or more correction candles in a row: no pattern. With
//     'strictImpulse' off the impulse may take more candles, until one closes
//     beyond the correction no later than the BOS;
//  4. HH and HL (bearish: LL and LH): Level 2 beyond the momentum shift's low
//     and beyond the previous Level 2 of this trend.
// Then each model applies its own rules, unchanged.
//
// When Models 1 to 5 do not apply (the trader's conditions, 'conditions'):
//  1. the PD array is already mitigated: the zone was tested before the BOS
//     (price left it and came back into it; Models 1, 4 and 5);
//  2. there is no PD array: Models 2 to 5 arm only with theirs (the demand
//     candle, the gap, the MCOB, the SCOB), and Model 1's zone is the order
//     block at Level 2 (the lowest bearish candle before the move to the BOS);
//     without one, Models 8A to 10 are the ones that apply;
//  3. the market comes back to the level a second time: only the first test
//     counts (a candle that reached the zone while making a new extreme was
//     the first test);
//  4. the old area of 1 became the new area of 2: the area of 2 overlaps the
//     previous structure's area of 1 on the same side (both demands overlap).
// Such a setup is recorded as invalidated with the reason; Models 7A to 10
// are the ones for these markets.
//
// THE ORDER OF THE MODELS ('modelOrder', on by default; the trader's order):
// one trade at a time on a structure. Every candle the models are read IN
// LINE, 1, 2, 3, 4, 5, 7A, 7B, 8A, 8B, 9 and 10, and the first one whose entry
// comes takes the structure (on the same candle, the first in line).
//  - While a model trades the structure (triggered or entered), every other
//    model on it is held back: it follows the market without trading (a test
//    of its zone meanwhile is gone with it, as for Model 1 behind Model 4).
//  - When that trade is STOPPED OUT, the ones held back carry on at once,
//    armed (triggered when that candle was their test): the next model in
//    line still valid on the structure takes it.
//  - When it reaches its TARGET (or is skipped), the others are closed and
//    the models wait for the market to make a new structure.
//  - A model whose gap completes a candle after the BOS (3, 5) is not armed
//    when another model already traded the structure to its target.
//
// Model numbers: 1 to 5, 71 (7A), 72 (7B), 81 (8A), 82 (8B), 9 and 10.
//
// SBT Model 5 (bullish; bearish mirrors it), on the same 1-2-3 and BOS:
//  3. a FAIR VALUE GAP right after the last bearish candle on the area of 1
//     (the Level 1 candle from its high down to its body; that candle's
//     range touches it), before the BOS (bearish: the last bullish candle on
//     the area of 1, the Level 1 candle from its low up to its body);
//  4. that candle is the SCOB, and its range is the zone;
//  5. wait for the market to test the zone;
//  6. the testing candle must not close below it;
//  7. entry at the next candle's open; 8. target the area of 3.
// The stop sits below the SCOB by Model 1's ATR buffer. When Model 4's MCOB
// is on the area of 1 it is a SCOB: the setup is Model 5's, not both.
//
// SBT Model 4 (bullish; bearish mirrors it), on the same 1-2-3 and BOS:
//  3. a FAIR VALUE GAP after the last bearish candle before the BOS: the
//     first gap of the move after it, up to the BOS candle's own (a candle's
//     high below the low of the candle two later; bearish: after the last
//     bullish candle, a low above the high two later);
//  4. that candle is the MCOB, and its range is the zone;
//  5. wait for the market to test the zone;
//  6. the testing candle must not close below it;
//  7. entry at the next candle's open; 8. target the area of 3.
// The stop sits below the MCOB and Level 2 by Model 1's ATR buffer.
// Model 1 and Model 4 never share a structure: when Model 4 is made, Model
// 1's setup on it is left (recorded with the reason); when Model 1 already
// triggered before Model 4's gap completed, Model 4 is left.
//
// SBT Model 3 (bullish; bearish mirrors it), on the same 1-2-3 and BOS:
//  3. a FAIR VALUE GAP of the move through Level 1 (a gap between the high of
//     a candle and the low of the candle two later, bearish: low and high)
//     overlaps the area of 1; it may be the gap the BOS candle itself leaves,
//     which is complete one candle after the BOS (the setup arms then);
//  4. wait for the market to test the area of 1 (the zone);
//  5. the testing candle must not close below the zone;
//  6. entry at the next candle's open; 7. target the area of 3.
// The stop sits below the zone and the gap by Model 1's ATR buffer.
// Only on the external structure it was found on: Level 3 must be a new
// extreme made after the BOS candle (a test of the area of 1 before it ends
// the setup), and a newer break of structure, either way, replaces the
// structure and ends a setup still waiting for its test.
//
// SBT Model 2 (bullish; bearish mirrors it), on the same 1-2-3 and BOS:
//  1. a proper 1-2-3; 2. a BOS;
//  3. the AREA OF 1 (the Level 1 candle from its high down to its body)
//     overlaps a DEMAND CANDLE: the last bearish candle before the BOS (for a
//     bearish setup a supply candle: the last bullish one);
//  4. the body of that candle touches the area of 1;
//  5. wait for the market to come back and test the area of 1 (the zone);
//  6. the testing candle must not close below the zone;
//  7. entry at the next candle's open; 8. target the area of 3.
// The stop sits below the zone and the demand candle by the same ATR buffer
// as Model 1's (the model's own pictures show no stop).
//
// Only closed candles decide. The forming candle is used for two things: the
// open of the entry candle, and an "intrabar" note that price is in the zone
// (shown, never acted on). Nothing is ever recomputed from later candles: a
// setup that entered stays entered, with its levels as they were.
//
// External structure. After a bullish BOS, Level 2 becomes the external
// (protected) low and the leg up is followed; its top becomes the external
// high only when a candle closes below the low of the candle that made it (a
// valid pullback). Small swings inside the leg or inside the pullback do not
// move either point. A close above the external high is the next bullish BOS
// (Level 1 = that high); a close below the external low is a bearish one
// (Level 1 = that low, Level 2 = the highest point between). The structure
// starts from the first candle's range; the first breaks and valid
// pullbacks put the external points in place.
//
// Work per closed candle is constant (a few candles back, the setups and PD
// arrays still in play), never a rescan of the history.

#ifndef SBT_MQH
#define SBT_MQH

#define SBT_MIN_WINDOW 400   // closed candles kept at least
#define SBT_MAX_WINDOW 3000  // and at most
#define SBT_MAX_ARRAYS 80
#define SBT_ATR_PERIOD 14

//+------------------------------------------------------------------+
//| The types                                                        |
//+------------------------------------------------------------------+

enum ENUM_SBT_DIRECTION
{
   SBT_BULLISH,
   SBT_BEARISH
};

enum ENUM_SBT_STATUS
{
   SBT_ARMED,       // structure and BOS confirmed; waiting for the retest
   SBT_TRIGGERED,   // retest confirmed at a candle close; entry at the next open
   SBT_ENTERED,     // the signal: entry at that open
   SBT_TARGET,      // after entry, Level 3 was reached
   SBT_STOPPED,     // after entry, the stop was reached
   SBT_INVALIDATED, // a structural condition failed (closed through the zone, ...)
   SBT_SKIPPED,     // the rules were met but no trade is possible (the entry opened beyond the target or the stop; no PD array with the PD filter on)
   SBT_EXPIRED      // no retest within the allowed number of candles
};

enum ENUM_SBT_PD
{
   SBT_PD_GAP,      // a fair value gap
   SBT_PD_OB,       // an order block
   SBT_PD_ZONE      // a demand zone (bullish) or a supply zone (bearish)
};

// One candle of a price series. Series are ordered oldest first.
struct SbtCandle
{
   long              openTime;   // ms since the epoch, start of the candle
   double            open;
   double            high;
   double            low;
   double            close;
   double            volume;
   bool              closed;     // false for the candle that is still forming

   void              Assign(const SbtCandle &o)
     {
      openTime = o.openTime;
      open = o.open;
      high = o.high;
      low = o.low;
      close = o.close;
      volume = o.volume;
      closed = o.closed;
     }
                     SbtCandle(void) { openTime = 0; open = 0; high = 0; low = 0; close = 0; volume = 0; closed = true; }
                     SbtCandle(const SbtCandle &o) { Assign(o); }
   void              operator=(const SbtCandle &o) { Assign(o); }
};

struct SbtPdArray
{
   ENUM_SBT_PD       kind;
   bool              bullish;
   double            top;
   double            bottom;
   long              time;      // the candle it belongs to
   int               index;     // position in the engine's candle count (not the window)
   int               formed;    // the candle that completed it (its pattern is known from then on)
   bool              broken;    // a candle closed beyond its far edge
   bool              filled;    // a gap price traded fully through
   bool              touched;   // price came back into it after it formed

   void              Assign(const SbtPdArray &o)
     {
      kind = o.kind;
      bullish = o.bullish;
      top = o.top;
      bottom = o.bottom;
      time = o.time;
      index = o.index;
      formed = o.formed;
      broken = o.broken;
      filled = o.filled;
      touched = o.touched;
     }
                     SbtPdArray(void)
     {
      kind = SBT_PD_GAP;
      bullish = true;
      top = 0;
      bottom = 0;
      time = 0;
      index = 0;
      formed = 0;
      broken = false;
      filled = false;
      touched = false;
     }
                     SbtPdArray(const SbtPdArray &o) { Assign(o); }
   void              operator=(const SbtPdArray &o) { Assign(o); }
};

struct SbtPoint
{
   long              time;
   double            price;
   int               index;

   void              Assign(const SbtPoint &o) { time = o.time; price = o.price; index = o.index; }
                     SbtPoint(void) { time = 0; price = 0; index = -1; }
                     SbtPoint(const SbtPoint &o) { Assign(o); }
   void              operator=(const SbtPoint &o) { Assign(o); }
};

struct SbtSetup
{
   string            id;          // "<prefix>bullish:<time of Level 1>" (Model 2: "<prefix>m2:bullish:..."): one per structure and model
   int               model;       // SBT Model 1 (Level 2 zone), 2 (area of 1 with a demand/supply candle), 3 (area of 1
                                  // with a FVG), 4 (the MCOB: the last opposite candle before the BOS, a FVG after it)
                                  // 5 (the SCOB: the same on the area of 1), 71 (7A), 72 (7B), 81 (8A), 82 (8B), 9 or 10
   // Models 7A, 8A, 8B and 9: what the pullback is watched for (engine indexes).
   int               pullbackIndex; // the pullback's lowest candle so far (bearish: highest), above the zone
   int               obCandidate; // the last opposite candle above the zone, not yet an order block
   bool              induced;     // Models 7 and 8: the inducement formed (Model 9: it ends the setup)
   bool              inducedByOb; // it is an order block (7B, 8B), not a support (7A, 8A)
   SbtPoint          inducement;  // its candle: the support's low (bearish: the resistance's high), or the IDM OB's
   double            inducementTop;
   double            inducementBottom;
   bool              pdTouched;   // Model 9: the previous PD array (gapTop..gapBottom) was reached
   bool              closedOutside; // Model 9: a candle closed below the area of 1 (bearish: above)
   bool              testedOnce;  // Models 1 to 5: the zone was reached once without a retest (condition 3)
   bool              pdMitigated; // Models 9 and 10: the previous PD array was reached by a candle that still made a new extreme (SbtSettings::pdFirstTest)
   bool              waves;       // its break of structure is the fifth wave's: Level 1 is wave 3's extreme, Level 2 wave 4's (SbtSettings::fiveWaves)
   double            gapTop;      // Model 3: the fair value gap that overlaps the area of 1
   double            gapBottom;
   long              gapTime;     // its middle candle
   // The previous PD array, where the stop sits (just below its top; bearish:
   // just above its bottom): Models 9 and 10 the one they wait for; every
   // other model the nearest unbroken one of its side beyond its zone
   // (bullish: below it). previousTop <= previousBottom: none (the stop then
   // stays beyond the zone).
   double            previousTop;
   double            previousBottom;
   long              previousTime;
   string            previousKind; // SbtSettings::stopNearest only: "fvg", "order_block", "demand" ("supply") or "low" ("high", a swing point); "" otherwise
   SbtPoint          demand;      // Model 2: the demand (supply) candle; Model 4: the MCOB; Model 5: the SCOB
                                  // (its time and its low, bearish high)
   double            demandLow;   // Model 2: that candle's range
   double            demandHigh;
   ENUM_SBT_DIRECTION direction;
   SbtPoint          level1;
   SbtPoint          level2;
   SbtPoint          bos;         // the candle that closed beyond Level 1 (its close)
   SbtPoint          level3;
   // The body of the candle that made Level 3: its top (bearish: its bottom),
   // the higher (lower) of its open and close. The target: Level 3's body, not
   // its wick.
   double            level3Body;
   bool              level3Confirmed;
   double            zoneTop;
   double            zoneBottom;
   long              zoneTime;    // the candle that marks the zone
   ENUM_SBT_STATUS   status;
   string            note;        // why it was invalidated, skipped or expired
   SbtPoint          retest;      // the candle that retested the zone (its close)
   bool              intrabar;    // the forming candle is in the zone now (not confirmed)
   double            entry;       // the open of the entry candle
   long              entryTime;
   double            stop;
   double            target;
   double            rewardRisk;  // at the entry (before it: estimated from the retest close)
   bool              historical;  // entered while the history was replayed: never traded
   SbtPdArray        confirmations[]; // the PD arrays that confirmed it
   long              updated;     // time of the candle that last changed it
   long              outcomeTime;
   // The hand-over. When a setup of Models 2 to 5 is invalidated, its
   // structure carries on as Model 1 (the Level 2 zone) if Model 1's own rules
   // still allow it; otherwise the structure is closed. With the order of the
   // models, one held back behind the models ahead of it in line (or behind a
   // trade on the structure) carries on when they are invalidated or the
   // trade is stopped out.
   bool              standby;     // held back (invalidated): Model 1 while Model 4 has its structure, or one
                                  // while a model before it in line has it or another model trades it; it
                                  // follows the market and is armed again when they end (invalidated, stopped)
   int               leftFor;     // held back or closed by the order of the models: the model that has (is
                                  // trading, or traded) its structure; 0 otherwise
   int               shiftedFrom; // armed again after a hand-over: the model whose invalidation (or stop) left
                                  // the structure to it
   bool              shiftedOnStop; // that model's trade was stopped out (not invalidated)
   int               handedTo;    // invalidated (or, with the order of the models, stopped out): the model
                                  // the structure carries on as (Models 2 to 5 invalidated: 1)
   // Model 10's mitigation: the test of the area of 2 before the BOS. When the
   // price sweeps beyond it after Level 3 and a candle closes in the area of 2,
   // Model 10 trades too, without waiting for the previous PD array.
   double            mitigation;  // its lowest low (bearish: highest high); 0: none
   bool              swept;       // the price went beyond it after Level 3
   double            sweepExtreme; // the sweep's lowest low (bearish: highest high) so far

   void              Assign(const SbtSetup &o)
     {
      id = o.id;
      model = o.model;
      pullbackIndex = o.pullbackIndex;
      obCandidate = o.obCandidate;
      induced = o.induced;
      inducedByOb = o.inducedByOb;
      inducement = o.inducement;
      inducementTop = o.inducementTop;
      inducementBottom = o.inducementBottom;
      pdTouched = o.pdTouched;
      closedOutside = o.closedOutside;
      testedOnce = o.testedOnce;
      pdMitigated = o.pdMitigated;
      waves = o.waves;
      gapTop = o.gapTop;
      gapBottom = o.gapBottom;
      gapTime = o.gapTime;
      previousTop = o.previousTop;
      previousBottom = o.previousBottom;
      previousTime = o.previousTime;
      previousKind = o.previousKind;
      demand = o.demand;
      demandLow = o.demandLow;
      demandHigh = o.demandHigh;
      direction = o.direction;
      level1 = o.level1;
      level2 = o.level2;
      bos = o.bos;
      level3 = o.level3;
      level3Body = o.level3Body;
      level3Confirmed = o.level3Confirmed;
      zoneTop = o.zoneTop;
      zoneBottom = o.zoneBottom;
      zoneTime = o.zoneTime;
      status = o.status;
      note = o.note;
      retest = o.retest;
      intrabar = o.intrabar;
      entry = o.entry;
      entryTime = o.entryTime;
      stop = o.stop;
      target = o.target;
      rewardRisk = o.rewardRisk;
      historical = o.historical;
      int count = ArraySize(o.confirmations);
      ArrayResize(confirmations, count);
      for(int i = 0; i < count; ++i)
         confirmations[i] = o.confirmations[i];
      updated = o.updated;
      outcomeTime = o.outcomeTime;
      standby = o.standby;
      leftFor = o.leftFor;
      shiftedFrom = o.shiftedFrom;
      shiftedOnStop = o.shiftedOnStop;
      handedTo = o.handedTo;
      mitigation = o.mitigation;
      swept = o.swept;
      sweepExtreme = o.sweepExtreme;
     }
                     SbtSetup(void)
     {
      id = "";
      model = 1;
      pullbackIndex = -1;
      obCandidate = -1;
      induced = false;
      inducedByOb = false;
      inducementTop = 0;
      inducementBottom = 0;
      pdTouched = false;
      closedOutside = false;
      testedOnce = false;
      pdMitigated = false;
      waves = false;
      gapTop = 0;
      gapBottom = 0;
      gapTime = 0;
      previousTop = 0;
      previousBottom = 0;
      previousTime = 0;
      previousKind = "";
      demandLow = 0;
      demandHigh = 0;
      direction = SBT_BULLISH;
      level3Body = 0;
      level3Confirmed = false;
      zoneTop = 0;
      zoneBottom = 0;
      zoneTime = 0;
      status = SBT_ARMED;
      note = "";
      intrabar = false;
      entry = 0;
      entryTime = 0;
      stop = 0;
      target = 0;
      rewardRisk = 0;
      historical = false;
      updated = 0;
      outcomeTime = 0;
      standby = false;
      leftFor = 0;
      shiftedFrom = 0;
      shiftedOnStop = false;
      handedTo = 0;
      mitigation = 0;
      swept = false;
      sweepExtreme = 0;
     }
                     SbtSetup(const SbtSetup &o) { Assign(o); }
   void              operator=(const SbtSetup &o) { Assign(o); }
};

struct SbtSettings
{
   int               swingStrength;     // candles on each side of a recorded (internal) swing point: context only
   bool              zoneBody;          // zone = low..open of the bearish candle instead of its whole range
   // The website's option (the C++ takes the lowest bearish candle between
   // Level 1 and the BOS, bearish: the highest bullish one, wherever it
   // stands, and ends the zone at that candle's own wick): the Level 2 zone
   // is marked at Level 2: the last opposite candle at or before it, and out
   // to Level 2's own wick. False: the C++ rule.
   bool              zoneAtTwo;
   // The website's option (the C++ takes the last opposite candle before the
   // BOS): the order block of Models 4 (MCOB) and 5 (SCOB) is the lowest
   // bearish candle, for a sell the highest bullish one. False: the C++ rule.
   bool              blockExtreme;
   double            stopBufferAtr;     // the stop beyond the zone, in ATRs
   // The website's option (not in the C++, which keeps the stop just inside
   // the previous PD array's near edge): the stop beyond the far edge of the
   // previous PD array and of the zone. False: the C++ rule.
   bool              stopFarEdge;
   // The website's option, with stopFarEdge (the C++ takes only a PD array
   // that lies wholly beyond the zone): the previous PD array is the nearest
   // structure that reaches beyond the zone: an order block, demand (supply)
   // or fair value gap, also one that overlaps the zone, or a swing low
   // (bearish: high), Level 2 included. False: the C++ rule.
   bool              stopNearest;
   // The website's option (not in the C++, whose area of 1 is the Level 1
   // candle alone, from its extreme to its body): the area of 1 reaches out
   // to the furthest wick beyond Level 1 before the BOS (a sweep beyond
   // Level 1 that did not close beyond it), the whole wick. False: the C++ rule.
   bool              areaFullWick;
   // The website's option (not in the C++, whose test candle closes inside
   // the zone): a candle that reaches the zone is its test wherever it
   // closes, inside it or back on the trade side; a close through the zone
   // still ends the setup. Models 9 and 10: after the previous PD array (or
   // the sweep), the close back may also be beyond the area on the trade
   // side. False: the C++ rule.
   bool              wickTest;
   // The website's option (not in the C++, which counts every touch made
   // with a new extreme): condition 3's first test is a touch after the
   // price has left the zone; the candles of the breaking move are not it.
   bool              testAfterLeave;
   // The website's option (not in the C++, which hands a structure on only
   // after a stop): with the order of the models, when the trade on a
   // structure closes, the next model in line carries on at once: at its
   // target too, and when the account closed it early (CSbtEngine::Release).
   bool              nextAfterClose;
   // The website's option (the C++ hands a structure on after a stop): a
   // trade on a structure that hits its stop (the engine's own, or the
   // account's stop or trailing stop given to CSbtEngine::Release as
   // 'stopped') broke the higher low the zone held (a sell: the lower high),
   // a market structure shift. The structure ends there: no model held back
   // behind the trade carries it on. A target, and Models 2 to 5 invalidated
   // before any trade (to Model 1), hand it on as before.
   bool              stopEndsStructure;
   // The website's option (not in the C++): two candles in a row of the other
   // side, both closing beyond a structure's Level 2 (a buy: two bearish
   // candles closing below its higher low; a sell: two bullish candles
   // closing above its lower high), end every setup still pending on that
   // structure: armed, triggered (no trade yet) or held back, every model. A
   // trade already open keeps its stop and target.
   bool              twoCandleShift;
   // The website's option (not in the C++, which does not look at the previous
   // PD array while the leg after the BOS is still running): only the first
   // test of the previous PD array counts for Models 9 and 10. A candle that
   // reaches it and still makes a new extreme of the leg (a buy: a new high; a
   // sell: a new low) was that test, with no entry: the PD array is mitigated,
   // and the price coming back to it later is not the model's test. Model 9
   // ends there; Model 10 too, unless it can still wait for a sweep of the
   // mitigation (then only its previous PD array is gone). False: the C++ rule
   // (that touch is not counted, a later one is the test).
   bool              pdFirstTest;
   // The website's option (not in the C++, where a confirmed Level 3 stays):
   // while a setup waits for its test, a new extreme of the leg after the BOS
   // (a buy: a new high; a sell: a new low) made after the pullback that
   // confirmed Level 3 is Level 3 from then on. The target is the furthest
   // body of the leg (a buy: the highest open or close since the BOS candle),
   // also when the furthest wick is another candle's. False: Level 3 stays at
   // the first one and the target is its candle's body.
   bool              level3Follows;
   // The website's option (not in the C++, which changes the trend only at a
   // break of the external structure): five waves against the trend, inside
   // its own range, end it. In a bullish structure, from its top: wave 1 down,
   // wave 2 up (not above the top), wave 3 down (a close below wave 1's low),
   // wave 4 up (not above wave 2's high), and the fifth: a candle that closes
   // below wave 3's low. That close is a break of structure: Level 1 is wave
   // 3's low and Level 2 wave 4's high, the structure is bearish from it, and
   // the models trade it (it is not a momentum shift waited past). A bearish
   // structure the other way up. False: the C++ rule.
   bool              fiveWaves;
   bool              model1;            // SBT Model 1: the Level 2 zone
   bool              model2;            // SBT Model 2: the area of 1 with a demand (supply) candle
   bool              model3;            // SBT Model 3: the area of 1 with a fair value gap
   bool              model4;            // SBT Model 4: the MCOB with a fair value gap after it
   bool              model5;            // SBT Model 5: the SCOB (on the area of 1) with a fair value gap after it
   bool              model7a;           // SBT Model 7A: the area of 2 after a support that induces buyers
   bool              model7b;           // SBT Model 7B: the area of 2 after an IDM order block
   bool              model8a;           // SBT Model 8A: the area of 1 (no PD array) after a support
   bool              model8b;           // SBT Model 8B: the area of 1 (no PD array) after an IDM order block
   bool              model9;            // SBT Model 9: the area of 1, no PD array, no inducement, the previous PD array
   bool              model10;           // SBT Model 10: the area of 2, its PD array tested, no inducement, the previous PD array
   bool              conditions;        // the trader's conditions when Models 1 to 5 do not apply
   bool              modelOrder;        // the order of the models: in line, 1 to 10; a stop hands the structure on
   bool              validation;        // the shared structure and impulse-correction validation before every model
   double            minCorrectionAtr;  // a pullback must reach this many ATR from the leg's extreme to make it a Level 1 (0 = any pullback)
   bool              strictImpulse;     // the impulse-correction: 1 + 1 and 2 + 2 candles; false: the impulse may take more candles (until the BOS)
   bool              requirePdArray;    // an extra filter; the original 7 rules have no PD arrays
   bool              touchEntry;        // the entry (Models 1-5, 7A, 7B, 8A, 8B): the first touch of the zone's near edge
                                        // (bullish: its top), at that price; false: a candle that closes inside the zone,
                                        // entry at the next candle's open. Models 9 and 10 keep their own close rule.
   double            pdDistanceAtr;     // how far beyond the zone a PD array may lie, in ATRs
   double            displacementAtr;   // a candle body this large is a displacement
   double            minGapAtr;         // smaller gaps are ignored
   int               maxArmedCandles;   // a setup waits this long for its retest
   // Optional fixed exits, as price distances from the entry (the app sets
   // them from pips, off by default). > 0: every model's stop (target) is
   // this far from its entry; 0: the model's own, the stop beyond its demand
   // (supply) zone and the target Level 3's body.
   double            fixedStop;
   double            fixedTarget;
   int               keepFinished;      // finished setups kept (the history view keeps many)

   void              Assign(const SbtSettings &o)
     {
      swingStrength = o.swingStrength;
      zoneBody = o.zoneBody;
      zoneAtTwo = o.zoneAtTwo;
      blockExtreme = o.blockExtreme;
      stopBufferAtr = o.stopBufferAtr;
      stopFarEdge = o.stopFarEdge;
      stopNearest = o.stopNearest;
      areaFullWick = o.areaFullWick;
      wickTest = o.wickTest;
      testAfterLeave = o.testAfterLeave;
      nextAfterClose = o.nextAfterClose;
      stopEndsStructure = o.stopEndsStructure;
      twoCandleShift = o.twoCandleShift;
      pdFirstTest = o.pdFirstTest;
      level3Follows = o.level3Follows;
      fiveWaves = o.fiveWaves;
      model1 = o.model1;
      model2 = o.model2;
      model3 = o.model3;
      model4 = o.model4;
      model5 = o.model5;
      model7a = o.model7a;
      model7b = o.model7b;
      model8a = o.model8a;
      model8b = o.model8b;
      model9 = o.model9;
      model10 = o.model10;
      conditions = o.conditions;
      modelOrder = o.modelOrder;
      validation = o.validation;
      minCorrectionAtr = o.minCorrectionAtr;
      strictImpulse = o.strictImpulse;
      requirePdArray = o.requirePdArray;
      touchEntry = o.touchEntry;
      pdDistanceAtr = o.pdDistanceAtr;
      displacementAtr = o.displacementAtr;
      minGapAtr = o.minGapAtr;
      maxArmedCandles = o.maxArmedCandles;
      fixedStop = o.fixedStop;
      fixedTarget = o.fixedTarget;
      keepFinished = o.keepFinished;
     }
                     SbtSettings(void)
     {
      swingStrength = 2;
      zoneBody = false;
      zoneAtTwo = false;
      blockExtreme = false;
      stopBufferAtr = 0.25;
      stopFarEdge = false;
      stopNearest = false;
      areaFullWick = false;
      wickTest = false;
      testAfterLeave = false;
      nextAfterClose = false;
      stopEndsStructure = false;
      twoCandleShift = false;
      pdFirstTest = false;
      level3Follows = false;
      fiveWaves = false;
      model1 = true;
      model2 = true;
      model3 = true;
      model4 = true;
      model5 = true;
      model7a = true;
      model7b = true;
      model8a = true;
      model8b = true;
      model9 = true;
      model10 = true;
      conditions = true;
      modelOrder = true;
      validation = true;
      minCorrectionAtr = 1.0;
      strictImpulse = true;
      requirePdArray = false;
      touchEntry = true;
      pdDistanceAtr = 1.5;
      displacementAtr = 1.2;
      minGapAtr = 0.05;
      maxArmedCandles = 200;
      fixedStop = 0;
      fixedTarget = 0;
      keepFinished = 12;
     }
                     SbtSettings(const SbtSettings &o) { Assign(o); }
   void              operator=(const SbtSettings &o) { Assign(o); }
};

struct SbtEvent
{
   string            kind;   // "armed" | "triggered" | "entered" | "target" | "stopped" | "invalidated" | "skipped" | "expired" | "wait"
   SbtSetup          setup;  // as it is after the event
   bool              live;   // false while the history is replayed

   void              Assign(const SbtEvent &o) { kind = o.kind; setup = o.setup; live = o.live; }
                     SbtEvent(void) { kind = ""; live = false; }
                     SbtEvent(const SbtEvent &o) { Assign(o); }
   void              operator=(const SbtEvent &o) { Assign(o); }
};

struct SbtSwing
{
   SbtPoint          point;
   bool              high;

   void              Assign(const SbtSwing &o) { point = o.point; high = o.high; }
                     SbtSwing(void) { high = false; }
                     SbtSwing(const SbtSwing &o) { Assign(o); }
   void              operator=(const SbtSwing &o) { Assign(o); }
};

// The shared validation of one structure, as every model received it.
struct SbtValidation
{
   ENUM_SBT_DIRECTION direction;
   long              time;           // the BOS candle
   long              level1Time;
   bool              passed;         // the models may apply their rules
   int               pattern;        // the impulse-correction pattern that held (1, 2, 3), 0 when none
   bool              trend;          // HH and HL (bearish: LL and LH)
   double            previousLevel2; // the previous structure's Level 2 on this side (0: none)
   bool              momentumShift;  // this break was the momentum shift (the first against the old trend): not traded
   double            msHigh;         // the momentum shift of the trend in force: the broken lower high (bearish: higher low)
   double            msLow;          // and the bottom of the old trend (bearish: its top)
   string            reason;         // why it is WAIT

   void              Assign(const SbtValidation &o)
     {
      direction = o.direction;
      time = o.time;
      level1Time = o.level1Time;
      passed = o.passed;
      pattern = o.pattern;
      trend = o.trend;
      previousLevel2 = o.previousLevel2;
      momentumShift = o.momentumShift;
      msHigh = o.msHigh;
      msLow = o.msLow;
      reason = o.reason;
     }
                     SbtValidation(void)
     {
      direction = SBT_BULLISH;
      time = 0;
      level1Time = 0;
      passed = false;
      pattern = 0;
      trend = false;
      previousLevel2 = 0;
      momentumShift = false;
      msHigh = 0;
      msLow = 0;
      reason = "";
     }
                     SbtValidation(const SbtValidation &o) { Assign(o); }
   void              operator=(const SbtValidation &o) { Assign(o); }
};

// The area of 1 of the last structure on each side (condition 4).
struct SbtArea
{
   double            top;
   double            bottom;
   bool              valid;

   void              Assign(const SbtArea &o) { top = o.top; bottom = o.bottom; valid = o.valid; }
                     SbtArea(void) { top = 0; bottom = 0; valid = false; }
                     SbtArea(const SbtArea &o) { Assign(o); }
   void              operator=(const SbtArea &o) { Assign(o); }
};

// A trade the account closed early (CSbtEngine::Release): the setup, the
// open time of the candle it closed in, and the candle it was applied on
// (0: not yet; -1: the setup was not trading then, nothing to release).
struct SbtRelease
{
   string            id;
   long              time;
   long              at;
   bool              stopped;           // closed at the account's stop or trailing stop

   void              Assign(const SbtRelease &o) { id = o.id; time = o.time; at = o.at; stopped = o.stopped; }
                     SbtRelease(void) { id = ""; time = 0; at = 0; stopped = false; }
                     SbtRelease(const SbtRelease &o) { Assign(o); }
   void              operator=(const SbtRelease &o) { Assign(o); }
};

// One element for SbtStdSort: its key and where it came from.
struct SbtSortItem
{
   double            key;
   int               index;

   void              Assign(const SbtSortItem &o) { key = o.key; index = o.index; }
                     SbtSortItem(void) { key = 0; index = 0; }
                     SbtSortItem(const SbtSortItem &o) { Assign(o); }
   void              operator=(const SbtSortItem &o) { Assign(o); }
};

//+------------------------------------------------------------------+
//| Small helpers                                                    |
//+------------------------------------------------------------------+

// std::max / std::min (not MathMax / MathMin: the order of equal values and
// NaN must be the C++ one).
double SbtMax(double a, double b) { return a < b ? b : a; }
double SbtMin(double a, double b) { return b < a ? b : a; }
int SbtMaxInt(int a, int b) { return a < b ? b : a; }
// The waves (SbtSettings::fiveWaves): a is beyond b with the trend ('up': bullish), or against it.
bool SbtFurther(bool up, double a, double b) { return up ? a > b : a < b; }
bool SbtDeeper(bool up, double a, double b) { return up ? a < b : a > b; }
int SbtMinInt(int a, int b) { return b < a ? b : a; }

bool SbtBullishCandle(const SbtCandle &c) { return c.close > c.open; }
bool SbtBearishCandle(const SbtCandle &c) { return c.close < c.open; }
double SbtBody(const SbtCandle &c) { return MathAbs(c.close - c.open); }

void SbtSetPoint(SbtPoint &p, long time, double price, int index)
  {
   p.time = time;
   p.price = price;
   p.index = index;
  }

// Point(): no point (index -1).
void SbtClearPoint(SbtPoint &p) { SbtSetPoint(p, 0, 0, -1); }

void SbtMakePd(SbtPdArray &a, ENUM_SBT_PD kind, bool bullish, double top, double bottom, long time, int index)
  {
   a.kind = kind;
   a.bullish = bullish;
   a.top = top;
   a.bottom = bottom;
   a.time = time;
   a.index = index;
   a.formed = 0;
   a.broken = false;
   a.filled = false;
   a.touched = false;
  }

void SbtPushSetup(SbtSetup &list[], const SbtSetup &s)
  {
   int size = ArraySize(list);
   ArrayResize(list, size + 1, 16);
   list[size] = s;
  }

void SbtCopySetups(SbtSetup &to[], const SbtSetup &from[])
  {
   int size = ArraySize(from);
   ArrayResize(to, size);
   for(int i = 0; i < size; ++i)
      to[i] = from[i];
  }

void SbtCopyPdArrays(SbtPdArray &to[], const SbtPdArray &from[])
  {
   int size = ArraySize(from);
   ArrayResize(to, size);
   for(int i = 0; i < size; ++i)
      to[i] = from[i];
  }

void SbtCopySwings(SbtSwing &to[], const SbtSwing &from[])
  {
   int size = ArraySize(from);
   ArrayResize(to, size);
   for(int i = 0; i < size; ++i)
      to[i] = from[i];
  }

void SbtCopyReleases(SbtRelease &to[], const SbtRelease &from[])
  {
   int size = ArraySize(from);
   ArrayResize(to, size);
   for(int i = 0; i < size; ++i)
      to[i] = from[i];
  }

void SbtCopyCandles(SbtCandle &to[], const SbtCandle &from[])
  {
   int size = ArraySize(from);
   ArrayResize(to, size);
   for(int i = 0; i < size; ++i)
      to[i] = from[i];
  }

//+------------------------------------------------------------------+
//| The names, the target and the stop                               |
//+------------------------------------------------------------------+

// "bullish" | "bearish"
string SbtDirectionName(ENUM_SBT_DIRECTION d)
  {
   return d == SBT_BULLISH ? "bullish" : "bearish";
  }

string SbtStatusName(ENUM_SBT_STATUS s)
  {
   switch(s)
     {
      case SBT_ARMED: return "armed";
      case SBT_TRIGGERED: return "triggered";
      case SBT_ENTERED: return "entered";
      case SBT_TARGET: return "target";
      case SBT_STOPPED: return "stopped";
      case SBT_INVALIDATED: return "invalidated";
      case SBT_SKIPPED: return "skipped";
      case SBT_EXPIRED: return "expired";
     }
   return "armed";
  }

// A setup that became a trade (entered, then at its target or stop). A
// skipped setup has an entry time but was never entered.
bool SbtWasEntered(ENUM_SBT_STATUS s)
  {
   return s == SBT_ENTERED || s == SBT_TARGET || s == SBT_STOPPED;
  }

// No further change can come.
bool SbtFinished(ENUM_SBT_STATUS s)
  {
   return s == SBT_TARGET || s == SBT_STOPPED || s == SBT_INVALIDATED || s == SBT_SKIPPED || s == SBT_EXPIRED;
  }

// "fvg" | "order_block" | "demand" | "supply"
string SbtPdName(ENUM_SBT_PD kind, bool bullish)
  {
   switch(kind)
     {
      case SBT_PD_GAP: return "fvg";
      case SBT_PD_OB: return "order_block";
      case SBT_PD_ZONE: return bullish ? "demand" : "supply";
     }
   return "fvg";
  }

// The target of a setup: the body of the Level 3 candle (bullish: the higher
// of its open and close; bearish: the lower), not its wick. Level 3 itself,
// the extreme of the leg, stays the wick: the structure is read from it.
double SbtLevel3Target(const SbtSetup &s)
  {
   return s.level3Body > 0 ? s.level3Body : s.level3.price;
  }

// The body edge of 'c' on the side of a leg: its top for a bullish one, its
// bottom for a bearish one.
double SbtBodyEdge(const SbtCandle &c, bool bull)
  {
   return bull ? SbtMax(c.open, c.close) : SbtMin(c.open, c.close);
  }

// The further of two body edges of a leg: the higher (bearish: the lower).
double SbtFurtherBody(const double a, const double b, bool bull)
  {
   return bull ? SbtMax(a, b) : SbtMin(a, b);
  }

// The stop of a setup before its entry: just below the top of its previous
// PD array (bearish: just above its bottom) by 'buffer'; without one, beyond
// its zone and, for Models 1, 4, 7A, 7B and 10, Level 2, for Model 2 the
// demand (supply) candle, by 'buffer'. 'farEdge' (the website's option,
// SbtSettings::stopFarEdge): with a previous PD array, beyond the whole of it
// and the zone instead.
double SbtPlannedStop(const SbtSetup &s, double buffer, bool farEdge = false)
  {
   bool bull = s.direction == SBT_BULLISH;
   // The website's option: beyond the whole previous PD array and the zone,
   // below both bottoms (bearish: above both tops), so the price has to break
   // through all of the PD array to stop the trade.
   if(farEdge && s.previousTop > s.previousBottom)
      return bull ? SbtMin(s.previousBottom, s.zoneBottom) - buffer : SbtMax(s.previousTop, s.zoneTop) + buffer;
   // Every model: just below the previous PD array's top (bearish: just above
   // its bottom), when there is one.
   if(s.previousTop > s.previousBottom)
      return bull ? s.previousTop - buffer : s.previousBottom + buffer;
   // None: beyond the zone.
   if(s.model == 2)
      return bull ? SbtMin(s.zoneBottom, s.demandLow) - buffer : SbtMax(s.zoneTop, s.demandHigh) + buffer;
   if(s.model == 3)
      return bull ? SbtMin(s.zoneBottom, s.gapBottom) - buffer : SbtMax(s.zoneTop, s.gapTop) + buffer;
   if(s.model == 5 || s.model == 81 || s.model == 82)
      return bull ? s.zoneBottom - buffer : s.zoneTop + buffer;
   // Models 4, 7A, 7B, 10 (and 1): beyond the zone and Level 2.
   return bull ? SbtMin(s.zoneBottom, s.level2.price) - buffer : SbtMax(s.zoneTop, s.level2.price) + buffer;
  }

// "Level 2 zone", "area of 1", "area of 2", "MCOB zone" or "SCOB zone".
string SbtZoneName(const SbtSetup &s)
  {
   switch(s.model)
     {
      case 1: return "Level 2 zone";
      case 4: return "MCOB zone";
      case 5: return "SCOB zone";
      case 71:
      case 72:
      case 10: return "area of 2";
     }
   return "area of 1";
  }

//+------------------------------------------------------------------+
//| The impulse-correction                                           |
//+------------------------------------------------------------------+

bool SbtAgainstTrend(const SbtCandle &x, bool bull)
  {
   return bull ? x.close < x.open : x.close > x.open;
  }

// Patterns 1 and 2 on 'c'. The correction is the run of candles against the
// trend at the turn (the turn candle, or the one before it when the turn
// candle itself goes with the trend, and the candles of the same kind next
// to it). The impulse is what follows: it may take any number of candles,
// until one closes beyond the correction's far end (bullish: above its
// highest high), no later than 'last'. A run of 1 candle is Pattern 1, of 2
// Pattern 2; a longer run, or no close beyond it, is neither (0).
int SbtCorrectionImpulse(const SbtCandle &c[], int turn, int last, bool bull, bool strict)
  {
   int size = ArraySize(c);
   if(turn < 0 || turn >= size)
      return 0;
   int s = -1;
   if(SbtAgainstTrend(c[turn], bull))
      s = turn;
   else
      if(turn > 0 && SbtAgainstTrend(c[turn - 1], bull))
         s = turn - 1;
   if(s < 0)
      return 0;
   int e = s;
   while(s > 0 && SbtAgainstTrend(c[s - 1], bull))
      --s;
   while(e + 1 < size && e + 1 <= last && SbtAgainstTrend(c[e + 1], bull))
      ++e;
   int run = e - s + 1;
   if(run > 2)
      return 0;
   double edge = bull ? c[s].high : c[s].low;
   for(int k = s + 1; k <= e; ++k)
      edge = bull ? SbtMax(edge, c[k].high) : SbtMin(edge, c[k].low);
   // The impulse: as many candles as the correction had (1 + 1, 2 + 2), one
   // of them closing beyond the correction, no later than 'last' (the BOS).
   for(int k = e + 1; (!strict || k <= e + run) && k <= last && k < size; ++k)
     {
      if(bull ? c[k].close > edge : c[k].close < edge)
         return run;
     }
   return 0;
  }

// The impulse-correction at a turn (bullish: a low; bearish: a high): 'turn'
// is its index in 'c', 'last' the last candle that may complete the impulse.
// 1, 2 or 3: the first of the three patterns that holds; 0: none (WAIT).
// 'strict': the impulse has as many candles as the correction (1 + 1, 2 + 2);
// otherwise it may take more, until 'last'.
int SbtImpulseCorrection(const SbtCandle &c[], int turn, int last, bool bullish, bool strict = true)
  {
   int size = ArraySize(c);
   if(turn < 0 || turn >= size)
      return 0;
   last = SbtMinInt(last, size - 1);
   int p = SbtCorrectionImpulse(c, turn, last, bullish, strict);
   if(p != 0)
      return p;
   // Pattern 3, the inside bar rule: a candle within the previous candle's
   // range is merged into that mother candle; Pattern 1 or 2 is read on the
   // candles that are left.
   SbtCandle merged[];
   int slot[];
   ArrayResize(slot, size);
   bool inside = false;
   for(int i = 0; i < size; ++i)
     {
      int count = ArraySize(merged);
      if(count > 0 && c[i].high <= merged[count - 1].high && c[i].low >= merged[count - 1].low)
         inside = true;
      else
        {
         ArrayResize(merged, count + 1, 16);
         merged[count] = c[i];
        }
      slot[i] = ArraySize(merged) - 1;
     }
   if(!inside)
      return 0;
   // A negative 'last' (never passed by the engine) has no pattern. (The C++
   // reads before its array there; the website's TypeScript returns 0.)
   if(last < 0)
      return 0;
   return SbtCorrectionImpulse(merged, slot[turn], slot[last], bullish, strict) != 0 ? 3 : 0;
  }

//+------------------------------------------------------------------+
//| The models' names and their order                                |
//+------------------------------------------------------------------+

// The model as the trader names it: "1" to "5", "7A", "7B", "8A", "8B", "9", "10".
string SbtModelLabel(int model)
  {
   switch(model)
     {
      case 71: return "7A";
      case 72: return "7B";
      case 81: return "8A";
      case 82: return "8B";
     }
   return IntegerToString(model);
  }

// The order of the models: a model's place in line, 0 for Model 1 to 10 for
// Model 10 (1, 2, 3, 4, 5, 7A, 7B, 8A, 8B, 9, 10); 11 for any other number.
int SbtModelPlace(int model)
  {
   switch(model)
     {
      case 1: return 0;
      case 2: return 1;
      case 3: return 2;
      case 4: return 3;
      case 5: return 4;
      case 71: return 5;
      case 72: return 6;
      case 81: return 7;
      case 82: return 8;
      case 9: return 9;
      case 10: return 10;
     }
   return 11;
  }

// The model at a place in line (0 to 10); 0 for any other place.
int SbtLineModel(int place)
  {
   switch(place)
     {
      case 0: return 1;
      case 1: return 2;
      case 2: return 3;
      case 3: return 4;
      case 4: return 5;
      case 5: return 71;
      case 6: return 72;
      case 7: return 81;
      case 8: return 82;
      case 9: return 9;
      case 10: return 10;
     }
   return 0;
  }

// The model number of a label ("7A": 71); 0 when there is none.
int SbtModelOfLabel(string label)
  {
   for(int place = 0; place <= 10; ++place)
     {
      int m = SbtLineModel(place);
      if(SbtModelLabel(m) == label)
         return m;
     }
   return 0;
  }

// What follows an invalidated setup, for the log: Models 2 to 5 hand their
// structure to Model 1 when it can take it (SbtSetup::handedTo), a model to the
// next one in line held back behind it; a setup held back says what it waits
// for; every other model is closed and waits for the market to make a new
// structure. Empty after a newer break of structure (its note says so already).
string SbtAfterInvalidation(const SbtSetup &s)
  {
   if(StringFind(s.note, "a newer break of structure") == 0)
      return "";
   if(s.standby && s.leftFor != 0)
      return "Held back while SBT Model " + SbtModelLabel(s.leftFor) + " trades the structure: if its stop is hit, it carries on as SBT Model " + SbtModelLabel(s.model) + "; at its target, it is closed.";
   if(s.model == 1 && s.standby)
      return "Held back: if SBT Model 4 is invalidated, the structure carries on as SBT Model 1.";
   if(s.leftFor != 0)
      return "Closed: the bot waits for the market to make a new structure.";
   if(s.handedTo == 1)
      return "The structure carries on as SBT Model 1 (the Level 2 zone).";
   if(s.handedTo != 0)
      return "The structure carries on as SBT Model " + SbtModelLabel(s.handedTo) + ".";
   if(s.model >= 2 && s.model <= 5)
      return "SBT Model 1 cannot take it over (it is off, already over, or its own rules ended it): closed, the bot waits for the market to make a new structure.";
   return "Closed: the bot waits for the market to make a new structure.";
  }

//+------------------------------------------------------------------+
//| std::sort, as GNU libstdc++ implements it                        |
//+------------------------------------------------------------------+
// The engine orders its PD-array confirmations with std::sort, which is NOT
// stable: equal elements may come out in any order, and libstdc++'s order is
// the one the C++ engine has. This is that algorithm (introsort: median of
// three, unguarded partition, heap sort past the depth limit, then the final
// insertion sort) on items ordered by their key. (The "unguarded" loops have
// a bound check too; it never stops them on keys that are numbers.)

bool SbtLess(const SbtSortItem &a, const SbtSortItem &b) { return a.key < b.key; }

void SbtSwapItems(SbtSortItem &v[], int i, int j)
  {
   SbtSortItem t;
   t = v[i];
   v[i] = v[j];
   v[j] = t;
  }

// std::__lg: floor(log2(n)) for n > 0.
int SbtLg(int n)
  {
   int k = 0;
   while(n > 1)
     {
      n = n / 2;
      ++k;
     }
   return k;
  }

void SbtMoveMedianToFirst(SbtSortItem &v[], int result, int a, int b, int c)
  {
   if(SbtLess(v[a], v[b]))
     {
      if(SbtLess(v[b], v[c]))
         SbtSwapItems(v, result, b);
      else
         if(SbtLess(v[a], v[c]))
            SbtSwapItems(v, result, c);
         else
            SbtSwapItems(v, result, a);
     }
   else
      if(SbtLess(v[a], v[c]))
         SbtSwapItems(v, result, a);
      else
         if(SbtLess(v[b], v[c]))
            SbtSwapItems(v, result, c);
         else
            SbtSwapItems(v, result, b);
  }

int SbtUnguardedPartition(SbtSortItem &v[], int first, int last, int pivot)
  {
   int end = last;
   while(true)
     {
      while(first < end && SbtLess(v[first], v[pivot]))
         ++first;
      --last;
      while(last > pivot && SbtLess(v[pivot], v[last]))
         --last;
      if(!(first < last))
         return first;
      SbtSwapItems(v, first, last);
      ++first;
     }
   return first;
  }

int SbtUnguardedPartitionPivot(SbtSortItem &v[], int first, int last)
  {
   int mid = first + (last - first) / 2;
   SbtMoveMedianToFirst(v, first, first + 1, mid, last - 1);
   return SbtUnguardedPartition(v, first + 1, last, first);
  }

void SbtUnguardedLinearInsert(SbtSortItem &v[], int last)
  {
   SbtSortItem val;
   val = v[last];
   int next = last - 1;
   while(next >= 0 && SbtLess(val, v[next]))
     {
      v[last] = v[next];
      last = next;
      --next;
     }
   v[last] = val;
  }

void SbtInsertionSort(SbtSortItem &v[], int first, int last)
  {
   if(first == last)
      return;
   for(int i = first + 1; i != last; ++i)
     {
      if(SbtLess(v[i], v[first]))
        {
         SbtSortItem val;
         val = v[i];
         for(int k = i; k > first; --k) // std::move_backward(first, i, i + 1)
            v[k] = v[k - 1];
         v[first] = val;
        }
      else
         SbtUnguardedLinearInsert(v, i);
     }
  }

void SbtFinalInsertionSort(SbtSortItem &v[], int first, int last)
  {
   if(last - first > 16) // _S_threshold
     {
      SbtInsertionSort(v, first, first + 16);
      for(int i = first + 16; i != last; ++i)
         SbtUnguardedLinearInsert(v, i);
     }
   else
      SbtInsertionSort(v, first, last);
  }

// std::__adjust_heap, then std::__push_heap.
void SbtAdjustHeap(SbtSortItem &v[], int first, int holeIndex, int len, const SbtSortItem &value)
  {
   int topIndex = holeIndex;
   int secondChild = holeIndex;
   while(secondChild < (len - 1) / 2)
     {
      secondChild = 2 * (secondChild + 1);
      if(SbtLess(v[first + secondChild], v[first + (secondChild - 1)]))
         secondChild--;
      v[first + holeIndex] = v[first + secondChild];
      holeIndex = secondChild;
     }
   if((len % 2) == 0 && secondChild == (len - 2) / 2)
     {
      secondChild = 2 * (secondChild + 1);
      v[first + holeIndex] = v[first + (secondChild - 1)];
      holeIndex = secondChild - 1;
     }
   int parent = (holeIndex - 1) / 2;
   while(holeIndex > topIndex && SbtLess(v[first + parent], value))
     {
      v[first + holeIndex] = v[first + parent];
      holeIndex = parent;
      parent = (holeIndex - 1) / 2;
     }
   v[first + holeIndex] = value;
  }

void SbtMakeHeap(SbtSortItem &v[], int first, int last)
  {
   if(last - first < 2)
      return;
   int len = last - first;
   int parent = (len - 2) / 2;
   while(true)
     {
      SbtSortItem value;
      value = v[first + parent];
      SbtAdjustHeap(v, first, parent, len, value);
      if(parent == 0)
         return;
      parent--;
     }
  }

void SbtPopHeap(SbtSortItem &v[], int first, int last, int result)
  {
   SbtSortItem value;
   value = v[result];
   v[result] = v[first];
   SbtAdjustHeap(v, first, 0, last - first, value);
  }

// std::__partial_sort(first, middle, last): heap select, then sort the heap.
void SbtPartialSort(SbtSortItem &v[], int first, int middle, int last)
  {
   SbtMakeHeap(v, first, middle);
   for(int i = middle; i < last; ++i)
     {
      if(SbtLess(v[i], v[first]))
         SbtPopHeap(v, first, middle, i);
     }
   while(middle - first > 1)
     {
      --middle;
      SbtPopHeap(v, first, middle, middle);
     }
  }

void SbtIntrosortLoop(SbtSortItem &v[], int first, int last, int depthLimit)
  {
   while(last - first > 16)
     {
      if(depthLimit == 0)
        {
         SbtPartialSort(v, first, last, last);
         return;
        }
      --depthLimit;
      int cut = SbtUnguardedPartitionPivot(v, first, last);
      SbtIntrosortLoop(v, cut, last, depthLimit);
      last = cut;
     }
  }

// Sorts 'v' by key, ascending, in libstdc++'s std::sort order.
void SbtStdSort(SbtSortItem &v[])
  {
   int n = ArraySize(v);
   if(n == 0)
      return;
   SbtIntrosortLoop(v, 0, n, SbtLg(n) * 2);
   SbtFinalInsertionSort(v, 0, n);
  }

//+------------------------------------------------------------------+
//| More helpers of the engine                                       |
//+------------------------------------------------------------------+

// A candle is on the area of 1 when its range touches it.
bool SbtOnArea(const SbtCandle &x, double top, double bottom)
  {
   return x.high >= bottom && x.low <= top;
  }

// One of the trader's conditions says the model does not apply: recorded as
// invalidated with the reason (the first reason found).
void SbtNotApplied(SbtSetup &m, string why)
  {
   if(why != "" && m.status != SBT_INVALIDATED)
     {
      m.status = SBT_INVALIDATED;
      m.note = why;
     }
  }

// A finished setup the engine may drop (one held back is still open).
bool SbtOver(const SbtSetup &s)
  {
   return SbtFinished(s.status) && !s.standby;
  }

// The hand-over's ranks: the model that ended a held setup's claim (one that
// traded before one skipped as the same trade, before one that ran out of
// time), and the model still ahead of it (one trading before one armed,
// before one held back).
int SbtRank(const SbtSetup &x)
  {
   return x.status == SBT_TRIGGERED || SbtWasEntered(x.status) ? 3 : (x.status == SBT_SKIPPED ? 2 : 1);
  }

int SbtRankAhead(const SbtSetup &x)
  {
   return x.status == SBT_TRIGGERED || x.status == SBT_ENTERED ? 3 : (x.status == SBT_ARMED ? 2 : 1);
  }

//+------------------------------------------------------------------+
//| The engine                                                       |
//+------------------------------------------------------------------+
class CSbtEngine
  {
private:
   SbtSettings       m_settings;
   SbtCandle         m_window[];      // the newest closed candles
   int               m_first;         // engine index of m_window[0]
   int               m_count;         // closed candles seen
   double            m_atr;
   int               m_atrCount;
   SbtPoint          m_extHigh;       // external high not yet broken
   SbtPoint          m_extLow;        // external low not yet broken
   SbtPoint          m_legHigh;       // the leg up after a bullish break, until its pullback
   SbtPoint          m_legLow;        // the leg down after a bearish break
   double            m_legHighAtr;    // the ATR when m_legHigh was made (the 1-ATR pullback is measured with it)
   double            m_legLowAtr;
   int               m_trend;         // the trend in force: 1 bullish, -1 bearish, 0 none yet (no momentum shift)
   double            m_msHigh;        // that trend's momentum shift (see SbtValidation)
   double            m_msLow;
   double            m_legHighDip;    // the deepest pullback from m_legHigh so far
   double            m_legLowDip;     // the highest bounce from m_legLow so far
   bool              m_legHighBroke;  // a close went below the low of m_legHigh's candle
   bool              m_legLowBroke;   // a close went above the high of m_legLow's candle
   // False for the first candle's range the structure starts from: a break
   // of it starts the structure but is not a setup.
   bool              m_extHighReal;
   bool              m_extLowReal;
   // Model 3 structures whose gap may be the BOS candle's own: checked when
   // the next candle closes.
   SbtSetup          m_waitingGap[];
   SbtSetup          m_heldTests[];   // this candle: setups held back whose zone it tested (see Follow())
   SbtRelease        m_released[];    // trades the account closed early (Release())
   // The area of 1 of the last structure on each side (condition 4).
   SbtArea           m_previousOneBull;
   SbtArea           m_previousOneBear;
   // The shared validation: the previous structure's Level 2 on each side
   // (for HL / LH), and the newest result.
   SbtPoint          m_previousTwoBull;
   SbtPoint          m_previousTwoBear;
   SbtValidation     m_validation;
   // The website's option (SbtSettings::fiveWaves): the count of the waves
   // against the trend (CountWaves), and the newest five-wave break.
   int               m_waveSide;      // the trend the count runs against (m_trend when it began); 0: no count yet
   int               m_waveStage;     // 0: wave 1 runs; 1: wave 2; 3: wave 3 (it broke wave 1); 4: wave 4
   SbtPoint          m_waveOrigin;    // the trend's extreme the count starts from
   double            m_waveOriginEdge; // the other side of its candle: a close beyond it makes the extreme a turn
   bool              m_waveTurned;    // that close came
   SbtPoint          m_waveRun;       // the extreme of the wave that runs now
   double            m_waveRunEdge;   // the other side of its candle: a close beyond it ends the wave there
   SbtPoint          m_waveBack;      // the other extreme of the candles after it: where the next wave runs from
   double            m_waveBackEdge;  // the other side of that candle
   SbtPoint          m_wave1;
   SbtPoint          m_wave2;
   SbtPoint          m_wave3;
   bool              m_waveShiftFound; // a five-wave break was made
   ENUM_SBT_DIRECTION m_waveShiftDirection; // the new structure's
   SbtPoint          m_waveShiftOrigin; // the old trend's extreme
   SbtPoint          m_waveShift1;
   SbtPoint          m_waveShift2;
   SbtPoint          m_waveShift3;    // Level 1 of the break
   SbtPoint          m_waveShift4;    // Level 2
   SbtPoint          m_waveShiftBos;  // the fifth wave's candle (its close)
   bool              m_bosNow;        // this candle broke a structure (CheckBos)
   long              m_formingTime;   // the forming candle last seen
   bool              m_live;
   string            m_prefix;

public:
   // Read them directly; the engine changes them only in Close and Forming.
   SbtSetup          setups[];   // oldest first
   SbtPdArray        arrays[];   // the PD arrays still in play
   SbtSwing          swings[];   // the internal swing points (context only)

                     CSbtEngine(void);
   // A new engine with these settings (as the C++ constructor).
   void              Init(const SbtSettings &settings);
   // Back to a new engine with the same settings and live flag (the id prefix
   // is not kept, as in the C++).
   void              Reset(void);
   // While false, events are history: an entry made then is "historical".
   void              SetLive(bool live) { m_live = live; }
   // The website's option (SbtSettings::nextAfterClose): the trade of setup
   // 'id' was closed on the account (its trailing stop, by hand) in the
   // candle that opened at 'time'. From that candle's close the setup no
   // longer holds its structure, and the next model in line carries on
   // (HandOver). Given once; ignored without the option or for a setup not
   // trading then. 'stopped': closed at its stop or trailing stop
   // (SbtSettings::stopEndsStructure: that ends the structure).
   void              Release(string id, long time, bool stopped = false);
   // Put in front of every setup id ("BTCUSDT:15m:"), so ids are unique
   // across markets and the same setup read again has the same id.
   void              SetIdPrefix(string prefix) { m_prefix = prefix; }
   bool              Live(void) { return m_live; }
   // The next closed candle, in order. A candle not newer than the last one
   // is ignored (no events). 'events' is emptied first.
   void              Close(const SbtCandle &candle, SbtEvent &events[]);
   // The forming candle (newer than the last closed one): the entry of a
   // triggered setup at its open, the intrabar note, targets and stops.
   void              Forming(const SbtCandle &candle, SbtEvent &events[]);
   // The structure being watched for a BOS: the external high (bullish) or
   // low (bearish); index -1 while a leg is still running (no pullback yet).
   void              Candidate(ENUM_SBT_DIRECTION d, SbtPoint &result);
   // The leg after the last break, until a valid pullback confirms its end
   // as the new external point; index -1 when there is none.
   void              Leg(ENUM_SBT_DIRECTION d, SbtPoint &result);
   double            Atr(void) { return m_atr; }
   int               ClosedCount(void) { return m_count; }
   // The shared validation of the newest structure (time 0 before the first).
   void              GetValidation(SbtValidation &result) { result = m_validation; }
   // The website's option (SbtSettings::fiveWaves): the count of the waves
   // against the trend as it stands ('trend': 1 bullish, the waves run down
   // from its top; -1 bearish; 0 none yet. 'stage': 0 wave 1 runs, 1 wave 2,
   // 3 wave 3, 4 wave 4; a wave not there yet has index -1), and the newest
   // five-wave break (false: none yet; wave 3 is its Level 1, wave 4 its Level 2).
   void              GetWaves(int &trend, int &stage, SbtPoint &origin, SbtPoint &wave1, SbtPoint &wave2, SbtPoint &wave3, SbtPoint &running);
   bool              GetWaveShift(ENUM_SBT_DIRECTION &direction, SbtPoint &origin, SbtPoint &wave1, SbtPoint &wave2, SbtPoint &wave3, SbtPoint &wave4, SbtPoint &bos);
   long              LastTime(void);
   void              GetSettings(SbtSettings &result) { result = m_settings; }
   // Makes this engine an exact copy of 'o' (every member): from then on it
   // behaves as 'o' would. (The website reads the forming candle on a copy.)
   void              CopyFrom(const CSbtEngine &o);

private:
   bool              InWindow(int index);
   void              AreaOfOne(int one, int bos, bool bull, SbtArea &result);
   bool              LeftZone(SbtSetup &s, int n);
   void              CountWaves(const SbtCandle &c);
   void              WaveRunHere(const SbtCandle &c, int n, bool up, bool withTrend);
   void              WaveNoteBack(const SbtCandle &c, int n, bool up, bool withTrend);
   void              WaveNext(void);
   void              ApplyReleases(const SbtCandle &c);
   long              ReleasedAt(int index);
   bool              Released(int index);
   bool              ReleasedByStop(int index);
   void              UpdateAtr(const SbtCandle &c);
   void              ConfirmSwing(void);
   void              UpdateLegs(const SbtCandle &c);
   void              DetectArrays(void);
   void              AddArray(SbtPdArray &a, int n);
   void              UpdateArrays(const SbtCandle &c);
   void              CheckBos(const SbtCandle &c, SbtEvent &events[]);
   bool              Known(string id);
   bool              Mitigated(int zoneIndex, double top, double bottom, int n, bool bull);
   void              Arm(const SbtSetup &setup, SbtEvent &events[]);
   void              Add(const SbtSetup &setup, SbtEvent &events[]);
   void              MarkZone(const SbtCandle &zc, bool bull, double &zTop, double &zBottom);
   void              MarkPrevious(SbtSetup &s);
   void              MarkNearest(SbtSetup &s);
   void              ConsiderStop(SbtSetup &s, double edge, double top, double bottom, long time, int index, string kind);
   void              ConsiderSwing(SbtSetup &s, double edge, const SbtPoint &p);
   bool              ArmModel3(const SbtSetup &setup, int from, int to, SbtEvent &events[]);
   bool              ArmModel4(const SbtSetup &setup, int from, int to, SbtEvent &events[]);
   // 'self': the setup's index in setups[], or -1 for a copy (Follow()).
   void              Advance(SbtSetup &s, int self, const SbtCandle &c, SbtEvent &events[]);
   void              EndSetup(SbtSetup &s, const SbtCandle &c, ENUM_SBT_STATUS status, string why, SbtEvent &events[]);
   void              Follow(SbtSetup &s, const SbtCandle &c);
   bool              Touch(SbtSetup &s, int self, const SbtCandle &c, int n, bool newExtreme, SbtEvent &events[]);
   void              Order(const SbtCandle &c, SbtEvent &events[]);
   // The order of the models: the setups' indices in line (1 to 10), or as
   // they are without the order.
   void              InLine(int &line[]);
   // Another model's trade on the setup's structure (triggered or entered); -1: none.
   int               TradeOn(int self);
   // Held back while 'by' trades the structure, or closed when 'by' traded it.
   void              HoldBack(SbtSetup &s, const SbtSetup &by, bool closed, const SbtCandle &c, SbtEvent &events[]);
   int               ModelOne(const SbtSetup &m);
   void              HandOver(const SbtCandle &c, SbtEvent &events[]);
   void              TwoCandleShift(const SbtCandle &c, int n, SbtEvent &events[]);
   void              FixedExits(SbtSetup &s, double entry);
   void              Enter(SbtSetup &s, int self, const SbtCandle &e, SbtEvent &events[]);
   void              Outcome(SbtSetup &s, const SbtCandle &c, bool closed, SbtEvent &events[]);
   void              ConfirmationsFor(SbtSetup &s, const SbtCandle &r);
   void              Emit(string kind, const SbtSetup &s, SbtEvent &events[]);
   void              Trim(void);
  };

CSbtEngine::CSbtEngine(void)
  {
   SbtSettings defaults;
   Init(defaults);
  }

void CSbtEngine::Init(const SbtSettings &settings)
  {
   m_settings = settings;
   // std::clamp(swingStrength, 1, 10)
   if(m_settings.swingStrength < 1)
      m_settings.swingStrength = 1;
   else
      if(10 < m_settings.swingStrength)
         m_settings.swingStrength = 10;
   ArrayFree(m_window);
   m_first = 0;
   m_count = 0;
   m_atr = 0;
   m_atrCount = 0;
   ArrayFree(swings);
   SbtClearPoint(m_extHigh);
   SbtClearPoint(m_extLow);
   SbtClearPoint(m_legHigh);
   SbtClearPoint(m_legLow);
   m_legHighAtr = 0;
   m_legLowAtr = 0;
   m_trend = 0;
   m_msHigh = 0;
   m_msLow = 0;
   m_legHighDip = 0;
   m_legLowDip = 0;
   m_legHighBroke = false;
   m_legLowBroke = false;
   m_extHighReal = false;
   m_extLowReal = false;
   ArrayFree(setups);
   ArrayFree(m_waitingGap);
   ArrayFree(m_heldTests);
   ArrayFree(m_released);
   SbtArea noArea;
   m_previousOneBull = noArea;
   m_previousOneBear = noArea;
   SbtClearPoint(m_previousTwoBull);
   SbtClearPoint(m_previousTwoBear);
   SbtValidation noValidation;
   m_validation = noValidation;
   m_waveSide = 0;
   m_waveStage = 0;
   SbtClearPoint(m_waveOrigin);
   m_waveOriginEdge = 0;
   m_waveTurned = false;
   SbtClearPoint(m_waveRun);
   m_waveRunEdge = 0;
   SbtClearPoint(m_waveBack);
   m_waveBackEdge = 0;
   SbtClearPoint(m_wave1);
   SbtClearPoint(m_wave2);
   SbtClearPoint(m_wave3);
   m_waveShiftFound = false;
   m_waveShiftDirection = SBT_BULLISH;
   SbtClearPoint(m_waveShiftOrigin);
   SbtClearPoint(m_waveShift1);
   SbtClearPoint(m_waveShift2);
   SbtClearPoint(m_waveShift3);
   SbtClearPoint(m_waveShift4);
   SbtClearPoint(m_waveShiftBos);
   m_bosNow = false;
   ArrayFree(arrays);
   m_formingTime = 0;
   m_live = false;
   m_prefix = "";
  }

void CSbtEngine::Reset(void)
  {
   SbtSettings keep;
   keep = m_settings;
   bool live = m_live;
   Init(keep);
   m_live = live;
  }

void CSbtEngine::CopyFrom(const CSbtEngine &o)
  {
   SbtCopySetups(setups, o.setups);
   SbtCopyPdArrays(arrays, o.arrays);
   SbtCopySwings(swings, o.swings);
   m_settings = o.m_settings;
   SbtCopyCandles(m_window, o.m_window);
   m_first = o.m_first;
   m_count = o.m_count;
   m_atr = o.m_atr;
   m_atrCount = o.m_atrCount;
   m_extHigh = o.m_extHigh;
   m_extLow = o.m_extLow;
   m_legHigh = o.m_legHigh;
   m_legLow = o.m_legLow;
   m_legHighAtr = o.m_legHighAtr;
   m_legLowAtr = o.m_legLowAtr;
   m_trend = o.m_trend;
   m_msHigh = o.m_msHigh;
   m_msLow = o.m_msLow;
   m_legHighDip = o.m_legHighDip;
   m_legLowDip = o.m_legLowDip;
   m_legHighBroke = o.m_legHighBroke;
   m_legLowBroke = o.m_legLowBroke;
   m_extHighReal = o.m_extHighReal;
   m_extLowReal = o.m_extLowReal;
   SbtCopySetups(m_waitingGap, o.m_waitingGap);
   SbtCopySetups(m_heldTests, o.m_heldTests);
   SbtCopyReleases(m_released, o.m_released);
   m_previousOneBull = o.m_previousOneBull;
   m_previousOneBear = o.m_previousOneBear;
   m_previousTwoBull = o.m_previousTwoBull;
   m_previousTwoBear = o.m_previousTwoBear;
   m_validation = o.m_validation;
   m_waveSide = o.m_waveSide;
   m_waveStage = o.m_waveStage;
   m_waveOrigin = o.m_waveOrigin;
   m_waveOriginEdge = o.m_waveOriginEdge;
   m_waveTurned = o.m_waveTurned;
   m_waveRun = o.m_waveRun;
   m_waveRunEdge = o.m_waveRunEdge;
   m_waveBack = o.m_waveBack;
   m_waveBackEdge = o.m_waveBackEdge;
   m_wave1 = o.m_wave1;
   m_wave2 = o.m_wave2;
   m_wave3 = o.m_wave3;
   m_waveShiftFound = o.m_waveShiftFound;
   m_waveShiftDirection = o.m_waveShiftDirection;
   m_waveShiftOrigin = o.m_waveShiftOrigin;
   m_waveShift1 = o.m_waveShift1;
   m_waveShift2 = o.m_waveShift2;
   m_waveShift3 = o.m_waveShift3;
   m_waveShift4 = o.m_waveShift4;
   m_waveShiftBos = o.m_waveShiftBos;
   m_bosNow = o.m_bosNow;
   m_formingTime = o.m_formingTime;
   m_live = o.m_live;
   m_prefix = o.m_prefix;
  }

void CSbtEngine::Candidate(ENUM_SBT_DIRECTION d, SbtPoint &result)
  {
   if(d == SBT_BULLISH)
      result = m_extHigh;
   else
      result = m_extLow;
  }

void CSbtEngine::Leg(ENUM_SBT_DIRECTION d, SbtPoint &result)
  {
   if(d == SBT_BULLISH)
      result = m_legHigh;
   else
      result = m_legLow;
  }

long CSbtEngine::LastTime(void)
  {
   int size = ArraySize(m_window);
   if(size == 0)
      return 0;
   return m_window[size - 1].openTime;
  }

// By engine index: m_window[index - m_first] (the C++ at(index)).
bool CSbtEngine::InWindow(int index)
  {
   return index >= m_first && index < m_first + ArraySize(m_window);
  }

// The website's option (SbtSettings::twoCandleShift): this candle and the
// one before it both of the other side, both closing beyond a structure's
// Level 2 (a buy: bearish candles closing below its higher low; a sell:
// bullish candles closing above its lower high). Every setup still pending
// on that structure ends: armed or triggered (invalidated), or held back
// (its claim ends). A trade already open is left to its stop and target.
void CSbtEngine::TwoCandleShift(const SbtCandle &c, int n, SbtEvent &events[])
  {
   if(n < 1 || !InWindow(n - 1))
      return;
   SbtCandle p = m_window[n - 1 - m_first];
   for(int k = 0; k < ArraySize(setups); ++k)
     {
      bool pending = setups[k].status == SBT_ARMED || setups[k].status == SBT_TRIGGERED || setups[k].standby;
      if(!pending || setups[k].model == 0 || setups[k].level2.index < 0 || setups[k].bos.index >= n - 1)
         continue;
      bool bull = setups[k].direction == SBT_BULLISH;
      double two = setups[k].level2.price;
      bool againstP = bull ? (p.close < p.open && p.close < two) : (p.close > p.open && p.close > two);
      bool againstC = bull ? (c.close < c.open && c.close < two) : (c.close > c.open && c.close > two);
      if(!againstP || !againstC)
         continue;
      string note = bull
                    ? "two bearish candles in a row closed below Level 2 (the higher low): the bullish structure is over, and bearish setups come from the next bearish break of structure"
                    : "two bullish candles in a row closed above Level 2 (the lower high): the bearish structure is over, and bullish setups come from the next bullish break of structure";
      bool armed = setups[k].status == SBT_ARMED || setups[k].status == SBT_TRIGGERED;
      setups[k].standby = false;
      if(!armed) // held back, recorded as invalidated already: its card says why its claim ended
        {
         setups[k].note = note;
         setups[k].updated = c.openTime;
         continue;
        }
      setups[k].status = SBT_INVALIDATED;
      setups[k].note = note;
      setups[k].outcomeTime = c.openTime;
      setups[k].updated = c.openTime;
      Emit("invalidated", setups[k], events);
     }
  }

// The area of 1 of a structure: its Level 1 candle 'one' and its BOS candle
// 'bos' (engine indexes). Bullish, the Level 1 candle from its high down to
// the top of its body; bearish, from its low up to the bottom of its body.
// The website's option (SbtSettings::areaFullWick): the whole wick, out to
// the furthest wick beyond Level 1 before the BOS (a sweep beyond Level 1
// that did not close beyond it). False: the C++ rule.
void CSbtEngine::Release(string id, long time, bool stopped)
  {
   for(int r = 0; r < ArraySize(m_released); ++r)
     {
      if(m_released[r].id == id)
         return;
     }
   int size = ArraySize(m_released);
   ArrayResize(m_released, size + 1, 16);
   m_released[size].id = id;
   m_released[size].time = time;
   m_released[size].at = 0;
   m_released[size].stopped = stopped;
  }

// The releases due by candle 'c' (Release()): applied to a setup trading
// then, dropped for one that is not; the ones whose setup ended are gone.
void CSbtEngine::ApplyReleases(const SbtCandle &c)
  {
   SbtRelease keep[];
   for(int r = 0; r < ArraySize(m_released); ++r)
     {
      int s = -1;
      for(int x = 0; x < ArraySize(setups); ++x)
        {
         if(setups[x].id == m_released[r].id)
            s = x;
        }
      bool trading = s >= 0 && (setups[s].status == SBT_TRIGGERED || setups[s].status == SBT_ENTERED);
      if(m_released[r].at == 0 && m_released[r].time <= c.openTime)
         m_released[r].at = trading ? c.openTime : -1;
      if(m_released[r].at == 0 || (m_released[r].at > 0 && trading))
        {
         int k = ArraySize(keep);
         ArrayResize(keep, k + 1, 16);
         keep[k] = m_released[r];
        }
     }
   SbtCopyReleases(m_released, keep);
  }

// The candle on which the account's close of setups[index] was applied
// (Release()); 0: none (or the option is off, or it is no longer trading).
long CSbtEngine::ReleasedAt(int index)
  {
   if(!m_settings.nextAfterClose || (setups[index].status != SBT_TRIGGERED && setups[index].status != SBT_ENTERED))
      return 0;
   for(int r = 0; r < ArraySize(m_released); ++r)
     {
      if(m_released[r].id == setups[index].id && m_released[r].at > 0)
         return m_released[r].at;
     }
   return 0;
  }

bool CSbtEngine::Released(int index)
  {
   return ReleasedAt(index) > 0;
  }

// The account closed the trade of setups[index] at its stop or trailing stop (Release()).
bool CSbtEngine::ReleasedByStop(int index)
  {
   if(!Released(index))
      return false;
   for(int r = 0; r < ArraySize(m_released); ++r)
     {
      if(m_released[r].id == setups[index].id && m_released[r].at > 0)
         return m_released[r].stopped;
     }
   return false;
  }

// Whether the price left the setup's zone between its BOS candle and
// candle 'n' (not included): a candle wholly beyond it on the trade side
// (bullish: its low above the zone; bearish: its high below it). Before
// that, the candles still in the zone are the breaking move
// (SbtSettings::testAfterLeave, the website's option).
bool CSbtEngine::LeftZone(SbtSetup &s, int n)
  {
   bool bull = s.direction == SBT_BULLISH;
   for(int i = SbtMaxInt(s.bos.index, m_first); i < n; ++i)
     {
      if(bull ? m_window[i - m_first].low > s.zoneTop : m_window[i - m_first].high < s.zoneBottom)
         return true;
     }
   return false;
  }

void CSbtEngine::AreaOfOne(int one, int bos, bool bull, SbtArea &result)
  {
   SbtCandle oc;
   oc = m_window[one - m_first];
   double top = bull ? oc.high : SbtMin(oc.open, oc.close);
   double bottom = bull ? SbtMax(oc.open, oc.close) : oc.low;
   if(m_settings.areaFullWick)
     {
      for(int i = one + 1; i < bos; ++i)
        {
         if(bull)
            top = SbtMax(top, m_window[i - m_first].high);
         else
            bottom = SbtMin(bottom, m_window[i - m_first].low);
        }
     }
   result.top = top;
   result.bottom = bottom;
   result.valid = true;
  }

void CSbtEngine::UpdateAtr(const SbtCandle &c)
  {
   double tr = c.high - c.low;
   int size = ArraySize(m_window);
   if(size >= 2)
     {
      double prevClose = m_window[size - 2].close;
      tr = SbtMax(SbtMax(tr, MathAbs(c.high - prevClose)), MathAbs(c.low - prevClose));
     }
   ++m_atrCount;
   if(m_atrCount <= SBT_ATR_PERIOD)
      m_atr += (tr - m_atr) / m_atrCount; // the plain average while there are fewer than 14
   else
      m_atr = (m_atr * (SBT_ATR_PERIOD - 1) + tr) / SBT_ATR_PERIOD;
  }

void CSbtEngine::Emit(string kind, const SbtSetup &s, SbtEvent &events[])
  {
   int size = ArraySize(events);
   ArrayResize(events, size + 1, 16);
   events[size].kind = kind;
   events[size].setup = s;
   events[size].live = m_live;
  }

void CSbtEngine::Close(const SbtCandle &candle, SbtEvent &events[])
  {
   ArrayResize(events, 0);
   int size = ArraySize(m_window);
   if(size > 0 && candle.openTime <= m_window[size - 1].openTime)
      return;
   SbtCandle c;
   c = candle;
   c.closed = true;
   int n = m_count;
   ArrayResize(m_window, size + 1, 512);
   m_window[size] = c;
   ++m_count;
   UpdateAtr(c);
   if(m_settings.nextAfterClose)
      ApplyReleases(c);

   // With the order of the models, read in line: on one candle the first in
   // line takes the structure, and the others wait behind its trade.
   int line[];
   InLine(line);
   for(int k = 0; k < ArraySize(line); ++k)
     {
      int i = line[k];
      if(setups[i].status == SBT_TRIGGERED)
        {
         Enter(setups[i], i, c, events);        // no forming candle was seen: this one opened the trade
        }
      else
         if(setups[i].status == SBT_ENTERED && c.openTime >= setups[i].entryTime)
           {
            Outcome(setups[i], c, true, events); // never from a candle before the entry
           }
         else
            if(setups[i].status == SBT_ARMED && setups[i].bos.index < n)
              {
               int trade = m_settings.modelOrder ? TradeOn(i) : -1;
               if(trade >= 0)
                 {
                  HoldBack(setups[i], setups[trade], false, c, events);
                  Follow(setups[i], c);
                 }
               else
                  Advance(setups[i], i, c, events);
              }
            else
               if(setups[i].standby && setups[i].bos.index < n)
                  Follow(setups[i], c);
     }
   UpdateArrays(c);
   DetectArrays();
   if(n == 0)
     {
      // The structure starts from the first candle's range; the first
      // break and the first valid pullbacks put the external points in place.
      SbtSetPoint(m_extHigh, c.openTime, c.high, 0);
      SbtSetPoint(m_extLow, c.openTime, c.low, 0);
      m_extHighReal = false;
      m_extLowReal = false;
     }
   UpdateLegs(c);
   // Model 3 structures waiting for the BOS candle's own gap: this candle completes it.
   if(ArraySize(m_waitingGap) > 0)
     {
      SbtSetup waiting[];
      SbtCopySetups(waiting, m_waitingGap);
      ArrayResize(m_waitingGap, 0);
      for(int w = 0; w < ArraySize(waiting); ++w)
        {
         // This candle completes the gap: it is part of the move away from
         // the area (its wick into the area of 1 is the gap's own edge),
         // not a return to it, so it only extends Level 3.
         bool bull = waiting[w].direction == SBT_BULLISH;
         double body = waiting[w].level3Body;
         if(c.high > waiting[w].level3.price && bull)
           {
            SbtSetPoint(waiting[w].level3, c.openTime, c.high, n);
            waiting[w].level3Body = SbtBodyEdge(c, true);
           }
         else
            if(!bull && c.low < waiting[w].level3.price)
              {
               SbtSetPoint(waiting[w].level3, c.openTime, c.low, n);
               waiting[w].level3Body = SbtBodyEdge(c, false);
              }
         if(m_settings.level3Follows)
            waiting[w].level3Body = SbtFurtherBody(body, SbtBodyEdge(c, bull), bull);
         if(waiting[w].model == 4)
           {
            // Model 1 and Model 4 never share a structure: one that Model 1
            // already traded (or is trading) is not Model 4's; once Model 4
            // is made, Model 1's setup on it is left.
            int one = -1;
            string oneId = m_prefix + SbtDirectionName(waiting[w].direction) + ":" + IntegerToString(waiting[w].level1.time);
            for(int k = 0; k < ArraySize(setups); ++k)
              {
               if(setups[k].id == oneId)
                  one = k;
              }
            if(one >= 0 && (setups[one].status == SBT_TRIGGERED || setups[one].status == SBT_ENTERED
                            || setups[one].status == SBT_TARGET || setups[one].status == SBT_STOPPED))
               continue;
            if(ArmModel4(waiting[w], n, n, events) && setups[ArraySize(setups) - 1].status == SBT_ARMED)
              {
               for(int k = 0; k < ArraySize(setups); ++k)
                 {
                  if(setups[k].id == oneId && setups[k].status == SBT_ARMED)
                    {
                     setups[k].status = SBT_INVALIDATED;
                     setups[k].note = "Model 4's structure: a fair value gap followed the MCOB";
                     setups[k].outcomeTime = c.openTime;
                     setups[k].standby = true; // armed again if Model 4 is invalidated
                     Emit("invalidated", setups[k], events);
                    }
                 }
              }
           }
         else
           {
            // The order of the models: a model completed a candle after
            // the BOS is not armed when another model already traded its
            // structure to the target (or skipped it); behind a trade
            // still open it is held back (Order()), and after a stop it is
            // armed.
            bool taken = false;
            bool next = m_settings.nextAfterClose; // a target leaves the structure to the next model
            for(int k = 0; k < ArraySize(setups); ++k)
              {
               taken = taken
                       || (m_settings.modelOrder && setups[k].direction == waiting[w].direction && setups[k].level1.time == waiting[w].level1.time
                           && ((setups[k].status == SBT_TARGET && !next) || setups[k].status == SBT_SKIPPED));
              }
            if(taken)
               continue;
            if(waiting[w].model == 5)
               ArmModel4(waiting[w], n, n, events);
            else
               ArmModel3(waiting[w], n, n, events);
           }
        }
     }
   if(m_settings.twoCandleShift)
      TwoCandleShift(c, n, events);
   CheckBos(c, events);
   if(m_settings.fiveWaves)
      CountWaves(c);
   ConfirmSwing();
   Order(c, events);
   HandOver(c, events);
   for(int k = 0; k < ArraySize(setups); ++k)
     {
      if(setups[k].status == SBT_ARMED)
         setups[k].intrabar = false;
     }
   Trim();
  }

// A setup held back (Model 1 while Model 4 has its structure; with the order
// of the models, one while a model before it in line has the structure or
// another model trades it) follows the market as if it were armed, without
// trading: a close through its zone or the time limit ends its claim on the
// structure. A test of its zone is kept for the hand-over: on the candle that
// invalidates the model ahead of it (or stops its trade out), it is the held
// setup's retest; while that model still has the structure, the first test is
// gone with it.
void CSbtEngine::Follow(SbtSetup &s, const SbtCandle &c)
  {
   SbtSetup next;
   next = s;
   next.status = SBT_ARMED;
   SbtEvent none[];
   Advance(next, -1, c, none);
   if(next.status == SBT_TRIGGERED || SbtWasEntered(next.status)) // tested (touchEntry: entered, maybe ended)
     {
      SbtPushSetup(m_heldTests, next);
      return;
     }
   if(next.status != SBT_ARMED)
     {
      s.standby = false;
      if(s.leftFor != 0 && next.note != "") // held back by the order of the models: its own rules ended it
        {
         s.note = next.note;
         s.updated = c.openTime;
        }
      return;
     }
   next.status = s.status;
   next.note = s.note;
   next.outcomeTime = s.outcomeTime;
   next.updated = s.updated;
   s = next;
  }

// The order of the models (see the header), once every rule of this candle
// has run and before the hand-over: an armed setup is held back while another
// model trades its structure (triggered or entered), and closed when another
// model traded it to its target (or skipped it). A trade stopped out holds
// nothing: the ones held back carry on (HandOver()). Model 1 held back behind
// Model 4 (its structure) waits for a trade on it too.
void CSbtEngine::Order(const SbtCandle &c, SbtEvent &events[])
  {
   if(!m_settings.modelOrder)
      return;
   bool next = m_settings.nextAfterClose;
   for(int i = 0; i < ArraySize(setups); ++i)
     {
      if(setups[i].status != SBT_ARMED && !(setups[i].standby && setups[i].leftFor == 0))
         continue;
      int by = -1;
      bool closed = false;
      for(int f = 0; f < ArraySize(setups); ++f)
        {
         if(f == i || setups[f].direction != setups[i].direction || setups[f].level1.time != setups[i].level1.time)
            continue;
         if((setups[f].status == SBT_TARGET && !next) || setups[f].status == SBT_SKIPPED)
           {
            by = f;
            closed = true;
            break;
           }
         if((setups[f].status == SBT_TRIGGERED || setups[f].status == SBT_ENTERED) && by < 0 && !Released(f))
            by = f;
        }
      if(by >= 0)
         HoldBack(setups[i], setups[by], closed, c, events);
     }
  }

// std::stable_sort by the place in line: an insertion sort (stable).
void CSbtEngine::InLine(int &line[])
  {
   int count = ArraySize(setups);
   ArrayResize(line, count);
   for(int i = 0; i < count; ++i)
      line[i] = i;
   if(!m_settings.modelOrder)
      return;
   for(int i = 1; i < count; ++i)
     {
      int v = line[i];
      int place = SbtModelPlace(setups[v].model);
      int k = i - 1;
      while(k >= 0 && place < SbtModelPlace(setups[line[k]].model))
        {
         line[k + 1] = line[k];
         --k;
        }
      line[k + 1] = v;
     }
  }

int CSbtEngine::TradeOn(int self)
  {
   for(int f = 0; f < ArraySize(setups); ++f)
     {
      if(f != self && setups[f].direction == setups[self].direction && setups[f].level1.time == setups[self].level1.time
         && (setups[f].status == SBT_TRIGGERED || setups[f].status == SBT_ENTERED) && !Released(f))
         return f;
     }
   return -1;
  }

void CSbtEngine::HoldBack(SbtSetup &s, const SbtSetup &by, bool closed, const SbtCandle &c, SbtEvent &events[])
  {
   bool wasArmed = s.status == SBT_ARMED;
   if(wasArmed)
     {
      s.status = SBT_INVALIDATED;
      s.outcomeTime = c.openTime;
      s.updated = c.openTime;
     }
   s.leftFor = by.model;
   s.standby = !closed;
   s.note = "SBT Model " + SbtModelLabel(by.model)
            + (closed ? " traded the structure first"
               : m_settings.nextAfterClose ? " is trading the structure (when its trade closes, this model carries on)"
               : " is trading the structure (if its stop is hit, this model carries on)");
   // Armed on this candle: it is shown as left, not as armed.
   bool shown = false;
   for(int k = 0; k < ArraySize(events); ++k)
     {
      if(events[k].setup.id == s.id && (events[k].kind == "armed" || events[k].kind == "invalidated"))
        {
         events[k].kind = "invalidated";
         events[k].setup = s;
         shown = true;
        }
     }
   if(!shown && wasArmed)
      Emit("invalidated", s, events);
  }

// The Model 1 setup on the structure of 'm'; -1: none.
int CSbtEngine::ModelOne(const SbtSetup &m)
  {
   string id = m_prefix + SbtDirectionName(m.direction) + ":" + IntegerToString(m.level1.time);
   for(int k = 0; k < ArraySize(setups); ++k)
     {
      if(setups[k].id == id)
         return k;
     }
   return -1;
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
void CSbtEngine::HandOver(const SbtCandle &c, SbtEvent &events[])
  {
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
   bool line = m_settings.modelOrder;
   bool next = line && m_settings.nextAfterClose;
   // stopEndsStructure: a trade on the structure that hit its stop (a market
   // structure shift) ends it for every model held back behind it.
   bool stopEnds = m_settings.stopEndsStructure;
   int order[];
   InLine(order);
   for(int q = 0; q < ArraySize(order); ++q)
     {
      int i = order[q];
      if(!setups[i].standby)
         continue;
      int tested = -1;
      for(int t = 0; t < ArraySize(m_heldTests); ++t)
        {
         if(m_heldTests[t].id == setups[i].id)
            tested = t;
        }
      bool pending = false, over = false;
      int from = -1;
      // For its card: the model still ahead of it (one trading before one
      // armed, before one held back), and the one that ended its claim (one
      // that traded before one skipped as the same trade, before one that
      // ran out of time).
      int ahead = -1, took = -1, ended = -1;
      for(int b = 0; b < ArraySize(setups); ++b)
        {
         if(setups[b].id == setups[i].id || setups[b].direction != setups[i].direction || setups[b].level1.time != setups[i].level1.time)
            continue;
         bool structure = setups[i].model == 1 && setups[b].model == 4;
         bool trade = line && (setups[b].status == SBT_TRIGGERED || SbtWasEntered(setups[b].status) || setups[b].status == SBT_SKIPPED);
         if(!structure && !trade)
            continue;
         // nextAfterClose: a trade the account closed (Release()) or one at its
         // target leaves the structure as a stop does.
         long closedNow = next ? ReleasedAt(b) : 0;
         if(stopEnds && (setups[b].status == SBT_STOPPED || (closedNow > 0 && ReleasedByStop(b))))
           {
            over = true;
            if(ended < 0)
               ended = b;
           }
         else
         if(closedNow == 0 && (setups[b].standby || setups[b].status == SBT_ARMED
            || (line && (setups[b].status == SBT_TRIGGERED || setups[b].status == SBT_ENTERED))))
           {
            pending = true;
            if(ahead < 0 || SbtRankAhead(setups[b]) > SbtRankAhead(setups[ahead]))
               ahead = b;
           }
         else
            if(closedNow > 0)
              {
               if(closedNow == c.openTime && setups[b].leftFor == 0 && from < 0)
                  from = b;
              }
            else
               if(setups[b].status == SBT_INVALIDATED || (line && setups[b].status == SBT_STOPPED)
                  || (next && setups[b].status == SBT_TARGET))
                 {
                  if(setups[b].outcomeTime == c.openTime && setups[b].leftFor == 0 && from < 0)
                     from = b;
                 }
               else
                 {
                  over = true;
                  if(took < 0 || SbtRank(setups[b]) > SbtRank(setups[took]))
                     took = b;
                 }
        }
      if(pending && tested < 0)
         continue;
      setups[i].standby = false;
      // Held back by the order of the models and not carrying on: its card says why.
      if(setups[i].leftFor != 0 && (took >= 0 || ahead >= 0 || ended >= 0))
        {
         if(ended >= 0)
            setups[i].note = "SBT Model " + SbtModelLabel(setups[ended].model) + " was stopped out on the structure: a market structure shift ended it";
         else
         if(took >= 0 && setups[took].status == SBT_EXPIRED)
            setups[i].note = "SBT Model " + SbtModelLabel(setups[took].model) + " had the structure until it ran out of time";
         else
            if(took >= 0)
               setups[i].note = "SBT Model " + SbtModelLabel(setups[took].model) + " traded the structure first";
            else
               setups[i].note = "its zone was tested while SBT Model " + SbtModelLabel(setups[ahead].model)
                                + (SbtRankAhead(setups[ahead]) == 3 ? " was trading the structure" : " had the structure")
                                + " (only the first test counts)";
         setups[i].updated = c.openTime;
        }
      if(pending || over || from < 0)
         continue;
      ENUM_SBT_STATUS endStatus = tested >= 0 ? m_heldTests[tested].status : SBT_ARMED;
      if(tested >= 0)
         setups[i] = m_heldTests[tested];
      else
         setups[i].status = SBT_ARMED;
      setups[i].standby = false;
      setups[i].leftFor = 0;
      setups[i].note = "";
      setups[i].updated = c.openTime;
      setups[i].shiftedFrom = setups[from].model;
      // Its trade closed (stopped out; nextAfterClose: also at its target or by the account), not invalidated.
      setups[i].shiftedOnStop = setups[from].status == SBT_STOPPED
                                || (next && (setups[from].status == SBT_TARGET || Released(from)));
      // The model it carries on from says so in its log.
      if(setups[from].handedTo == 0)
        {
         setups[from].handedTo = setups[i].model;
         for(int e = 0; e < ArraySize(events); ++e)
           {
            if((events[e].kind == "invalidated" || events[e].kind == "stopped") && events[e].setup.id == setups[from].id)
               events[e].setup.handedTo = setups[i].model;
           }
        }
      if(endStatus == SBT_ARMED || endStatus == SBT_TRIGGERED)
        {
         setups[i].outcomeTime = 0;
         Emit(endStatus == SBT_ARMED ? "armed" : "triggered", setups[i], events);
         continue;
        }
      // The touch opened the trade (touchEntry), and this candle may have ended it.
      SbtSetup opened;
      opened = setups[i];
      opened.status = SBT_ENTERED;
      opened.outcomeTime = 0;
      Emit("entered", opened, events);
      if(endStatus == SBT_ENTERED)
         setups[i] = opened;
      else
         Emit(SbtStatusName(endStatus), setups[i], events);
     }
   ArrayResize(m_heldTests, 0);
   // Every setup of Models 2 to 5 invalidated on this candle (also one the
   // trader's conditions rule out at its BOS; not one held back or closed by
   // the order of the models): does Model 1 carry its structure on? Its
   // invalidation event says so too.
   for(int e = 0; e < ArraySize(events); ++e)
     {
      if(events[e].kind != "invalidated" || events[e].setup.model < 2 || events[e].setup.model > 5 || events[e].setup.leftFor != 0)
         continue;
      int one = ModelOne(events[e].setup);
      if(one < 0 || (setups[one].status != SBT_ARMED && setups[one].status != SBT_TRIGGERED))
         continue;
      events[e].setup.handedTo = 1;
      for(int m = 0; m < ArraySize(setups); ++m)
        {
         if(setups[m].id == events[e].setup.id)
            setups[m].handedTo = 1;
        }
      setups[one].shiftedFrom = events[e].setup.model;
     }
  }

void CSbtEngine::Forming(const SbtCandle &candle, SbtEvent &events[])
  {
   ArrayResize(events, 0);
   int size = ArraySize(m_window);
   if(size == 0 || candle.openTime <= m_window[size - 1].openTime)
      return;
   m_formingTime = candle.openTime;
   int line[];
   InLine(line);
   for(int k = 0; k < ArraySize(line); ++k)
     {
      int i = line[k];
      if(setups[i].status == SBT_TRIGGERED)
        {
         Enter(setups[i], i, candle, events);
        }
      else
         if(setups[i].status == SBT_ENTERED && candle.openTime >= setups[i].entryTime)
           {
            Outcome(setups[i], candle, false, events);
           }
         else
            if(setups[i].status == SBT_ARMED)
              {
               bool bull = setups[i].direction == SBT_BULLISH;
               bool inZone = bull ? candle.low <= setups[i].zoneTop : candle.high >= setups[i].zoneBottom;
               bool newExtreme = bull ? candle.high > setups[i].level3.price : candle.low < setups[i].level3.price;
               // With the order of the models, another model's trade on the
               // structure holds it back: no touch, until that trade is stopped out.
               bool unheld = !m_settings.modelOrder || TradeOn(i) < 0;
               // The first touch of the zone opens the trade now, on live prices
               // (touchEntry); Models 9 and 10 wait for their close.
               if(m_settings.touchEntry && setups[i].model != 9 && setups[i].model != 10 && inZone && !newExtreme && unheld)
                 {
                  setups[i].level3Confirmed = true; // reached without a new extreme: Level 3 is plain (as Advance())
                  if(Touch(setups[i], i, candle, m_count, false, events))
                     continue;
                 }
               // Shown only: with touchEntry off, a retest counts when the candle has closed.
               setups[i].intrabar = inZone && !newExtreme && unheld;
              }
     }
  }

// A swing point 'k' candles back, now that 'k' candles have closed after it.
// Recorded as context only: swing points of this size are internal
// structure and never Level 1, 2 or 3.
void CSbtEngine::ConfirmSwing(void)
  {
   int k = m_settings.swingStrength;
   int p = m_count - 1 - k;
   if(p - k < m_first || p < 0)
      return;
   SbtCandle mid;
   mid = m_window[p - m_first];
   bool high = true, low = true;
   for(int i = 1; i <= k; ++i)
     {
      high = high && mid.high > m_window[p - i - m_first].high && mid.high >= m_window[p + i - m_first].high;
      low = low && mid.low < m_window[p - i - m_first].low && mid.low <= m_window[p + i - m_first].low;
     }
   int size = ArraySize(swings);
   if(high)
     {
      ArrayResize(swings, size + 1, 16);
      SbtSetPoint(swings[size].point, mid.openTime, mid.high, p);
      swings[size].high = true;
      ++size;
     }
   if(low)
     {
      ArrayResize(swings, size + 1, 16);
      SbtSetPoint(swings[size].point, mid.openTime, mid.low, p);
      swings[size].high = false;
      ++size;
     }
   if(size > 60)
     {
      int drop = size - 60;
      for(int i = drop; i < size; ++i)
         swings[i - drop] = swings[i];
      ArrayResize(swings, 60);
     }
  }

// The leg after a break follows new extremes; a valid pullback (a close
// beyond the far side of the candle that made the extreme) ends it, and its
// extreme becomes the external point.
void CSbtEngine::UpdateLegs(const SbtCandle &c)
  {
   // A leg's extreme becomes a Level 1 once a candle closes beyond the far
   // side of the extreme candle and the pullback from the extreme is at
   // least minCorrectionAtr deep. A smaller dip inside a move does not make
   // a structure: when the move goes on to a new extreme, the leg simply
   // continues from there.
   int n = m_count - 1;
   double depth = SbtMax(0.0, m_settings.minCorrectionAtr);
   if(m_legHigh.index >= 0)
     {
      if(c.high > m_legHigh.price)
        {
         SbtSetPoint(m_legHigh, c.openTime, c.high, n);
         m_legHighAtr = m_atr;
         m_legHighDip = 0;
         m_legHighBroke = false;
        }
      else
        {
         m_legHighDip = SbtMax(m_legHighDip, m_legHigh.price - c.low);
         if(InWindow(m_legHigh.index) && c.close < m_window[m_legHigh.index - m_first].low)
            m_legHighBroke = true;
         if(m_legHighBroke && m_legHighDip >= depth * m_legHighAtr)
           {
            m_extHigh = m_legHigh;
            m_extHighReal = true;
            SbtClearPoint(m_legHigh);
           }
        }
     }
   if(m_legLow.index >= 0)
     {
      if(c.low < m_legLow.price)
        {
         SbtSetPoint(m_legLow, c.openTime, c.low, n);
         m_legLowAtr = m_atr;
         m_legLowDip = 0;
         m_legLowBroke = false;
        }
      else
        {
         m_legLowDip = SbtMax(m_legLowDip, c.high - m_legLow.price);
         if(InWindow(m_legLow.index) && c.close > m_window[m_legLow.index - m_first].high)
            m_legLowBroke = true;
         if(m_legLowBroke && m_legLowDip >= depth * m_legLowAtr)
           {
            m_extLow = m_legLow;
            m_extLowReal = true;
            SbtClearPoint(m_legLow);
           }
        }
     }
  }

// A setup with this id is in setups[].
bool CSbtEngine::Known(string id)
  {
   for(int k = 0; k < ArraySize(setups); ++k)
     {
      if(setups[k].id == id)
         return true;
     }
   return false;
  }

// The trader's condition 1: a zone already tested before the BOS (price left
// it and came back into it) is mitigated.
bool CSbtEngine::Mitigated(int zoneIndex, double top, double bottom, int n, bool bull)
  {
   bool left = false;
   for(int i = zoneIndex + 1; i < n; ++i)
     {
      bool inZone = bull ? m_window[i - m_first].low <= top : m_window[i - m_first].high >= bottom;
      if(!inZone)
         left = true;
      else
         if(left)
            return true;
     }
   return false;
  }

// Armed at once, with its previous PD array (Models 7A to 10).
void CSbtEngine::Arm(const SbtSetup &setup, SbtEvent &events[])
  {
   SbtSetup m;
   m = setup;
   m.status = SBT_ARMED;
   MarkPrevious(m);
   SbtPushSetup(setups, m);
   Emit("armed", m, events);
  }

void CSbtEngine::GetWaves(int &trend, int &stage, SbtPoint &origin, SbtPoint &wave1, SbtPoint &wave2, SbtPoint &wave3, SbtPoint &running)
  {
   trend = m_waveSide;
   stage = m_waveStage;
   origin = m_waveOrigin;
   wave1 = m_wave1;
   wave2 = m_wave2;
   wave3 = m_wave3;
   running = m_waveRun;
  }

bool CSbtEngine::GetWaveShift(ENUM_SBT_DIRECTION &direction, SbtPoint &origin, SbtPoint &wave1, SbtPoint &wave2, SbtPoint &wave3, SbtPoint &wave4, SbtPoint &bos)
  {
   direction = m_waveShiftDirection;
   origin = m_waveShiftOrigin;
   wave1 = m_waveShift1;
   wave2 = m_waveShift2;
   wave3 = m_waveShift3;
   wave4 = m_waveShift4;
   bos = m_waveShiftBos;
   return m_waveShiftFound;
  }

// The running wave's extreme is this candle's (with the trend: waves 2 and 4;
// against it: waves 1 and 3); nothing lies after it yet.
void CSbtEngine::WaveRunHere(const SbtCandle &c, int n, bool up, bool withTrend)
  {
   double tip = up ? c.high : c.low;   // this candle's end with the trend
   double tail = up ? c.low : c.high;  // and against it
   SbtSetPoint(m_waveRun, c.openTime, withTrend ? tip : tail, n);
   m_waveRunEdge = withTrend ? tail : tip;
   SbtClearPoint(m_waveBack);
   m_waveBackEdge = 0;
  }

// This candle came after the running wave's extreme: its other end may be
// where the next wave runs from.
void CSbtEngine::WaveNoteBack(const SbtCandle &c, int n, bool up, bool withTrend)
  {
   double tip = up ? c.high : c.low;
   double tail = up ? c.low : c.high;
   double v = withTrend ? tip : tail;
   if(m_waveBack.index < 0 || (withTrend ? SbtFurther(up, v, m_waveBack.price) : SbtDeeper(up, v, m_waveBack.price)))
     {
      SbtSetPoint(m_waveBack, c.openTime, v, n);
      m_waveBackEdge = withTrend ? tail : tip;
     }
  }

// The running wave ended at its extreme: the next one runs from the other
// extreme of the candles since (this candle among them).
void CSbtEngine::WaveNext(void)
  {
   m_waveRun = m_waveBack;
   m_waveRunEdge = m_waveBackEdge;
   SbtClearPoint(m_waveBack);
   m_waveBackEdge = 0;
  }

// The website's option (SbtSettings::fiveWaves): the count of the waves
// against the trend, one closed candle further (after CheckBos).
//
// In a bullish trend, from its top (the highest high since the count began):
// wave 1 down, wave 2 up, wave 3 down, wave 4 up. A wave's extreme is a turn
// once a candle closes beyond the other side of the candle that made it (the
// valid pullback of the external structure, without its ATR depth); the top
// itself is a turn the same way before wave 1 counts. Wave 3 begins with a
// close below wave 1's low. With wave 4 running, a close below wave 3's low
// is the fifth wave: a break of structure (CheckBos). The count begins again
// at every break of structure and at a new extreme of the trend (a high above
// the top), and wave 3's low becomes wave 1 when the price goes above wave
// 2's high (wave 4 has to stay a lower high). A bearish trend the other way up.
void CSbtEngine::CountWaves(const SbtCandle &c)
  {
   int n = m_count - 1;
   if(m_trend == 0)
      return;
   bool up = m_trend > 0;
   double tip = up ? c.high : c.low;   // this candle's end with the trend
   double tail = up ? c.low : c.high;  // and against it
   if(m_bosNow || m_waveSide != m_trend || m_waveOrigin.index < 0 || SbtFurther(up, tip, m_waveOrigin.price))
     {
      // From this candle: a break of structure, the trend's first count, or a new extreme of the trend.
      m_waveSide = m_trend;
      m_waveStage = 0;
      SbtSetPoint(m_waveOrigin, c.openTime, tip, n);
      m_waveOriginEdge = tail;
      m_waveTurned = false;
      SbtClearPoint(m_waveRun);
      m_waveRunEdge = 0;
      SbtClearPoint(m_waveBack);
      m_waveBackEdge = 0;
      SbtClearPoint(m_wave1);
      SbtClearPoint(m_wave2);
      SbtClearPoint(m_wave3);
      return;
     }
   if(m_waveStage == 0)
     {
      if(SbtDeeper(up, c.close, m_waveOriginEdge))
         m_waveTurned = true; // the trend's extreme is a turn
      if(m_waveRun.index < 0 || SbtDeeper(up, tail, m_waveRun.price))
        {
         WaveRunHere(c, n, up, false);
         return;
        }
      WaveNoteBack(c, n, up, true);
      if(m_waveTurned && SbtFurther(up, c.close, m_waveRunEdge))
        {
         m_wave1 = m_waveRun; // wave 1 ended there; wave 2 runs
         m_waveStage = 1;
         WaveNext();
        }
      return;
     }
   if(m_waveStage == 1)
     {
      bool extreme = SbtFurther(up, tip, m_waveRun.price);
      if(extreme)
         WaveRunHere(c, n, up, true);
      else
         WaveNoteBack(c, n, up, false);
      if(SbtDeeper(up, c.close, m_wave1.price))
        {
         m_wave2 = m_waveRun; // wave 2 ended at its extreme; wave 3 runs
         m_waveStage = 3;
         if(extreme)
            WaveRunHere(c, n, up, false);
         else
            WaveNext();
        }
      return;
     }
   // Waves 3 and 4. The price beyond wave 2's extreme: no lower high (bullish:
   // higher low) can follow it, and the count goes on from the deepest
   // extreme so far as wave 1, with this move as its wave 2.
   if(SbtFurther(up, tip, m_wave2.price))
     {
      if(m_waveStage == 3)
         m_wave1 = m_waveRun;
      else
         m_wave1 = m_wave3;
      SbtClearPoint(m_wave2);
      SbtClearPoint(m_wave3);
      m_waveStage = 1;
      WaveRunHere(c, n, up, true);
      return;
     }
   if(m_waveStage == 3)
     {
      if(SbtDeeper(up, tail, m_waveRun.price))
        {
         WaveRunHere(c, n, up, false);
         return;
        }
      WaveNoteBack(c, n, up, true);
      if(SbtFurther(up, c.close, m_waveRunEdge))
        {
         m_wave3 = m_waveRun; // wave 3 ended there; wave 4 runs
         m_waveStage = 4;
         WaveNext();
        }
      return;
     }
   // Wave 4 runs. (A close beyond wave 3's extreme is the fifth wave, read by
   // CheckBos before this; one it did not take, wave 3 out of the window, ends the count.)
   if(SbtDeeper(up, c.close, m_wave3.price))
     {
      SbtClearPoint(m_waveOrigin);
      return;
     }
   if(SbtFurther(up, tip, m_waveRun.price))
      WaveRunHere(c, n, up, true);
   else
      WaveNoteBack(c, n, up, false);
  }

void CSbtEngine::CheckBos(const SbtCandle &c, SbtEvent &events[])
  {
   int n = m_count - 1;
   m_bosNow = false;
   for(int side = 0; side < 2; ++side)
     {
      ENUM_SBT_DIRECTION d = side == 0 ? SBT_BULLISH : SBT_BEARISH;
      bool bull = d == SBT_BULLISH;
      SbtPoint one;
      if(bull)
         one = m_extHigh;
      else
         one = m_extLow;
      bool broken = one.index >= 0 && (bull ? c.close > one.price : c.close < one.price);
      // The website's option (SbtSettings::fiveWaves): the fifth wave. Four
      // waves against the trend stand (CountWaves) and this candle closes
      // beyond wave 3's extreme: a break of structure this way, with wave 3
      // as its Level 1. (The external level on this side lies further away
      // and is not waited for; a candle that closes beyond it too breaks
      // that one.)
      bool waves = !broken && m_settings.fiveWaves && m_waveStage == 4
                   && m_waveSide == (bull ? -1 : 1) && m_waveSide == m_trend && InWindow(m_wave3.index)
                   && (bull ? c.close > m_wave3.price : c.close < m_wave3.price);
      if(!broken && !waves)
         continue;
      m_bosNow = true;
      if(waves)
         one = m_wave3;
      bool real = waves || (bull ? m_extHighReal : m_extLowReal);
      if(bull)  // broken once
         SbtClearPoint(m_extHigh);
      else
         SbtClearPoint(m_extLow);
      // Every model trades only the present structure: a newer break of
      // structure (either way) replaces it, and a setup still waiting for
      // its test on an older one ends with it. (Model 10's 2nd condition is
      // a close below the area of 2, which is below Level 2: an opposite
      // break is part of that rule, and its own end is a close beyond its
      // previous PD array.)
      for(int k = 0; k < ArraySize(setups); ++k)
        {
         if(setups[k].status == SBT_ARMED && setups[k].bos.index < n && !(setups[k].model == 10 && setups[k].direction != d))
           {
            setups[k].status = SBT_INVALIDATED;
            setups[k].note = "a newer break of structure replaced its structure";
            setups[k].outcomeTime = c.openTime;
            setups[k].updated = c.openTime;
            Emit("invalidated", setups[k], events);
           }
         if(setups[k].standby && setups[k].bos.index < n)
           {
            setups[k].standby = false; // its structure is gone: never handed on
            if(setups[k].leftFor != 0) // held back by the order of the models: its card says why it ended
              {
               setups[k].note = "a newer break of structure replaced its structure";
               setups[k].updated = c.openTime;
              }
           }
        }
      // Level 2: the extreme between Level 1 and the BOS. It is the new
      // external point on the other side; the leg after the break is
      // followed until its pullback. (Level 1 on the candle just before:
      // that candle's other end.)
      int l2 = -1;
      int from = SbtMaxInt(m_first, SbtMinInt(one.index + 1, n - 1));
      for(int i = from; i < n; ++i)
        {
         if(l2 < 0 || (bull ? m_window[i - m_first].low < m_window[l2 - m_first].low : m_window[i - m_first].high > m_window[l2 - m_first].high))
            l2 = i;
        }
      if(l2 >= 0)
        {
         if(bull)
           {
            SbtSetPoint(m_extLow, m_window[l2 - m_first].openTime, m_window[l2 - m_first].low, l2);
            m_extLowReal = true;
           }
         else
           {
            SbtSetPoint(m_extHigh, m_window[l2 - m_first].openTime, m_window[l2 - m_first].high, l2);
            m_extHighReal = true;
           }
        }
      if(bull)
        {
         SbtSetPoint(m_legHigh, c.openTime, c.high, n);
         SbtClearPoint(m_legLow); // a leg of the other side ends here
        }
      else
        {
         SbtSetPoint(m_legLow, c.openTime, c.low, n);
         SbtClearPoint(m_legHigh);
        }
      m_legHighDip = 0;
      m_legLowDip = 0;
      m_legHighBroke = false;
      m_legLowBroke = false;
      m_legHighAtr = m_atr;
      m_legLowAtr = m_atr;
      if(!real || l2 < 0 || n - one.index < 2 || !InWindow(one.index) || l2 <= one.index)
         continue;
      SbtCandle twoCandle;      // the Level 2 candle
      twoCandle = m_window[l2 - m_first];
      if(waves)
        {
         m_waveShiftFound = true;
         m_waveShiftDirection = d;
         m_waveShiftOrigin = m_waveOrigin;
         m_waveShift1 = m_wave1;
         m_waveShift2 = m_wave2;
         m_waveShift3 = one;
         SbtSetPoint(m_waveShift4, twoCandle.openTime, bull ? twoCandle.low : twoCandle.high, l2);
         SbtSetPoint(m_waveShiftBos, c.openTime, c.close, n);
        }
      // ---- THE SHARED VALIDATION, once for this structure, before every model.
      SbtValidation check;
      check.direction = d;
      check.time = c.openTime;
      check.level1Time = one.time;
        {
         // 2-3. A valid impulse-correction at Level 2, any one of the three patterns.
         int start = SbtMaxInt(m_first, l2 - 8);
         SbtCandle around[];
         ArrayResize(around, n - start + 1);
         for(int i = start; i <= n; ++i)
            around[i - start] = m_window[i - m_first];
         check.pattern = SbtImpulseCorrection(around, l2 - start, n - start, bull, m_settings.strictImpulse);
         // 5. HH and HL (bearish: LL and LH): Level 2 beyond the previous
         // structure's Level 2 on this side. (The BOS, 6, is this candle's
         // close beyond Level 1, the external point of 4.)
         SbtPoint previous;
         if(bull)
            previous = m_previousTwoBull;
         else
            previous = m_previousTwoBear;
         double two = bull ? twoCandle.low : twoCandle.high;
         int dir = bull ? 1 : -1;
         if(waves)
           {
            // The fifth wave: the old trend ended inside its own range, and
            // this break is the new trend's first structure. It is not a
            // momentum shift waited past: the waves were the shift, and wave
            // 2's extreme stands where the previous Level 2 would (wave 4,
            // this Level 2, has to be the lower high after it; bullish: the
            // higher low).
            m_trend = dir;
            m_msHigh = one.price;
            m_msLow = two;
            previous = m_wave2;
            if(bull)
               SbtClearPoint(m_previousTwoBear);
            else
               SbtClearPoint(m_previousTwoBull);
           }
         if(m_trend != dir)
           {
            // 1. The momentum shift: the first close beyond the old
            // trend's last lower high (bearish: higher low). It switches
            // the trend and is not traded; the next BOS this way is, with
            // a Level 2 beyond this one (the bottom of the old trend).
            m_trend = dir;
            m_msHigh = one.price;
            m_msLow = two;
            check.momentumShift = true;
            check.trend = false;
            check.previousLevel2 = 0;
            if(bull)
              {
               SbtSetPoint(m_previousTwoBull, twoCandle.openTime, two, l2);
               SbtClearPoint(m_previousTwoBear);
              }
            else
              {
               SbtSetPoint(m_previousTwoBear, twoCandle.openTime, two, l2);
               SbtClearPoint(m_previousTwoBull);
              }
            check.reason = bull ? "momentum shift: the bearish trend is broken (a close above its last lower high); not traded, the next bullish BOS is"
                                : "momentum shift: the bullish trend is broken (a close below its last higher low); not traded, the next bearish BOS is";
            check.passed = false;
           }
         else
           {
            // 4. HH and HL (bearish: LL and LH): Level 2 beyond the
            // previous Level 2 of this trend (the momentum shift's at first).
            check.previousLevel2 = previous.index >= 0 ? previous.price : 0;
            check.trend = previous.index >= 0 && (bull ? two > previous.price : two < previous.price);
            if(bull)
               SbtSetPoint(m_previousTwoBull, twoCandle.openTime, two, l2);
            else
               SbtSetPoint(m_previousTwoBear, twoCandle.openTime, two, l2);
            if(check.pattern == 0)
               check.reason = "no valid impulse-correction at Level 2 (none of the three patterns)";
            else
               if(!check.trend)
                  check.reason = bull ? "Level 2 is not a higher low" : "Level 2 is not a lower high";
            check.passed = check.pattern != 0 && check.trend;
           }
         check.msHigh = m_msHigh;
         check.msLow = m_msLow;
        }
      m_validation = check;
      // The Level 1 candle.
      SbtCandle oneCandle;
      oneCandle = m_window[one.index - m_first];
      if(m_settings.validation && !check.passed)
        {
         // WAIT: no model is armed on this structure.
         SbtSetup wait;
         wait.model = 0;
         wait.direction = d;
         wait.level1 = one;
         SbtSetPoint(wait.bos, c.openTime, c.close, n);
         SbtSetPoint(wait.level2, twoCandle.openTime, bull ? twoCandle.low : twoCandle.high, l2);
         wait.status = SBT_INVALIDATED;
         wait.waves = waves;
         wait.note = "WAIT: " + check.reason;
         wait.updated = c.openTime;
         Emit("wait", wait, events);
         // The structure is still the external one: Model 1-5's condition 4
         // compares the next one with this area of 1.
         SbtArea waitArea;
         AreaOfOne(one.index, n, bull, waitArea);
         if(bull)
            m_previousOneBull = waitArea;
         else
            m_previousOneBear = waitArea;
         continue;
        }
      SbtSetup base;
      base.direction = d;
      base.waves = waves;
      base.level1 = one;
      SbtSetPoint(base.bos, c.openTime, c.close, n);
      base.updated = c.openTime;
      SbtSetPoint(base.level2, twoCandle.openTime, bull ? twoCandle.low : twoCandle.high, l2);
      SbtSetPoint(base.level3, c.openTime, bull ? c.high : c.low, n);
      base.level3Body = SbtBodyEdge(c, bull);
      string time1 = IntegerToString(one.time);
      string dirName = SbtDirectionName(d);
      // The area of 1 (Models 2, 3 and 5): bullish, the Level 1 candle from
      // its high down to the top of its body; bearish, from its low up to
      // the bottom of its body. A candle is on it when its range touches it.
      SbtArea oneArea;
      AreaOfOne(one.index, n, bull, oneArea);
      double oneTop = oneArea.top;
      double oneBottom = oneArea.bottom;
      // The Level 2 zone (Model 1) and the area of 2 (Models 7A, 7B): the
      // lowest bearish candle (bullish setup) or the highest bullish candle
      // (bearish setup) between Level 1 and the BOS.
      int z = -1;
      for(int i = one.index + 1; i < n; ++i)
        {
         int w = i - m_first;
         if(bull ? !SbtBearishCandle(m_window[w]) : !SbtBullishCandle(m_window[w]))
            continue;
         if(z < 0 || (bull ? m_window[w].low < m_window[z - m_first].low : m_window[w].high > m_window[z - m_first].high))
            z = i;
        }
      double zTop = 0, zBottom = 0;
      if(z >= 0)
         MarkZone(m_window[z - m_first], bull, zTop, zBottom);
      // Condition 4 of Models 1 to 5 (below) reads the area as marked here.
      double overTop = zTop, overBottom = zBottom;
      // The website's option (SbtSettings::zoneAtTwo): the candle the price
      // made Level 2 with, the last such one at or before Level 2 (when there
      // is none, the one above), and out to Level 2 itself, its whole wick.
      if(m_settings.zoneAtTwo && z >= 0)
        {
         for(int i = l2; i > one.index; --i)
           {
            if(bull ? SbtBearishCandle(m_window[i - m_first]) : SbtBullishCandle(m_window[i - m_first]))
              {
               z = i;
               MarkZone(m_window[z - m_first], bull, zTop, zBottom);
               break;
              }
           }
         if(bull)
            zBottom = SbtMin(zBottom, base.level2.price);
         else
            zTop = SbtMax(zTop, base.level2.price);
        }
      // When Models 1 to 5 do not apply (the trader's conditions; Models
      // 7A to 10 are for these markets). 4: the area of 2 overlaps the
      // previous structure's area of 1 on the same side (the old area of 1
      // became the new area of 2: both demands overlap).
      SbtArea prev;
      if(bull)
         prev = m_previousOneBull;
      else
         prev = m_previousOneBear;
      SbtArea areaOne;
      areaOne.top = oneTop;
      areaOne.bottom = oneBottom;
      areaOne.valid = true;
      if(bull)
         m_previousOneBull = areaOne;
      else
         m_previousOneBear = areaOne;
      bool conditions = m_settings.conditions;
      string overlap = "";
      if(conditions && prev.valid && z >= 0 && overTop >= prev.bottom && overBottom <= prev.top)
         overlap = "the area of 2 overlaps the previous structure's area of 1";
      // SBT Model 2: the area of 1 (the Level 1 candle from its extreme to
      // its body) and the last opposite candle before the BOS whose body
      // touches it: a demand candle (bullish setup) or a supply candle.
      if(m_settings.model2)
        {
         // The area of 1: bullish, the Level 1 candle from its high down to
         // the top of its body; bearish, from its low up to the bottom of its body.
         double areaTop = oneTop;
         double areaBottom = oneBottom;
         int dc = -1;
         for(int i = n - 1; i > l2; --i)
           {
            int w = i - m_first;
            if(bull ? !SbtBearishCandle(m_window[w]) : !SbtBullishCandle(m_window[w]))
               continue;
            // Its body touches the area of 1 (and so the candle overlaps it).
            if(SbtMax(m_window[w].open, m_window[w].close) >= areaBottom && SbtMin(m_window[w].open, m_window[w].close) <= areaTop)
              {
               dc = i;
               break;
              }
           }
         SbtSetup m;
         m = base;
         m.model = 2;
         m.id = m_prefix + "m2:" + dirName + ":" + time1;
         if(dc >= 0 && !Known(m.id))
           {
            SbtCandle x;
            x = m_window[dc - m_first];
            m.zoneTime = oneCandle.openTime;
            m.zoneTop = areaTop;
            m.zoneBottom = areaBottom;
            SbtSetPoint(m.demand, x.openTime, bull ? x.low : x.high, dc);
            m.demandLow = x.low;
            m.demandHigh = x.high;
            SbtNotApplied(m, overlap);
            Add(m, events);
           }
        }
      // SBT Model 3: a fair value gap of the move through Level 1 that
      // overlaps the area of 1. Gaps complete by now are looked at here; the
      // BOS candle's own gap when the next candle closes.
      if(m_settings.model3)
        {
         SbtSetup m;
         m = base;
         m.model = 3;
         m.id = m_prefix + "m3:" + dirName + ":" + time1;
         m.zoneTime = oneCandle.openTime;
         m.zoneTop = oneTop;
         m.zoneBottom = oneBottom;
         SbtNotApplied(m, overlap);
         if(!Known(m.id) && !ArmModel3(m, SbtMaxInt(m_first + 2, l2 + 2), n, events))
            SbtPushSetup(m_waitingGap, m);
        }
      // SBT Model 4: the last bearish candle before the BOS (bearish: the last
      // bullish one) is the MCOB, and a fair value gap must follow it: the
      // first one of the move after it, up to the BOS. When none is complete
      // yet, the BOS candle's own gap is checked when the next candle closes.
      // A structure Model 4 takes is not Model 1's (and the other way round).
      bool fourMade = false;
      if(m_settings.model4)
        {
         // The website's option (SbtSettings::blockExtreme): the lowest bearish
         // (highest bullish) candle of the move, not the last one.
         int mc = -1;
         for(int i = n - 1; i > one.index; --i)
           {
            int w = i - m_first;
            if(!(bull ? SbtBearishCandle(m_window[w]) : SbtBullishCandle(m_window[w])))
               continue;
            if(mc < 0 || (bull ? m_window[w].low < m_window[mc - m_first].low : m_window[w].high > m_window[mc - m_first].high))
               mc = i;
            if(!m_settings.blockExtreme)
               break;
           }
         // On the area of 1 the candle is a SCOB: Model 5's setup.
         if(mc >= 0 && m_settings.model5 && mc > l2 && SbtOnArea(m_window[mc - m_first], oneTop, oneBottom))
            mc = -1;
         SbtSetup m;
         m = base;
         m.model = 4;
         m.id = m_prefix + "m4:" + dirName + ":" + time1;
         if(mc >= 0 && !Known(m.id))
           {
            SbtCandle x;
            x = m_window[mc - m_first];
            SbtSetPoint(m.demand, x.openTime, bull ? x.low : x.high, mc);
            m.demandLow = x.low;
            m.demandHigh = x.high;
            m.zoneTime = x.openTime;
            m.zoneTop = x.high;
            m.zoneBottom = x.low;
            SbtNotApplied(m, overlap);
            if(conditions && Mitigated(mc, x.high, x.low, n, bull))
               SbtNotApplied(m, "the MCOB zone was already tested before the BOS (mitigated)");
            if(mc + 2 <= n && ArmModel4(m, mc + 2, n, events))
               fourMade = setups[ArraySize(setups) - 1].status == SBT_ARMED;
            else
               SbtPushSetup(m_waitingGap, m);
           }
        }
      // SBT Model 5: the last bearish candle on the area of 1 before the BOS
      // (bearish: the last bullish one) is the SCOB, and a fair value gap
      // must follow it.
      if(m_settings.model5)
        {
         int sc = -1;
         for(int i = n - 1; i > l2; --i)
           {
            int w = i - m_first;
            if(!(bull ? SbtBearishCandle(m_window[w]) : SbtBullishCandle(m_window[w])) || !SbtOnArea(m_window[w], oneTop, oneBottom))
               continue;
            if(sc < 0 || (bull ? m_window[w].low < m_window[sc - m_first].low : m_window[w].high > m_window[sc - m_first].high))
               sc = i;
            if(!m_settings.blockExtreme) // the option: the lowest (highest) one on the area
               break;
           }
         SbtSetup m;
         m = base;
         m.model = 5;
         m.id = m_prefix + "m5:" + dirName + ":" + time1;
         if(sc >= 0 && !Known(m.id))
           {
            SbtCandle x;
            x = m_window[sc - m_first];
            SbtSetPoint(m.demand, x.openTime, bull ? x.low : x.high, sc);
            m.demandLow = x.low;
            m.demandHigh = x.high;
            m.zoneTime = x.openTime;
            m.zoneTop = x.high;
            m.zoneBottom = x.low;
            SbtNotApplied(m, overlap);
            if(conditions && Mitigated(sc, x.high, x.low, n, bull))
               SbtNotApplied(m, "the SCOB zone was already tested before the BOS (mitigated)");
            if(sc + 2 <= n)
               ArmModel4(m, sc + 2, sc + 2, events);
            else
               SbtPushSetup(m_waitingGap, m);
           }
        }
      // SBT Models 7A and 7B: the area of 2, already tested before the BOS
      // (price left it and came back into it).
      if((m_settings.model7a || m_settings.model7b || m_settings.model10) && z >= 0)
        {
         bool left = false, tested = false;
         for(int i = z + 1; i < n && !tested; ++i)
           {
            bool inZone = bull ? m_window[i - m_first].low <= zTop : m_window[i - m_first].high >= zBottom;
            if(!inZone)
               left = true;
            else
               if(left)
                  tested = true;
           }
         // Model 10's mitigation: that test, its lowest low (bearish: its
         // highest high) after the price had left the area.
         double mitigation = 0;
           {
            bool away = false;
            for(int i = z + 1; i < n; ++i)
              {
               int w = i - m_first;
               bool inZone = bull ? m_window[w].low <= zTop : m_window[w].high >= zBottom;
               if(!inZone)
                  away = true;
               else
                  if(away)
                     mitigation = mitigation == 0 ? (bull ? m_window[w].low : m_window[w].high)
                                  : (bull ? SbtMin(mitigation, m_window[w].low) : SbtMax(mitigation, m_window[w].high));
              }
           }
         SbtSetup m;
         m = base;
         m.zoneTime = m_window[z - m_first].openTime;
         m.zoneTop = zTop;
         m.zoneBottom = zBottom;
         if(tested && m_settings.model7a)
           {
            m.model = 71;
            m.id = m_prefix + "m7a:" + dirName + ":" + time1;
            if(!Known(m.id))
               Arm(m, events);
           }
         if(tested && m_settings.model7b)
           {
            // The IDM order block: an opposite candle above the area of 2,
            // before the BOS, whose high (bearish: low) a later candle
            // closed beyond; the one nearest the area.
            int ob = -1;
            for(int i = z + 1; i < n; ++i)
              {
               int w = i - m_first;
               if(bull ? !SbtBearishCandle(m_window[w]) : !SbtBullishCandle(m_window[w]))
                  continue;
               if(bull ? m_window[w].low <= zTop : m_window[w].high >= zBottom)
                  continue;
               bool taken = false;
               for(int k = i + 1; k <= n && !taken; ++k)
                  taken = bull ? m_window[k - m_first].close > m_window[w].high : m_window[k - m_first].close < m_window[w].low;
               if(taken && (ob < 0 || (bull ? m_window[w].low < m_window[ob - m_first].low : m_window[w].high > m_window[ob - m_first].high)))
                  ob = i;
              }
            m.model = 72;
            m.id = m_prefix + "m7b:" + dirName + ":" + time1;
            if(ob >= 0 && !Known(m.id))
              {
               SbtCandle x;
               x = m_window[ob - m_first];
               m.induced = true;
               m.inducedByOb = true;
               SbtSetPoint(m.inducement, x.openTime, bull ? x.low : x.high, ob);
               m.inducementTop = x.high;
               m.inducementBottom = x.low;
               Arm(m, events);
              }
           }
         // SBT Model 10: a PD array tested at the area of 2 (the test above)
         // or one of the setup's side overlapping it, and the previous PD array
         // below it (bearish: above), the nearest unbroken one.
         if(m_settings.model10)
           {
            bool pd = tested;
            int next = -1;
            for(int k = 0; k < ArraySize(arrays); ++k)
              {
               if(arrays[k].bullish != bull || arrays[k].broken)
                  continue;
               if(arrays[k].top >= zBottom && arrays[k].bottom <= zTop)
                  pd = true;
               if(arrays[k].kind == SBT_PD_GAP && arrays[k].filled)
                  continue;
               if(bull ? arrays[k].top >= zBottom : arrays[k].bottom <= zTop)
                 {
                  // One that starts right where Level 2's wick ended lies beyond the area.
                  if(!m_settings.zoneAtTwo || (bull ? arrays[k].top > zBottom : arrays[k].bottom < zTop))
                     continue;
                 }
               if(next < 0 || (bull ? arrays[k].top > arrays[next].top : arrays[k].bottom < arrays[next].bottom))
                  next = k;
              }
            SbtSetup t;
            t = base;
            t.zoneTime = m_window[z - m_first].openTime;
            t.zoneTop = zTop;
            t.zoneBottom = zBottom;
            t.model = 10;
            t.id = m_prefix + "m10:" + dirName + ":" + time1;
            // It waits for the previous PD array, or for a sweep of the
            // mitigation (then it needs no previous PD array).
            if(pd && (next >= 0 || mitigation > 0) && !Known(t.id))
              {
               if(next >= 0)
                 {
                  t.gapTop = arrays[next].top;
                  t.gapBottom = arrays[next].bottom;
                  t.gapTime = arrays[next].time;
                 }
               t.mitigation = mitigation;
               Arm(t, events);
              }
           }
        }
      // SBT Models 8A, 8B and 9: the area of 1 with no PD array on it or
      // overlapping it: no fair value gap, order block or demand (supply)
      // zone of the setup's side from around Level 1 on, and no opposite
      // candle on it between Level 2 and the BOS (Models 2 and 5).
      if(m_settings.model8a || m_settings.model8b || m_settings.model9)
        {
         bool pd = false;
         for(int k = 0; k < ArraySize(arrays); ++k)
           {
            if(arrays[k].bullish == bull && !arrays[k].broken && arrays[k].index >= one.index - 2
               && arrays[k].top >= oneBottom && arrays[k].bottom <= oneTop)
               pd = true;
           }
         for(int i = l2 + 1; i < n && !pd; ++i)
            pd = (bull ? SbtBearishCandle(m_window[i - m_first]) : SbtBullishCandle(m_window[i - m_first])) && SbtOnArea(m_window[i - m_first], oneTop, oneBottom);
         SbtSetup m;
         m = base;
         m.zoneTime = oneCandle.openTime;
         m.zoneTop = oneTop;
         m.zoneBottom = oneBottom;
         if(!pd && m_settings.model8a)
           {
            m.model = 81;
            m.id = m_prefix + "m8a:" + dirName + ":" + time1;
            if(!Known(m.id))
               Arm(m, events);
           }
         if(!pd && m_settings.model8b)
           {
            m.model = 82;
            m.id = m_prefix + "m8b:" + dirName + ":" + time1;
            if(!Known(m.id))
               Arm(m, events);
           }
         if(!pd && m_settings.model9)
           {
            // The previous PD array: the nearest unbroken one of the setup's
            // side below the area of 1 (bearish: above), not beyond Level 2.
            int next = -1;
            for(int k = 0; k < ArraySize(arrays); ++k)
              {
               if(arrays[k].bullish != bull || arrays[k].broken || (arrays[k].kind == SBT_PD_GAP && arrays[k].filled) || arrays[k].index < l2 - 3)
                  continue;
               if(bull ? (arrays[k].top >= oneBottom || arrays[k].bottom < base.level2.price)
                  : (arrays[k].bottom <= oneTop || arrays[k].top > base.level2.price))
                  continue;
               if(next < 0 || (bull ? arrays[k].top > arrays[next].top : arrays[k].bottom < arrays[next].bottom))
                  next = k;
              }
            m.model = 9;
            m.id = m_prefix + "m9:" + dirName + ":" + time1;
            if(next >= 0 && !Known(m.id))
              {
               m.gapTop = arrays[next].top;
               m.gapBottom = arrays[next].bottom;
               m.gapTime = arrays[next].time;
               Arm(m, events);
              }
           }
        }
      if(!m_settings.model1)
         continue;
      SbtSetup s;
      s = base;
      s.id = m_prefix + dirName + ":" + time1;
      if(Known(s.id))
         continue;
      if(z < 0)
        {
         s.status = SBT_INVALIDATED;
         s.note = bull ? "no bearish candle at Level 2" : "no bullish candle at Level 2";
         SbtPushSetup(setups, s);
         Emit("invalidated", s, events);
         continue;
        }
      s.zoneTime = m_window[z - m_first].openTime;
      s.zoneTop = zTop;
      s.zoneBottom = zBottom;
      SbtNotApplied(s, overlap);
      if(conditions && Mitigated(z, zTop, zBottom, n, bull))
         SbtNotApplied(s, "the Level 2 zone was already tested before the BOS (mitigated)");
      if(fourMade && s.status != SBT_INVALIDATED)
        {
         SbtNotApplied(s, "Model 4's structure: a fair value gap followed the MCOB");
         s.standby = true; // armed again if Model 4 is invalidated
        }
      Add(s, events);
     }
  }

// A setup found at a BOS: armed, or, when one of the trader's conditions
// says the model does not apply, recorded as invalidated with the reason.
void CSbtEngine::Add(const SbtSetup &setup, SbtEvent &events[])
  {
   SbtSetup m;
   m = setup;
   if(m.status != SBT_INVALIDATED)
      m.status = SBT_ARMED;
   MarkPrevious(m);
   SbtPushSetup(setups, m);
   Emit(m.status == SBT_INVALIDATED ? "invalidated" : "armed", m, events);
  }

// The previous PD array of a setup, where its stop sits: Models 9 and 10 the
// one they wait for; every other model the nearest unbroken one of its side
// beyond its zone (bullish: below it; bearish: above it), a fair value gap
// not yet filled. None: the stop stays beyond the zone (SbtPlannedStop).
void CSbtEngine::MarkPrevious(SbtSetup &s)
  {
   bool bull = s.direction == SBT_BULLISH;
   if(s.model == 9 || s.model == 10)
     {
      if(s.gapTop > s.gapBottom)
        {
         s.previousTop = s.gapTop;
         s.previousBottom = s.gapBottom;
         s.previousTime = s.gapTime;
        }
      return;
     }
   if(m_settings.stopNearest && m_settings.stopFarEdge)
     {
      MarkNearest(s);
      return;
     }
   int next = -1;
   for(int k = 0; k < ArraySize(arrays); ++k)
     {
      if(arrays[k].bullish != bull || arrays[k].broken || (arrays[k].kind == SBT_PD_GAP && arrays[k].filled))
         continue;
      if(bull ? arrays[k].top >= s.zoneBottom : arrays[k].bottom <= s.zoneTop)
         continue;
      if(next < 0 || (bull ? arrays[k].top > arrays[next].top : arrays[k].bottom < arrays[next].bottom))
         next = k;
     }
   if(next >= 0)
     {
      s.previousTop = arrays[next].top;
      s.previousBottom = arrays[next].bottom;
      s.previousTime = arrays[next].time;
     }
  }

// The Level 2 zone of the candle that marks it: from its low up to its high or
// the top of its body (bearish: from its high down to its low or the bottom
// of its body), by zoneBody.
void CSbtEngine::MarkZone(const SbtCandle &zc, bool bull, double &zTop, double &zBottom)
  {
   if(bull)
     {
      zBottom = zc.low;
      zTop = m_settings.zoneBody ? SbtMax(zc.open, zc.close) : zc.high;
     }
   else
     {
      zTop = zc.high;
      zBottom = m_settings.zoneBody ? SbtMin(zc.open, zc.close) : zc.low;
     }
  }

// The website's option (SbtSettings::stopNearest): the stop goes beyond the
// nearest structure whose far side is past the zone (bullish: below it): a PD
// array of the setup's side, also one that overlaps the zone, Model 2's own
// order block (the last opposite candle before the BOS), a swing low
// (bearish: high) or Level 2. One the price has traded through since, by a
// wick too, does not count. At the area of 2 the zone reaches to Level 2.
void CSbtEngine::MarkNearest(SbtSetup &s)
  {
   bool bull = s.direction == SBT_BULLISH;
   double edge = bull ? s.zoneBottom : s.zoneTop;
   if(s.model == 1 || s.model == 71 || s.model == 72)
      edge = bull ? SbtMin(edge, s.level2.price) : SbtMax(edge, s.level2.price);
   s.previousTop = 0;
   s.previousBottom = 0;
   s.previousTime = 0;
   s.previousKind = "";
   if(s.model == 2)
      ConsiderStop(s, edge, s.demandHigh, s.demandLow, s.demand.time, s.demand.index, "order_block");
   for(int k = 0; k < ArraySize(arrays); ++k)
     {
      if(arrays[k].bullish == bull && !arrays[k].broken && !(arrays[k].kind == SBT_PD_GAP && arrays[k].filled))
         ConsiderStop(s, edge, arrays[k].top, arrays[k].bottom, arrays[k].time, arrays[k].index, SbtPdName(arrays[k].kind, arrays[k].bullish));
     }
   ConsiderSwing(s, edge, s.level2);
   for(int w = 0; w < ArraySize(swings); ++w)
     {
      if(swings[w].high != bull)
         ConsiderSwing(s, edge, swings[w].point);
     }
  }

// One structure for the stop: kept when its far side is past 'edge', nearer
// than the one kept so far, and no candle since has traded through it.
void CSbtEngine::ConsiderStop(SbtSetup &s, double edge, double top, double bottom, long time, int index, string kind)
  {
   bool bull = s.direction == SBT_BULLISH;
   double far = bull ? bottom : top;
   if(top <= bottom || (bull ? far >= edge : far <= edge))
      return;
   if(s.previousKind != "" && (bull ? far <= s.previousBottom : far >= s.previousTop))
      return;
   for(int i = (index + 1 > m_first ? index + 1 : m_first); i < m_count; ++i)
     {
      if(bull ? m_window[i - m_first].low < far : m_window[i - m_first].high > far)
         return;
     }
   s.previousTop = top;
   s.previousBottom = bottom;
   s.previousTime = time;
   s.previousKind = kind;
  }

// A swing point as such a structure: the candle that made it.
void CSbtEngine::ConsiderSwing(SbtSetup &s, double edge, const SbtPoint &p)
  {
   if(!InWindow(p.index))
      return;
   int i = p.index - m_first;
   ConsiderStop(s, edge, m_window[i].high, m_window[i].low, p.time, p.index, s.direction == SBT_BULLISH ? "low" : "high");
  }

// Arms a Model 3 setup when a fair value gap whose third candle is one of
// 'from'..'to' (engine indexes) overlaps the area of 1. False when none does.
bool CSbtEngine::ArmModel3(const SbtSetup &setup, int from, int to, SbtEvent &events[])
  {
   SbtSetup m;
   m = setup;
   bool bull = m.direction == SBT_BULLISH;
   double minGap = m_settings.minGapAtr * m_atr;
   for(int i = to; i >= from; --i)
     {
      if(!InWindow(i - 2) || !InWindow(i))
         continue;
      SbtCandle a, c;
      a = m_window[i - 2 - m_first];
      c = m_window[i - m_first];
      double bottom = bull ? a.high : c.high;
      double top = bull ? c.low : a.low;
      if(top - bottom <= SbtMax(minGap, 0.0) || top <= bottom)
         continue;
      if(top < m.zoneBottom || bottom > m.zoneTop)
         continue; // does not overlap the area of 1
      m.gapTop = top;
      m.gapBottom = bottom;
      m.gapTime = m_window[i - 1 - m_first].openTime;
      m.updated = c.openTime;
      Add(m, events);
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
bool CSbtEngine::ArmModel4(const SbtSetup &setup, int from, int to, SbtEvent &events[])
  {
   SbtSetup m;
   m = setup;
   bool bull = m.direction == SBT_BULLISH;
   int mc = m.demand.index;
   for(int i = SbtMaxInt(from, mc + 2); i <= to; ++i)
     {
      if(!InWindow(i - 2) || !InWindow(i))
         continue;
      SbtCandle a, c;
      a = m_window[i - 2 - m_first];
      c = m_window[i - m_first];
      double bottom = bull ? a.high : c.high;
      double top = bull ? c.low : a.low;
      if(top <= bottom || top - bottom <= m_settings.minGapAtr * m_atr)
         continue;
      m.gapTop = top;
      m.gapBottom = bottom;
      m.gapTime = m_window[i - 1 - m_first].openTime;
      m.updated = c.openTime;
      Add(m, events);
      return true;
     }
   return false;
  }

// A setup's end: its status and the reason, as an event.
void CSbtEngine::EndSetup(SbtSetup &s, const SbtCandle &c, ENUM_SBT_STATUS status, string why, SbtEvent &events[])
  {
   s.status = status;
   s.note = why;
   s.outcomeTime = c.openTime;
   Emit(SbtStatusName(status), s, events);
  }

void CSbtEngine::Advance(SbtSetup &s, int self, const SbtCandle &c, SbtEvent &events[])
  {
   int n = m_count - 1;
   bool bull = s.direction == SBT_BULLISH;
   // Level 3 follows the leg after the BOS until a valid pullback confirms
   // it (a close beyond the far side of the candle that made it), the
   // external way. A candle that reaches the zone without a new extreme
   // confirms it too: the turn is plain.
   bool newExtreme = bull ? c.high > s.level3.price : c.low < s.level3.price;
   bool reached = bull ? c.low <= s.zoneTop : c.high >= s.zoneBottom;
   bool pullback = InWindow(s.level3.index)
                   && (bull ? c.close < m_window[s.level3.index - m_first].low : c.close > m_window[s.level3.index - m_first].high);
   double body = s.level3Body;
   if(newExtreme && !s.level3Confirmed)
     {
      SbtSetPoint(s.level3, c.openTime, bull ? c.high : c.low, n);
      s.level3Body = SbtBodyEdge(c, bull);
      // 7A/8A: the support must come after Level 3; one made earlier in
      // the leg does not count once the leg makes a new extreme.
      if((s.model == 71 || s.model == 81) && s.induced && !s.inducedByOb)
        {
         s.induced = false;
         SbtClearPoint(s.inducement);
         s.pullbackIndex = -1;
        }
     }
   else
      if(!s.level3Confirmed && (pullback || reached))
        {
         // Once confirmed, Level 3 (the target) stays where it is.
         s.level3Confirmed = true;
        }
      else
         if(newExtreme && m_settings.level3Follows)
           {
            // The website's option (SbtSettings::level3Follows): the leg went
            // on after that pullback, before any test of the zone. Its new
            // extreme is Level 3; what the pullback left (an inducement) stands.
            SbtSetPoint(s.level3, c.openTime, bull ? c.high : c.low, n);
           }
   // The same option: the target is the furthest body of the leg, which need
   // not be that of the candle with the furthest wick. A candle that comes
   // back to the zone counts with its open only: the rest is the test.
   if(m_settings.level3Follows)
      s.level3Body = SbtFurtherBody(body, reached && !newExtreme ? c.open : SbtBodyEdge(c, bull), bull);
   // The nearest structure for the stop, read again once the BOS candle's own
   // gap is complete, and at the test.
   if(m_settings.stopNearest && (n == s.bos.index + 1 || reached))
      MarkPrevious(s);
   s.updated = c.openTime;
   // Models 9 and 10 wait for the previous PD array.
   bool nine = s.model == 9 || s.model == 10;
   // Models 8A, 8B and 9: a fair value gap the BOS candle leaves on the area
   // of 1 is a PD array there (complete now, one candle after the BOS).
   if((s.model == 81 || s.model == 82 || s.model == 9) && n == s.bos.index + 1 && InWindow(n - 2))
     {
      SbtCandle a;
      a = m_window[n - 2 - m_first];
      double bottom = bull ? a.high : c.high, top = bull ? c.low : a.low;
      if(top > bottom && top >= s.zoneBottom && bottom <= s.zoneTop)
        {
         EndSetup(s, c, SBT_INVALIDATED, "a fair value gap is on the area of 1", events);
         return;
        }
     }
   // The inducement: a support (bearish: a resistance) the pullback makes
   // above the zone (7A, 8A), or an IDM order block above it in the leg to
   // Level 3 (8B). Model 9 watches for both: either one ends it. Only a
   // candle that does not reach the zone can confirm one.
   bool wantSupport = s.model == 71 || s.model == 81 || nine;
   bool wantOb = s.model == 82 || nine;
   bool aboveZone = bull ? c.low > s.zoneTop : c.high < s.zoneBottom;
   if(!s.induced && wantSupport)
     {
      if(newExtreme)
        {
         s.pullbackIndex = -1;
        }
      else
        {
         if(s.pullbackIndex >= 0 && InWindow(s.pullbackIndex) && !reached)
           {
            SbtCandle p;
            p = m_window[s.pullbackIndex - m_first];
            if(bull ? c.close > p.high : c.close < p.low)
              {
               s.induced = true;
               s.inducedByOb = false;
               SbtSetPoint(s.inducement, p.openTime, bull ? p.low : p.high, s.pullbackIndex);
               s.inducementTop = p.high;
               s.inducementBottom = p.low;
              }
           }
         if(!s.induced && aboveZone
            && (s.pullbackIndex < 0 || !InWindow(s.pullbackIndex)
                || (bull ? c.low < m_window[s.pullbackIndex - m_first].low : c.high > m_window[s.pullbackIndex - m_first].high)))
            s.pullbackIndex = n;
        }
     }
   if(!s.induced && wantOb)
     {
      if(s.obCandidate >= 0 && InWindow(s.obCandidate) && newExtreme)
        {
         SbtCandle x;
         x = m_window[s.obCandidate - m_first];
         if(bull ? c.close > x.high : c.close < x.low)
           {
            s.induced = true;
            s.inducedByOb = true;
            SbtSetPoint(s.inducement, x.openTime, bull ? x.low : x.high, s.obCandidate);
            s.inducementTop = x.high;
            s.inducementBottom = x.low;
           }
        }
      if(!s.induced && aboveZone && (bull ? SbtBearishCandle(c) : SbtBullishCandle(c)))
         s.obCandidate = n;
     }
   if(nine)
     {
      if(s.induced)
        {
         string why = s.inducedByOb ? "an order block" : (bull ? "a support" : "a resistance");
         why += bull ? " formed above the " : " formed below the ";
         why += SbtZoneName(s);
         why += ": an inducement (Model ";
         why += s.model == 10 ? "7" : "8";
         why += ")";
         EndSetup(s, c, SBT_INVALIDATED, why, events);
         return;
        }
      bool pdRange = s.gapTop > s.gapBottom;
      if(pdRange && (bull ? c.close < s.gapBottom : c.close > s.gapTop))
        {
         EndSetup(s, c, SBT_INVALIDATED, bull ? "a candle closed below the previous PD array" : "a candle closed above the previous PD array", events);
         return;
        }
      // The website's option (SbtSettings::pdFirstTest): only the first test of
      // the previous PD array counts. A candle that reaches it and still makes
      // a new extreme of the leg was that test, and no entry (the engine does
      // not enter on a candle that carries the leg on): the PD array is
      // mitigated, and the price coming back to it is not the model's test.
      // Model 10 can still wait for a sweep of the mitigation, without it.
      if(m_settings.pdFirstTest && pdRange && !s.pdMitigated && newExtreme
         && (bull ? c.low <= s.gapTop : c.high >= s.gapBottom))
        {
         if(s.model != 10 || !(s.mitigation > 0))
           {
            string mitigated = "the previous PD array was tested by a candle that made a new ";
            mitigated += bull ? "high" : "low";
            mitigated += ": it is mitigated";
            EndSetup(s, c, SBT_INVALIDATED, mitigated, events);
            return;
           }
         s.pdMitigated = true;
        }
      // A mitigated PD array is no longer waited for.
      bool hasPd = pdRange && !s.pdMitigated;
      bool pdTouch = hasPd && (bull ? c.low <= s.gapTop : c.high >= s.gapBottom);
      bool outside = bull ? c.close < s.zoneBottom : c.close > s.zoneTop;
      // A close beyond the far edge of the area is not "within" it.
      bool beyond = bull ? c.close > s.zoneTop : c.close < s.zoneBottom;
      if(s.level3Confirmed && !newExtreme)
        {
         s.pdTouched = s.pdTouched || pdTouch;
         // Model 10: the price sweeps beyond the mitigation (the test of the
         // area of 2 before the BOS).
         if(s.model == 10 && s.mitigation > 0 && (bull ? c.low < s.mitigation : c.high > s.mitigation))
           {
            s.swept = true;
            s.sweepExtreme = s.sweepExtreme == 0 ? (bull ? c.low : c.high)
                             : (bull ? SbtMin(s.sweepExtreme, c.low) : SbtMax(s.sweepExtreme, c.high));
           }
         bool byPd = hasPd && s.pdTouched && (pdTouch || s.closedOutside);
         if(outside)
           {
            s.closedOutside = true;
           }
         else
            if((!beyond || m_settings.wickTest) && (byPd || s.swept))
              {
               // 1st condition: the wick into the PD array closed within the
               // area of 1; 2nd: a close back in the area after closing beyond it;
               // Model 10 also: a close in the area of 2 after the mitigation was swept.
               SbtSetPoint(s.retest, c.openTime, c.close, n);
               ConfirmationsFor(s, c);
               s.target = SbtLevel3Target(s);
               s.stop = SbtPlannedStop(s, m_settings.stopBufferAtr * m_atr, m_settings.stopFarEdge);
               if(!byPd) // the sweep: beyond it, the area of 2 and Level 2
                 {
                  double buffer = m_settings.stopBufferAtr * m_atr;
                  s.stop = bull ? SbtMin(SbtMin(s.zoneBottom, s.level2.price), s.sweepExtreme) - buffer
                           : SbtMax(SbtMax(s.zoneTop, s.level2.price), s.sweepExtreme) + buffer;
                 }
               double risk = bull ? c.close - s.stop : s.stop - c.close;
               s.rewardRisk = risk > 0 ? (bull ? s.target - c.close : c.close - s.target) / risk : 0;
               FixedExits(s, c.close);
               s.status = SBT_TRIGGERED;
               Emit("triggered", s, events);
               return;
              }
        }
      if(n - s.bos.index > m_settings.maxArmedCandles)
        {
         string what = s.model == 10 && s.mitigation > 0
                       ? (hasPd ? "no test of the previous PD array or sweep of the mitigation" : "no sweep of the mitigation")
                       : "no test of the previous PD array";
         EndSetup(s, c, SBT_EXPIRED, what + " within " + IntegerToString(m_settings.maxArmedCandles) + " candles", events);
        }
      return;
     }
   // Entry on the first touch of the zone (touchEntry): before the candle
   // closed, so a close through the zone after the touch is the open trade's
   // business (its stop), not an invalidation.
   if(m_settings.touchEntry && Touch(s, self, c, n, newExtreme, events))
      return;
   // A close through the zone ends it, retest or not.
   if(bull ? c.close < s.zoneBottom : c.close > s.zoneTop)
     {
      s.status = SBT_INVALIDATED;
      s.note = (bull ? "a candle closed below the " : "a candle closed above the ") + SbtZoneName(s);
      s.outcomeTime = c.openTime;
      Emit("invalidated", s, events);
      return;
     }
   // The test is a candle that CLOSES inside the latest order block or fair
   // value gap of the setup: its zone, or for Models 3 to 5 also the gap. A
   // candle that only touches it and closes outside is waited past (it is
   // not the test); one that closes through the zone ended it above.
   bool hasGap = s.model >= 3 && s.model <= 5 && s.gapTop > s.gapBottom;
   // With wickTest (the website's), the touch is the test wherever the
   // candle closes, short of through the zone (that ended it above).
   bool closesIn = m_settings.wickTest
                   || (bull ? c.close <= s.zoneTop : c.close >= s.zoneBottom)
                   || (hasGap && c.close >= s.gapBottom && c.close <= s.gapTop);
   bool tested = reached && closesIn;
   // Model 3: Level 3 is the leg after the break, a new extreme made after
   // the BOS candle. The area of 1 tested before there is one (the market
   // back at it right after the BOS candle) is not the model's test.
   if(s.model == 3 && tested && !newExtreme && s.level3.index <= s.bos.index)
     {
      EndSetup(s, c, SBT_INVALIDATED, "the area of 1 was tested before Level 3 formed (no leg after the BOS)", events);
      return;
     }
   // Condition 3 (Models 1 to 5): only the first test of the zone counts. A
   // candle that reached it while still making a new extreme was that test
   // (with testAfterLeave, the website's, only once the price had left the zone).
   bool upToFive = s.model >= 1 && s.model <= 5;
   if(upToFive && m_settings.conditions && reached && newExtreme
      && (!m_settings.testAfterLeave || LeftZone(s, n)))
      s.testedOnce = true;
   if(s.level3Confirmed && tested && !newExtreme)
     {
      if(upToFive && m_settings.conditions && s.testedOnce)
        {
         EndSetup(s, c, SBT_INVALIDATED, "the market came back to the " + SbtZoneName(s) + " a second time", events);
         return;
        }
      // Models 7 and 8: the zone is tested only after the inducement formed.
      if((s.model == 71 || s.model == 72 || s.model == 81 || s.model == 82) && !s.induced)
        {
         string what = (s.model == 72 || s.model == 82) ? "an order block" : (bull ? "a support" : "a resistance");
         EndSetup(s, c, SBT_INVALIDATED, "the " + SbtZoneName(s) + " was tested before " + what + " formed above it", events);
         return;
        }
      SbtSetPoint(s.retest, c.openTime, c.close, n);
      ConfirmationsFor(s, c);
      s.target = SbtLevel3Target(s);
      // Past the zone and Level 2 (a wick below the zone candle is part of the structure).
      s.stop = SbtPlannedStop(s, m_settings.stopBufferAtr * m_atr, m_settings.stopFarEdge);
      // Model 1 without a previous PD array: also past the testing candle's
      // own wick (the trader's pictures put the stop beyond the whole retest).
      if(s.model == 1 && !(s.previousTop > s.previousBottom))
         s.stop = bull ? SbtMin(s.stop, c.low - m_settings.stopBufferAtr * m_atr)
                  : SbtMax(s.stop, c.high + m_settings.stopBufferAtr * m_atr);
      double risk = bull ? c.close - s.stop : s.stop - c.close;
      s.rewardRisk = risk > 0 ? (bull ? s.target - c.close : c.close - s.target) / risk : 0;
      FixedExits(s, c.close);
      if(m_settings.requirePdArray && ArraySize(s.confirmations) == 0)
        {
         s.status = SBT_SKIPPED;
         s.note = bull ? "no PD array (FVG, order block, demand) at or below Level 2 confirms the retest"
                  : "no PD array (FVG, order block, supply) at or above Level 2 confirms the retest";
         s.outcomeTime = c.openTime;
         Emit("skipped", s, events);
         return;
        }
      s.status = SBT_TRIGGERED;
      Emit("triggered", s, events);
      return;
     }
   if(n - s.bos.index > m_settings.maxArmedCandles)
     {
      s.status = SBT_EXPIRED;
      s.note = "no retest within " + IntegerToString(m_settings.maxArmedCandles) + " candles";
      s.outcomeTime = c.openTime;
      Emit("expired", s, events);
     }
  }

// The first touch of the zone's near edge (SbtSettings::touchEntry): the trade
// opens at that price, as a resting order would, or at the candle's open when
// it opened inside the zone already. The model's own conditions are checked at
// the touch: Level 3 confirmed and no new extreme, Model 3's leg after the
// BOS, only the first test (condition 3), Models 7 and 8 the inducement
// first. The stop sits beyond the zone and Level 2 (the touching candle's own
// wick is not known yet). False when the candle does not touch the zone.
bool CSbtEngine::Touch(SbtSetup &s, int self, const SbtCandle &c, int n, bool newExtreme, SbtEvent &events[])
  {
   bool bull = s.direction == SBT_BULLISH;
   bool reached = bull ? c.low <= s.zoneTop : c.high >= s.zoneBottom;
   if(!reached || newExtreme || !s.level3Confirmed)
      return false;
   if(s.model == 3 && s.level3.index <= s.bos.index)
     {
      s.updated = c.openTime;
      EndSetup(s, c, SBT_INVALIDATED, "the area of 1 was tested before Level 3 formed (no leg after the BOS)", events);
      return true;
     }
   bool upToFive = s.model >= 1 && s.model <= 5;
   if(upToFive && m_settings.conditions && s.testedOnce)
     {
      s.updated = c.openTime;
      EndSetup(s, c, SBT_INVALIDATED, "the market came back to the " + SbtZoneName(s) + " a second time", events);
      return true;
     }
   if((s.model == 71 || s.model == 72 || s.model == 81 || s.model == 82) && !s.induced)
     {
      string what = (s.model == 72 || s.model == 82) ? "an order block" : (bull ? "a support" : "a resistance");
      s.updated = c.openTime;
      EndSetup(s, c, SBT_INVALIDATED, "the " + SbtZoneName(s) + " was tested before " + what + " formed above it", events);
      return true;
     }
   double price = bull ? SbtMin(c.open, s.zoneTop) : SbtMax(c.open, s.zoneBottom);
   SbtSetPoint(s.retest, c.openTime, price, n);
   ConfirmationsFor(s, c);
   s.target = SbtLevel3Target(s);
   s.stop = SbtPlannedStop(s, m_settings.stopBufferAtr * m_atr, m_settings.stopFarEdge);
   if(m_settings.requirePdArray && ArraySize(s.confirmations) == 0)
     {
      s.updated = c.openTime;
      EndSetup(s, c, SBT_SKIPPED, bull ? "no PD array (FVG, order block, demand) at or below Level 2 confirms the retest"
               : "no PD array (FVG, order block, supply) at or above Level 2 confirms the retest", events);
      return true;
     }
   SbtCandle at;
   at = c;
   at.open = price; // the entry
   Enter(s, self, at, events);
   return true;
  }

// The fixed exits (SbtSettings::fixedStop, fixedTarget), measured from 'entry':
// the close of the retest for the plan, the next candle's open at the entry.
void CSbtEngine::FixedExits(SbtSetup &s, double entry)
  {
   bool bull = s.direction == SBT_BULLISH;
   if(m_settings.fixedStop > 0)
      s.stop = bull ? entry - m_settings.fixedStop : entry + m_settings.fixedStop;
   if(m_settings.fixedTarget > 0)
      s.target = bull ? entry + m_settings.fixedTarget : entry - m_settings.fixedTarget;
   double risk = bull ? entry - s.stop : s.stop - entry;
   s.rewardRisk = risk > 0 ? (bull ? s.target - entry : entry - s.target) / risk : 0;
  }

void CSbtEngine::Enter(SbtSetup &s, int self, const SbtCandle &e, SbtEvent &events[])
  {
   bool bull = s.direction == SBT_BULLISH;
   s.entry = e.open;
   FixedExits(s, e.open);
   s.entryTime = e.openTime;
   s.updated = e.openTime;
   s.intrabar = false;
   double risk = bull ? s.entry - s.stop : s.stop - s.entry;
   double reward = bull ? s.target - s.entry : s.entry - s.target;
   s.rewardRisk = risk > 0 && reward > 0 ? reward / risk : 0;
   string why = "";
   if(reward <= 0)
      why = "the entry candle opened at or beyond the target (Level 3's body)";
   else
      if(risk <= 0)
         why = "the entry candle opened beyond the stop";
   // No reward/risk minimum: a setup the rules made is entered whatever its
   // reward/risk (only an entry already beyond the target or the stop,
   // which cannot be a trade, is skipped).
   if(why != "")
     {
      s.status = SBT_SKIPPED;
      s.note = why;
      s.outcomeTime = e.openTime;
      Emit("skipped", s, events);
      return;
     }
   // One trade per structure: another model already entered the identical
   // trade (the same entry candle, stop and target) on it.
   for(int o = 0; o < ArraySize(setups); ++o)
     {
      if(o != self && setups[o].direction == s.direction && setups[o].entryTime == s.entryTime && SbtWasEntered(setups[o].status)
         && MathAbs(setups[o].stop - s.stop) < 1e-9 && MathAbs(setups[o].target - s.target) < 1e-9)
        {
         s.status = SBT_SKIPPED;
         s.note = "the same trade as SBT Model " + SbtModelLabel(setups[o].model) + " (one trade per structure)";
         s.outcomeTime = e.openTime;
         Emit("skipped", s, events);
         return;
        }
     }
   s.status = SBT_ENTERED;
   s.historical = !m_live;
   Emit("entered", s, events);
   // A closed entry candle happened after the entry: its whole range counts.
   if(e.closed)
      Outcome(s, e, true, events);
  }

void CSbtEngine::Outcome(SbtSetup &s, const SbtCandle &c, bool closed, SbtEvent &events[])
  {
   bool bull = s.direction == SBT_BULLISH;
   // Within one candle the order of high and low is unknown: the stop is
   // assumed to come first.
   bool stop = bull ? c.low <= s.stop : c.high >= s.stop;
   bool target = bull ? c.high >= s.target : c.low <= s.target;
   if(!stop && !target)
      return;
   s.status = stop ? SBT_STOPPED : SBT_TARGET;
   s.outcomeTime = c.openTime;
   s.updated = c.openTime;
   Emit(stop ? "stopped" : "target", s, events);
  }

// The PD arrays that confirm a retest (into s.confirmations): unbroken, of the
// setup's side, at or below the zone (bearish: at or above it), reached by
// the retest; nearest to the zone first, at most 4.
void CSbtEngine::ConfirmationsFor(SbtSetup &s, const SbtCandle &r)
  {
   SbtPdArray found[];
   bool bull = s.direction == SBT_BULLISH;
   double reach = m_settings.pdDistanceAtr * m_atr;
   double slack = 0.1 * m_atr;
   int n = m_count - 1;
   for(int k = 0; k < ArraySize(arrays); ++k)
     {
      if(arrays[k].bullish != bull || arrays[k].formed >= n || arrays[k].broken)
         continue;
      if(arrays[k].time == s.zoneTime)
         continue; // the zone's own candle is not an additional confirmation
      if(arrays[k].kind == SBT_PD_GAP && arrays[k].filled)
         continue;
      bool overlap = arrays[k].top >= s.zoneBottom && arrays[k].bottom <= s.zoneTop;
      bool placed, reached;
      if(bull)
        {
         // At or below Level 2: its top no higher than the zone's, not too far under it.
         placed = arrays[k].top <= s.zoneTop + slack && arrays[k].top >= s.zoneBottom - reach;
         reached = r.low <= arrays[k].top || overlap;
         if(r.close < arrays[k].bottom)
            continue; // the retest closed through it
        }
      else
        {
         placed = arrays[k].bottom >= s.zoneBottom - slack && arrays[k].bottom <= s.zoneTop + reach;
         reached = r.high >= arrays[k].bottom || overlap;
         if(r.close > arrays[k].top)
            continue;
        }
      if(placed && reached)
        {
         int size = ArraySize(found);
         ArrayResize(found, size + 1, 16);
         found[size] = arrays[k];
        }
     }
   // Nearest to the zone first; a few are enough. (std::sort by the distance:
   // the order of equal distances is libstdc++'s.)
   int count = ArraySize(found);
   SbtSortItem order[];
   ArrayResize(order, count);
   for(int k = 0; k < count; ++k)
     {
      double dx = bull ? s.zoneTop - found[k].top : found[k].bottom - s.zoneBottom;
      order[k].key = MathAbs(dx);
      order[k].index = k;
     }
   SbtStdSort(order);
   int keep = count > 4 ? 4 : count;
   ArrayResize(s.confirmations, keep);
   for(int k = 0; k < keep; ++k)
      s.confirmations[k] = found[order[k].index];
  }

// A new PD array, unless the same one (kind, side, candle) is known already.
void CSbtEngine::AddArray(SbtPdArray &a, int n)
  {
   for(int k = 0; k < ArraySize(arrays); ++k)
     {
      if(arrays[k].kind == a.kind && arrays[k].bullish == a.bullish && arrays[k].index == a.index)
         return;
     }
   a.formed = n;
   int size = ArraySize(arrays);
   ArrayResize(arrays, size + 1, 16);
   arrays[size] = a;
  }

void CSbtEngine::DetectArrays(void)
  {
   if(m_atrCount < 5 || m_atr <= 0)
      return;
   int n = m_count - 1;
   SbtCandle c;
   c = m_window[n - m_first];
   // Fair value gaps: candle n-1 left a gap between candles n-2 and n.
   if(n - 2 >= m_first)
     {
      SbtCandle a, mid;
      a = m_window[n - 2 - m_first];
      mid = m_window[n - 1 - m_first];
      SbtPdArray gap;
      if(c.low > a.high && c.low - a.high >= m_settings.minGapAtr * m_atr)
        {
         SbtMakePd(gap, SBT_PD_GAP, true, c.low, a.high, mid.openTime, n - 1);
         AddArray(gap, n);
        }
      if(c.high < a.low && a.low - c.high >= m_settings.minGapAtr * m_atr)
        {
         SbtMakePd(gap, SBT_PD_GAP, false, a.low, c.high, mid.openTime, n - 1);
         AddArray(gap, n);
        }
     }
   // A displacement: a large body. Before it, an order block (the last
   // opposite candle) and a demand or supply zone (the small-bodied base).
   bool up = SbtBullishCandle(c) && SbtBody(c) >= m_settings.displacementAtr * m_atr;
   bool down = SbtBearishCandle(c) && SbtBody(c) >= m_settings.displacementAtr * m_atr;
   if(!up && !down)
      return;
   for(int j = n - 1; j >= n - 3 && j >= m_first; --j)
     {
      SbtCandle x;
      x = m_window[j - m_first];
      SbtPdArray ob;
      if(up && SbtBearishCandle(x) && c.close > x.high)
        {
         SbtMakePd(ob, SBT_PD_OB, true, x.high, x.low, x.openTime, j);
         AddArray(ob, n);
         break;
        }
      if(down && SbtBullishCandle(x) && c.close < x.low)
        {
         SbtMakePd(ob, SBT_PD_OB, false, x.high, x.low, x.openTime, j);
         AddArray(ob, n);
         break;
        }
     }
   int base = 0;
   double low = 0, high = 0;
   long time = 0;
   int first = n;
   for(int j = n - 1; j >= n - 3 && j >= m_first; --j)
     {
      SbtCandle x;
      x = m_window[j - m_first];
      if(SbtBody(x) > 0.5 * m_atr)
         break;
      double bodyHigh = SbtMax(x.open, x.close), bodyLow = SbtMin(x.open, x.close);
      if(base == 0)
        {
         low = up ? x.low : bodyLow;
         high = up ? bodyHigh : x.high;
        }
      else
        {
         low = SbtMin(low, up ? x.low : bodyLow);
         high = SbtMax(high, up ? bodyHigh : x.high);
        }
      ++base;
      time = x.openTime;
      first = j;
     }
   if(base > 0 && high > low)
     {
      SbtPdArray zone;
      SbtMakePd(zone, SBT_PD_ZONE, up, high, low, time, first);
      AddArray(zone, n);
     }
  }

void CSbtEngine::UpdateArrays(const SbtCandle &c)
  {
   int n = m_count - 1;
   for(int k = 0; k < ArraySize(arrays); ++k)
     {
      if(arrays[k].formed >= n)
         continue;
      if(arrays[k].bullish)
        {
         arrays[k].broken = arrays[k].broken || c.close < arrays[k].bottom;
         arrays[k].touched = arrays[k].touched || c.low <= arrays[k].top;
         if(arrays[k].kind == SBT_PD_GAP)
            arrays[k].filled = arrays[k].filled || c.low <= arrays[k].bottom;
        }
      else
        {
         arrays[k].broken = arrays[k].broken || c.close > arrays[k].top;
         arrays[k].touched = arrays[k].touched || c.high >= arrays[k].bottom;
         if(arrays[k].kind == SBT_PD_GAP)
            arrays[k].filled = arrays[k].filled || c.high >= arrays[k].top;
        }
     }
  }

void CSbtEngine::Trim(void)
  {
   int n = m_count - 1;
   // PD arrays: the ones that can still matter.
   int kept = 0;
   int size = ArraySize(arrays);
   for(int k = 0; k < size; ++k)
     {
      bool dead = arrays[k].broken || (arrays[k].kind == SBT_PD_GAP && arrays[k].filled);
      if(!(dead && n - arrays[k].formed > 50) && n - arrays[k].formed <= SBT_MAX_WINDOW)
        {
         if(kept != k)
            arrays[kept] = arrays[k];
         ++kept;
        }
     }
   ArrayResize(arrays, kept);
   if(kept > SBT_MAX_ARRAYS)
     {
      int drop = kept - SBT_MAX_ARRAYS;
      for(int k = drop; k < kept; ++k)
         arrays[k - drop] = arrays[k];
      ArrayResize(arrays, SBT_MAX_ARRAYS);
     }
   // Setups: every open one, and the newest finished ones.
   // (A Model 1 setup held back for a hand-over is still open.)
   int done = 0;
   size = ArraySize(setups);
   for(int k = 0; k < size; ++k)
      done += SbtOver(setups[k]) ? 1 : 0;
   int keep = SbtMaxInt(0, m_settings.keepFinished);
   if(done > keep)
     {
      int drop = done - keep;
      int w = 0;
      for(int k = 0; k < size; ++k)
        {
         if(drop > 0 && SbtOver(setups[k]))
           {
            --drop;
            continue;
           }
         if(w != k)
            setups[w] = setups[k];
         ++w;
        }
      ArrayResize(setups, w);
     }
   // Candles: back to the oldest external point or leg still watched, and
   // the Level 3 candle of every open setup, within limits.
   int need = n - SBT_MIN_WINDOW;
   if(m_extHigh.index >= 0)
      need = SbtMinInt(need, m_extHigh.index - m_settings.swingStrength - 1);
   if(m_extLow.index >= 0)
      need = SbtMinInt(need, m_extLow.index - m_settings.swingStrength - 1);
   if(m_legHigh.index >= 0)
      need = SbtMinInt(need, m_legHigh.index - m_settings.swingStrength - 1);
   if(m_legLow.index >= 0)
      need = SbtMinInt(need, m_legLow.index - m_settings.swingStrength - 1);
   for(int k = 0; k < ArraySize(setups); ++k)
     {
      if(SbtOver(setups[k]) || setups[k].level3.index < 0)
         continue;
      need = SbtMinInt(need, setups[k].level3.index);
     }
   need = SbtMaxInt(need, n - SBT_MAX_WINDOW);
   if(need > m_first)
     {
      int drop = need - m_first;
      int count = ArraySize(m_window);
      for(int k = drop; k < count; ++k)
         m_window[k - drop] = m_window[k];
      ArrayResize(m_window, count - drop, 512);
      m_first = need;
     }
   // An external point older than the window stays the structure; only a
   // setup cannot be drawn from it.
  }

#endif // SBT_MQH
