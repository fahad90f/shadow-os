// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include "../skills/candle.h"

#include <string>
#include <vector>

// The trader's own strategy, "SBT Model 1" (and Model 2 below), in one engine for both
// directions. Plain C++17, no Qt: every rule is unit-tested with only a
// compiler (tests/test_sbt.cpp).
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
namespace Trading::Sbt {

enum class Direction { Bullish, Bearish };
const char *directionName(Direction d); // "bullish" | "bearish"

enum class Status {
    Armed,       // structure and BOS confirmed; waiting for the retest
    Triggered,   // retest confirmed at a candle close; entry at the next open
    Entered,     // the signal: entry at that open
    Target,      // after entry, Level 3 was reached
    Stopped,     // after entry, the stop was reached
    Invalidated, // a structural condition failed (closed through the zone, …)
    Skipped,     // the rules were met but no trade is possible (the entry opened beyond the target or the stop; no PD array with the PD filter on)
    Expired,     // no retest within the allowed number of candles
};

// A setup that became a trade (entered, then at its target or stop). A
// skipped setup has an entry time but was never entered.
inline bool wasEntered(Status s)
{
    return s == Status::Entered || s == Status::Target || s == Status::Stopped;
}

const char *statusName(Status s);
bool finished(Status s); // no further change can come

enum class PdKind { FairValueGap, OrderBlock, Zone };
// "fvg" | "order_block" | "demand" | "supply"
const char *pdName(PdKind kind, bool bullish);

struct PdArray
{
    PdKind kind = PdKind::FairValueGap;
    bool bullish = true;
    double top = 0;
    double bottom = 0;
    long long time = 0;   // the candle it belongs to
    int index = 0;        // position in the engine's candle count (not the window)
    int formed = 0;       // the candle that completed it (its pattern is known from then on)
    bool broken = false;  // a candle closed beyond its far edge
    bool filled = false;  // a gap price traded fully through
    bool touched = false; // price came back into it after it formed
};

struct Point
{
    long long time = 0;
    double price = 0;
    int index = -1;
};

struct Setup
{
    std::string id;           // "<prefix>bullish:<time of Level 1>" (Model 2: "<prefix>m2:bullish:…"): one per structure and model
    int model = 1;            // SBT Model 1 (Level 2 zone), 2 (area of 1 with a demand/supply candle), 3 (area of 1
                              // with a FVG), 4 (the MCOB: the last opposite candle before the BOS, a FVG after it)
                              // 5 (the SCOB: the same on the area of 1), 71 (7A), 72 (7B), 81 (8A), 82 (8B), 9 or 10
    // Models 7A, 8A, 8B and 9: what the pullback is watched for (engine indexes).
    int pullbackIndex = -1;   // the pullback's lowest candle so far (bearish: highest), above the zone
    int obCandidate = -1;     // the last opposite candle above the zone, not yet an order block
    bool induced = false;     // Models 7 and 8: the inducement formed (Model 9: it ends the setup)
    bool inducedByOb = false; // it is an order block (7B, 8B), not a support (7A, 8A)
    Point inducement;         // its candle: the support's low (bearish: the resistance's high), or the IDM OB's
    double inducementTop = 0;
    double inducementBottom = 0;
    bool pdTouched = false;   // Model 9: the previous PD array (gapTop..gapBottom) was reached
    bool closedOutside = false; // Model 9: a candle closed below the area of 1 (bearish: above)
    bool testedOnce = false;  // Models 1 to 5: the zone was reached once without a retest (condition 3)
    double gapTop = 0;        // Model 3: the fair value gap that overlaps the area of 1
    double gapBottom = 0;
    long long gapTime = 0;    // its middle candle
    // The previous PD array, where the stop sits (just below its top; bearish:
    // just above its bottom): Models 9 and 10 the one they wait for; every
    // other model the nearest unbroken one of its side beyond its zone
    // (bullish: below it). previousTop <= previousBottom: none (the stop then
    // stays beyond the zone).
    double previousTop = 0;
    double previousBottom = 0;
    long long previousTime = 0;
    Point demand;             // Model 2: the demand (supply) candle; Model 4: the MCOB; Model 5: the SCOB
                              // (its time and its low, bearish high)
    double demandLow = 0;     // Model 2: that candle's range
    double demandHigh = 0;
    Direction direction = Direction::Bullish;
    Point level1;
    Point level2;
    Point bos;                // the candle that closed beyond Level 1 (its close)
    Point level3;
    // The body of the candle that made Level 3: its top (bearish: its bottom),
    // the higher (lower) of its open and close. The target: Level 3's body, not
    // its wick.
    double level3Body = 0;
    bool level3Confirmed = false;
    double zoneTop = 0;
    double zoneBottom = 0;
    long long zoneTime = 0;   // the candle that marks the zone
    Status status = Status::Armed;
    std::string note;         // why it was invalidated, skipped or expired
    Point retest;             // the candle that retested the zone (its close)
    bool intrabar = false;    // the forming candle is in the zone now (not confirmed)
    double entry = 0;         // the open of the entry candle
    long long entryTime = 0;
    double stop = 0;
    double target = 0;
    double rewardRisk = 0;    // at the entry (before it: estimated from the retest close)
    bool historical = false;  // entered while the history was replayed: never traded
    std::vector<PdArray> confirmations; // the PD arrays that confirmed it
    long long updated = 0;    // time of the candle that last changed it
    long long outcomeTime = 0;
    // The hand-over. When a setup of Models 2 to 5 is invalidated, its
    // structure carries on as Model 1 (the Level 2 zone) if Model 1's own rules
    // still allow it; otherwise the structure is closed. With the order of the
    // models, one held back behind the models ahead of it in line (or behind a
    // trade on the structure) carries on when they are invalidated or the
    // trade is stopped out.
    bool standby = false;     // held back (invalidated): Model 1 while Model 4 has its structure, or one
                              // while a model before it in line has it or another model trades it; it
                              // follows the market and is armed again when they end (invalidated, stopped)
    int leftFor = 0;          // held back or closed by the order of the models: the model that has (is
                              // trading, or traded) its structure; 0 otherwise
    int shiftedFrom = 0;      // armed again after a hand-over: the model whose invalidation (or stop) left
                              // the structure to it
    bool shiftedOnStop = false; // that model's trade was stopped out (not invalidated)
    int handedTo = 0;         // invalidated (or, with the order of the models, stopped out): the model
                              // the structure carries on as (Models 2 to 5 invalidated: 1)
    // Model 10's mitigation: the test of the area of 2 before the BOS. When the
    // price sweeps beyond it after Level 3 and a candle closes in the area of 2,
    // Model 10 trades too, without waiting for the previous PD array.
    double mitigation = 0;    // its lowest low (bearish: highest high); 0: none
    bool swept = false;       // the price went beyond it after Level 3
    double sweepExtreme = 0;  // the sweep's lowest low (bearish: highest high) so far
};

struct Settings
{
    int swingStrength = 2;        // candles on each side of a recorded (internal) swing point: context only
    bool zoneBody = false;        // zone = low..open of the bearish candle instead of its whole range
    double stopBufferAtr = 0.25;  // the stop beyond the zone, in ATRs
    bool model1 = true;           // SBT Model 1: the Level 2 zone
    bool model2 = true;           // SBT Model 2: the area of 1 with a demand (supply) candle
    bool model3 = true;           // SBT Model 3: the area of 1 with a fair value gap
    bool model4 = true;           // SBT Model 4: the MCOB with a fair value gap after it
    bool model5 = true;           // SBT Model 5: the SCOB (on the area of 1) with a fair value gap after it
    bool model7a = true;          // SBT Model 7A: the area of 2 after a support that induces buyers
    bool model7b = true;          // SBT Model 7B: the area of 2 after an IDM order block
    bool model8a = true;          // SBT Model 8A: the area of 1 (no PD array) after a support
    bool model8b = true;          // SBT Model 8B: the area of 1 (no PD array) after an IDM order block
    bool model9 = true;           // SBT Model 9: the area of 1, no PD array, no inducement, the previous PD array
    bool model10 = true;          // SBT Model 10: the area of 2, its PD array tested, no inducement, the previous PD array
    bool conditions = true;       // the trader's conditions when Models 1 to 5 do not apply
    bool modelOrder = true;       // the order of the models: in line, 1 to 10; a stop hands the structure on
    bool validation = true;       // the shared structure and impulse-correction validation before every model
    double minCorrectionAtr = 1.0; // a pullback must reach this many ATR from the leg's extreme to make it a Level 1 (0 = any pullback)
    bool strictImpulse = true;    // the impulse-correction: 1 + 1 and 2 + 2 candles; false: the impulse may take more candles (until the BOS)
    bool requirePdArray = false;  // an extra filter; the original 7 rules have no PD arrays
    bool touchEntry = true;       // the entry (Models 1-5, 7A, 7B, 8A, 8B): the first touch of the zone's near edge
                                  // (bullish: its top), at that price; false: a candle that closes inside the zone,
                                  // entry at the next candle's open. Models 9 and 10 keep their own close rule.
    double pdDistanceAtr = 1.5;   // how far beyond the zone a PD array may lie, in ATRs
    double displacementAtr = 1.2; // a candle body this large is a displacement
    double minGapAtr = 0.05;      // smaller gaps are ignored
    int maxArmedCandles = 200;    // a setup waits this long for its retest
    // Optional fixed exits, as price distances from the entry (the app sets
    // them from pips, off by default). > 0: every model's stop (target) is
    // this far from its entry; 0: the model's own, the stop beyond its demand
    // (supply) zone and the target Level 3's body.
    double fixedStop = 0;
    double fixedTarget = 0;
    int keepFinished = 12;        // finished setups kept (the history view keeps many)
};

struct Event
{
    std::string kind;         // "armed" | "triggered" | "entered" | "target" | "stopped" | "invalidated" | "skipped" | "expired"
    Setup setup;              // as it is after the event
    bool live = false;        // false while the history is replayed
};

struct Swing
{
    Point point;
    bool high = false;
};

// The target of a setup: the body of the Level 3 candle (bullish: the higher
// of its open and close; bearish: the lower), not its wick. Level 3 itself,
// the extreme of the leg, stays the wick: the structure is read from it.
double level3Target(const Setup &s);
// The stop of a setup before its entry: just below the top of its previous
// PD array (bearish: just above its bottom) by 'buffer'; without one, beyond
// its zone and, for Models 1, 4, 7A, 7B and 10, Level 2, for Model 2 the
// demand (supply) candle, by 'buffer'.
double plannedStop(const Setup &s, double buffer);
// "Level 2 zone", "area of 1", "area of 2", "MCOB zone" or "SCOB zone".
const char *zoneName(const Setup &s);
// What follows an invalidated setup, for the log: Models 2 to 5 hand their
// structure to Model 1 when it can take it (Setup::handedTo), a model to the
// next one in line held back behind it; a setup held back says what it waits
// for; every other model is closed and waits for the market to make a new
// structure. Empty after a newer break of structure (its note says so already).
std::string afterInvalidation(const Setup &s);
// The order of the models: a model's place in line, 0 for Model 1 to 10 for
// Model 10 (1, 2, 3, 4, 5, 7A, 7B, 8A, 8B, 9, 10); 11 for any other number.
int modelPlace(int model);
// The model as the trader names it: "1" to "5", "7A", "7B", "8A", "8B", "9".
std::string modelLabel(int model);
// The model number of a label ("7A": 71); 0 when there is none.
int modelOfLabel(const std::string &label);

// The impulse-correction at a turn (bullish: a low; bearish: a high): 'turn'
// is its index in 'c', 'last' the last candle that may complete the impulse.
// 1, 2 or 3: the first of the three patterns that holds; 0: none (WAIT).
// 'strict': the impulse has as many candles as the correction (1 + 1, 2 + 2);
// otherwise it may take more, until 'last'.
int impulseCorrection(const std::vector<Candle> &c, int turn, int last, bool bullish, bool strict = true);

// The shared validation of one structure, as every model received it.
struct Validation
{
    Direction direction = Direction::Bullish;
    long long time = 0;       // the BOS candle
    long long level1Time = 0;
    bool passed = false;      // the models may apply their rules
    int pattern = 0;          // the impulse-correction pattern that held (1, 2, 3), 0 when none
    bool trend = false;       // HH and HL (bearish: LL and LH)
    double previousLevel2 = 0; // the previous structure's Level 2 on this side (0: none)
    bool momentumShift = false; // this break was the momentum shift (the first against the old trend): not traded
    double msHigh = 0;        // the momentum shift of the trend in force: the broken lower high (bearish: higher low)
    double msLow = 0;         // and the bottom of the old trend (bearish: its top)
    std::string reason;       // why it is WAIT
};

class Engine
{
public:
    explicit Engine(const Settings &settings = Settings());

    void reset();
    // While false, events are history: an entry made then is "historical".
    void setLive(bool live) { m_live = live; }
    // Put in front of every setup id ("BTCUSDT:15m:"), so ids are unique
    // across markets and the same setup read again has the same id.
    void setIdPrefix(const std::string &prefix) { m_prefix = prefix; }
    bool live() const { return m_live; }

    // The next closed candle, in order. A candle not newer than the last one
    // is ignored (returns nothing).
    std::vector<Event> close(const Candle &candle);
    // The forming candle (newer than the last closed one): the entry of a
    // triggered setup at its open, the intrabar note, targets and stops.
    std::vector<Event> forming(const Candle &candle);

    const std::vector<Setup> &setups() const { return m_setups; }   // oldest first
    const std::vector<PdArray> &pdArrays() const { return m_arrays; }
    const std::vector<Swing> &swings() const { return m_swings; }
    // The structure being watched for a BOS: the external high (bullish) or
    // low (bearish); index -1 while a leg is still running (no pullback yet).
    Point candidate(Direction d) const { return d == Direction::Bullish ? m_extHigh : m_extLow; }
    // The leg after the last break, until a valid pullback confirms its end
    // as the new external point; index -1 when there is none.
    Point leg(Direction d) const { return d == Direction::Bullish ? m_legHigh : m_legLow; }
    double atr() const { return m_atr; }
    int closedCount() const { return m_count; }
    // The shared validation of the newest structure (time 0 before the first).
    const Validation &validation() const { return m_validation; }
    long long lastTime() const { return m_window.empty() ? 0 : m_window.back().openTime; }
    const Settings &settings() const { return m_settings; }

private:
    const Candle &at(int index) const;   // by engine index; must be in the window
    bool inWindow(int index) const;
    void updateAtr(const Candle &c);
    void confirmSwing(std::vector<Event> *events);
    void updateLegs(const Candle &c);
    void detectArrays();
    void updateArrays(const Candle &c);
    void checkBos(const Candle &c, std::vector<Event> *events);
    void advance(Setup &s, const Candle &c, std::vector<Event> *events);
    void follow(Setup &s, const Candle &c);
    bool touch(Setup &s, const Candle &c, int n, bool newExtreme, std::vector<Event> *events);
    void order(const Candle &c, std::vector<Event> *events);
    // The order of the models: the setups' indices in line (1 to 10), or as
    // they are without the order.
    std::vector<size_t> inLine() const;
    // Another model's trade on the setup's structure (triggered or entered); null: none.
    const Setup *tradeOn(const Setup &s) const;
    // Held back while 'by' trades the structure, or closed when 'by' traded it.
    void holdBack(Setup &s, const Setup &by, bool closed, const Candle &c, std::vector<Event> *events);
    void handOver(const Candle &c, std::vector<Event> *events);
    void fixedExits(Setup &s, double entry) const;
    void enter(Setup &s, const Candle &entryCandle, std::vector<Event> *events);
    void outcome(Setup &s, const Candle &c, bool closed, std::vector<Event> *events);
    std::vector<PdArray> confirmationsFor(const Setup &s, const Candle &retest) const;
    void emit(const std::string &kind, const Setup &s, std::vector<Event> *events) const;
    void trim();

    Settings m_settings;
    std::vector<Candle> m_window;   // the newest closed candles
    int m_first = 0;                // engine index of m_window[0]
    int m_count = 0;                // closed candles seen
    double m_atr = 0;
    int m_atrCount = 0;
    std::vector<Swing> m_swings;
    Point m_extHigh;                // external high not yet broken
    Point m_extLow;                 // external low not yet broken
    Point m_legHigh;                // the leg up after a bullish break, until its pullback
    Point m_legLow;                 // the leg down after a bearish break
    double m_legHighAtr = 0;        // the ATR when m_legHigh was made (the 1-ATR pullback is measured with it)
    double m_legLowAtr = 0;
    int m_trend = 0;                // the trend in force: 1 bullish, -1 bearish, 0 none yet (no momentum shift)
    double m_msHigh = 0;            // that trend's momentum shift (see Validation)
    double m_msLow = 0;
    double m_legHighDip = 0;        // the deepest pullback from m_legHigh so far
    double m_legLowDip = 0;         // the highest bounce from m_legLow so far
    bool m_legHighBroke = false;    // a close went below the low of m_legHigh's candle
    bool m_legLowBroke = false;     // a close went above the high of m_legLow's candle
    // False for the first candle's range the structure starts from: a break
    // of it starts the structure but is not a setup.
    bool m_extHighReal = false;
    bool m_extLowReal = false;
    std::vector<Setup> m_setups;
    // Model 3 structures whose gap may be the BOS candle's own: checked when
    // the next candle closes.
    std::vector<Setup> m_waitingGap;
    std::vector<Setup> m_heldTests; // this candle: setups held back whose zone it tested (see follow())
    bool armModel3(Setup m, int from, int to, std::vector<Event> *events);
    bool armModel4(Setup m, int from, int to, std::vector<Event> *events);
    void add(Setup m, std::vector<Event> *events);
    void markPrevious(Setup &s) const;
    // The area of 1 of the last structure on each side (condition 4).
    struct Area
    {
        double top = 0;
        double bottom = 0;
        bool valid = false;
    };
    Area m_previousOneBull;
    Area m_previousOneBear;
    // The shared validation: the previous structure's Level 2 on each side
    // (for HL / LH), and the newest result.
    Point m_previousTwoBull;
    Point m_previousTwoBear;
    Validation m_validation;
    std::vector<PdArray> m_arrays;
    long long m_formingTime = 0;    // the forming candle last seen
    bool m_live = false;
    std::string m_prefix;
};

} // namespace Trading::Sbt
