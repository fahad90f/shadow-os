//+------------------------------------------------------------------+
//|                                                        Trail.mqh |
//|  The 1:1 lock and the trailing stop of an open trade              |
//+------------------------------------------------------------------+
// SPDX-License-Identifier: GPL-3.0-or-later
//
// A port of the website's lib/trail.ts (same rule, same arithmetic).
//
// R is the distance from the entry to the stop the trade opened with. Once
// the price has gone 'r' R the trade's way (1 by default), the stop moves
// straight to +r R: at r = 1 the full 1:1, so a pullback closes the trade with
// that profit (not to the entry: there is no break-even step). From then on it
// follows the best price r R behind and never moves back: at r = 1 it locks
// +1R at 1R, still +1R at 2R, +2R at 3R. The target stays where it was: the
// trade ends at the target or at the stop, whichever the price reaches first.
// 0 switches it off.
#ifndef APEX_FOREX_TRAIL_MQH
#define APEX_FOREX_TRAIL_MQH

struct AfbTrail
  {
   double            first;   // the stop the trade opened with
   double            risk;    // R, in price: |entry - first|
   double            best;    // the best price since the entry (a buy: the highest high)
   int               locked;  // whole R locked beyond break-even, for the log (-1: not yet)
                     AfbTrail() { first = 0; risk = 0; best = 0; locked = -1; }
  };

// The event of a stop move: none, or "locked" (a new whole R is locked).
#define AFB_TRAIL_NONE   0
#define AFB_TRAIL_LOCKED 2

double AfbMax(const double a, const double b) { return a < b ? b : a; }  // std::max
double AfbMin(const double a, const double b) { return b < a ? b : a; }  // std::min
// JavaScript's Math.max / Math.min of two numbers (a NaN wins; for prices
// the same as AfbMax / AfbMin).
double AfbJsMax(const double a, const double b)
  {
   if(!MathIsValidNumber(a) && a != a) return a;
   if(!MathIsValidNumber(b) && b != b) return b;
   return a > b ? a : (b > a ? b : a);
  }
double AfbJsMin(const double a, const double b)
  {
   if(!MathIsValidNumber(a) && a != a) return a;
   if(!MathIsValidNumber(b) && b != b) return b;
   return a < b ? a : (b < a ? b : a);
  }

// The trail of a trade that opened at 'entry' with 'stop'. False when there
// is no risk to measure R by (no trailing stop then).
bool AfbStartTrail(const double entry, const double stop, AfbTrail &t)
  {
   double risk = MathAbs(entry - stop);
   if(!(risk > 0) || !MathIsValidNumber(risk))
      return false;
   t.first = stop;
   t.risk = risk;
   t.best = entry;
   t.locked = -1;
   return true;
  }

// The stop after the price reached 'high' and 'low'. Updates t.best and
// t.locked; returns the stop (the same when not moved). 'event' is
// AFB_TRAIL_LOCKED when a new whole R was locked.
double AfbTrailStop(const bool isLong, const double entry, const double stop, AfbTrail &t,
                    const double high, const double low, const double r, int &event)
  {
   event = AFB_TRAIL_NONE;
   t.best = isLong ? AfbJsMax(t.best, high) : AfbJsMin(t.best, low);
   double gain = isLong ? t.best - entry : entry - t.best;
   if(!(r > 0) || gain < r * t.risk - 1e-12)
      return stop;
   // At r R: the stop to +r R (the full 1:1 at r = 1), then r R behind the best price.
   double lock = isLong ? entry + r * t.risk : entry - r * t.risk;
   double behind = isLong ? t.best - r * t.risk : t.best + r * t.risk;
   double next = isLong ? AfbJsMax(lock, behind) : AfbJsMin(lock, behind);
   next = isLong ? AfbJsMax(stop, next) : AfbJsMin(stop, next); // never back
   double moved = isLong ? next - entry : entry - next;
   int locked = (int)AfbJsMax(0, MathFloor(moved / t.risk + 1e-9)); // t.risk > 0 (AfbStartTrail)
   if(locked > t.locked)
      event = AFB_TRAIL_LOCKED;
   if(locked > t.locked)
      t.locked = locked;
   return next;
  }

// The open trade's next stop move, for the chart. Before the trailing stop
// has started: the price at r R, where the stop moves. After it: the best
// price so far, past which each new high (a sell: low) pulls the stop along
// r R behind. False when the trailing stop is off or there is no risk to
// measure R by. A target closer than r R comes first: 'beyondTarget'.
bool AfbTrailLine(const bool isLong, const double entry, const double takeProfit, const AfbTrail &t, const double r,
                  double &at, bool &active, bool &beyondTarget)
  {
   if(!(r > 0))
      return false;
   double risk = MathAbs(entry - t.first);
   if(!(risk > 0) || !MathIsValidNumber(risk))
      return false;
   double start = isLong ? entry + r * risk : entry - r * risk;
   double best = t.best;
   active = isLong ? best >= start - 1e-12 : best <= start + 1e-12;
   at = active ? best : start;
   beyondTarget = !active && takeProfit > 0 && (isLong ? start >= takeProfit : start <= takeProfit);
   return true;
  }

#endif
