//+------------------------------------------------------------------+
//|                                                          Qml.mqh |
//|  The QML filter of the SBT setups, and the QML model              |
//+------------------------------------------------------------------+
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Ports of the website's lib/qml.ts and lib/qmlmodel.ts, rule for rule.
//
// THE QML FILTER (Settings -> Strategy: "No trade at an opposite QML", on by
// default). The pattern, on the swing highs and lows of the strategy's own
// candles:
//  - bearish QM: a high (the left shoulder), a low, a HIGHER high (the head)
//    and a LOWER low (below the first low). Its QML is the left shoulder's
//    high: a sell level;
//  - bullish QM: a low (the left shoulder), a high, a LOWER low (the head) and
//    a HIGHER high (above the first high). Its QML is the left shoulder's low:
//    a buy level.
// A QML counts from the candle its last swing is known on (the swing strength
// later) until a candle closes beyond its head. A BUY setup is not traded when
// a bearish QML (a sell level) lies inside its zone, and a SELL setup when a
// bullish QML (a buy level) does, if the QML is known and still standing when
// the entry candle opens.
//
// THE QML MODEL (Settings -> Strategy: "QML model", an account's own strategy
// instead of the SBT models). Bearish rules (the bullish ones mirror them):
//  1. confirm an up-trend with a break above a swing high: a candle closes
//     above the swing high before the left shoulder (or above the shoulder);
//  2. wait for a close below the last higher low (the MSS, market structure
//     shift): the low the highest high (the head) was made from;
//  3. find the breaker inside the 50 - 61.8 % retracement: the breaker block
//     (the last down-close candle at that higher low) has to overlap the Fib
//     zone, 0.5 - 0.618 of the move from the head down to the impulse low;
//  4. sell at the next open after a bearish close below the zone: the pullback
//     reaches the breaker / Fib zone, then a down candle closes below it;
//  5. stop above the highest high (the head), plus the stop buffer in ATRs;
//     target the impulse low.
// A close above the head ends the setup, as does waiting longer than the
// limit. All of it on the EXTERNAL structure, as the SBT engine reads it.
#ifndef APEX_FOREX_QML_MQH
#define APEX_FOREX_QML_MQH

#include "Sbt.mqh"
#include "Trail.mqh"

#define AFB_NEVER 2147483647 // a QML still standing (JavaScript: Infinity)

struct AfbSwing
  {
   int               index;
   long              time;
   double            price;
   bool              high;
                     AfbSwing() { index = 0; time = 0; price = 0; high = false; }
  };

struct AfbQml
  {
   bool              bullish; // a buy level (bullish QM) or a sell level (bearish QM)
   double            level;   // the left shoulder's high (bearish) or low (bullish)
   long              time;    // the left shoulder's candle
   double            head;    // the head's price: a close beyond it ends the QML
   long              headTime;
   int               known;   // the index of the candle its last swing is known on
   int               ended;   // the index of the candle that closed beyond the head (AFB_NEVER: standing)
                     AfbQml() { bullish = false; level = 0; time = 0; head = 0; headTime = 0; known = 0; ended = AFB_NEVER; }
  };

void AfbPushSwing(AfbSwing &out[], const int index, const long time, const double price, const bool high)
  {
   int n = ArraySize(out);
   ArrayResize(out, n + 1, 256);
   out[n].index = index;
   out[n].time = time;
   out[n].price = price;
   out[n].high = high;
  }

// Swing highs and lows of the candles before 'upTo': a candle whose high is
// above those of the 'k' candles before it and not below those of the 'k'
// after it (a low the other way round). A candle that is both (an outside
// candle) gives its high first when it closed down.
void AfbQmlSwings(const SbtCandle &c[], const int k, const int upTo, AfbSwing &out[])
  {
   ArrayResize(out, 0);
   int count = ArraySize(c);
   int n = upTo < count ? upTo : count;
   for(int i = k; i + k < n; i++)
     {
      bool high = true, low = true;
      for(int j = i - k; j < i; j++)
        {
         if(!(c[i].high > c[j].high)) high = false;
         if(!(c[i].low < c[j].low)) low = false;
        }
      for(int j = i + 1; j <= i + k; j++)
        {
         if(c[j].high > c[i].high) high = false;
         if(c[j].low < c[i].low) low = false;
        }
      if(high && low)
        {
         if(c[i].close < c[i].open)
           {
            AfbPushSwing(out, i, c[i].openTime, c[i].high, true);
            AfbPushSwing(out, i, c[i].openTime, c[i].low, false);
           }
         else
           {
            AfbPushSwing(out, i, c[i].openTime, c[i].low, false);
            AfbPushSwing(out, i, c[i].openTime, c[i].high, true);
           }
        }
      else if(high)
         AfbPushSwing(out, i, c[i].openTime, c[i].high, true);
      else if(low)
         AfbPushSwing(out, i, c[i].openTime, c[i].low, false);
     }
  }

// Highs and lows in turn: of two highs (lows) in a row the higher (lower).
void AfbAlternate(const AfbSwing &list[], AfbSwing &out[])
  {
   ArrayResize(out, 0);
   for(int i = 0; i < ArraySize(list); i++)
     {
      int n = ArraySize(out);
      if(n > 0 && out[n - 1].high == list[i].high)
        {
         if(list[i].high ? list[i].price > out[n - 1].price : list[i].price < out[n - 1].price)
           {
            out[n - 1].index = list[i].index;
            out[n - 1].time = list[i].time;
            out[n - 1].price = list[i].price;
            out[n - 1].high = list[i].high;
           }
        }
      else
         AfbPushSwing(out, list[i].index, list[i].time, list[i].price, list[i].high);
     }
  }

// Every QM in the candles before 'upTo', on swings of strength 'k'.
void AfbFindQmls(const SbtCandle &c[], const int k, const int upTo, AfbQml &out[])
  {
   ArrayResize(out, 0);
   int count = ArraySize(c);
   int n = upTo < count ? upTo : count;
   AfbSwing raw[];
   AfbSwing alt[];
   AfbQmlSwings(c, k, n, raw);
   AfbAlternate(raw, alt);
   for(int i = 0; i + 3 < ArraySize(alt); i++)
     {
      bool bearish = alt[i].high && !alt[i + 1].high && alt[i + 2].high && !alt[i + 3].high
                     && alt[i + 2].price > alt[i].price && alt[i + 3].price < alt[i + 1].price;
      bool bullish = !alt[i].high && alt[i + 1].high && !alt[i + 2].high && alt[i + 3].high
                     && alt[i + 2].price < alt[i].price && alt[i + 3].price > alt[i + 1].price;
      if(!bearish && !bullish)
         continue;
      int ended = AFB_NEVER;
      for(int j = alt[i + 3].index + 1; j < n; j++)
        {
         if(bearish ? c[j].close > alt[i + 2].price : c[j].close < alt[i + 2].price)
           {
            ended = j;
            break;
           }
        }
      int m = ArraySize(out);
      ArrayResize(out, m + 1, 64);
      out[m].bullish = bullish;
      out[m].level = alt[i].price;
      out[m].time = alt[i].time;
      out[m].head = alt[i + 2].price;
      out[m].headTime = alt[i + 2].time;
      out[m].known = alt[i + 3].index + k;
      out[m].ended = ended;
     }
  }

// The opposite QML inside a setup's zone when its entry candle opens (the
// newest of them): true and 'found', or false. Only candles before the entry
// candle count.
bool AfbBlockingQml(const SbtCandle &c[], const int k, const bool setupBullish, const double zoneTop, const double zoneBottom,
                    const long entryTime, AfbQml &found)
  {
   int count = ArraySize(c);
   int upTo = -1;
   for(int i = 0; i < count; i++)
      if(c[i].openTime >= entryTime)
        {
         upTo = i;
         break;
        }
   if(upTo < 0)
      upTo = count;
   double top = AfbJsMax(zoneTop, zoneBottom), bottom = AfbJsMin(zoneTop, zoneBottom);
   if(!(top > 0))
      return false;
   AfbQml all[];
   AfbFindQmls(c, k, upTo, all);
   bool have = false;
   for(int i = 0; i < ArraySize(all); i++)
     {
      if(all[i].bullish == setupBullish)
         continue; // the same side: no conflict
      if(!(all[i].known < upTo) || all[i].ended < upTo)
         continue; // not known yet, or ended before the entry
      if(all[i].level < bottom || all[i].level > top)
         continue;
      if(!have || all[i].time > found.time)
        {
         found.bullish = all[i].bullish;
         found.level = all[i].level;
         found.time = all[i].time;
         found.head = all[i].head;
         found.headTime = all[i].headTime;
         found.known = all[i].known;
         found.ended = all[i].ended;
         have = true;
        }
     }
   return have;
  }

// ---- the QML model ----------------------------------------------------------------

#define AFB_QML_WAITING     0
#define AFB_QML_ENTERED     1
#define AFB_QML_INVALIDATED 2
#define AFB_QML_EXPIRED     3

struct AfbQmlSetup
  {
   string            id;
   bool              bullish;        // a buy (the mirror: a shift up after a down-trend)
   double            head;           // the highest high before the shift (a buy: the lowest low)
   long              headTime;
   double            shiftLevel;     // the higher low closed below (a buy: the lower high closed above)
   long              shiftLevelTime;
   long              shiftTime;      // the candle that closed beyond it (the MSS)
   double            qml;            // the Quasimodo level: the left shoulder's high (a buy: low)
   double            breakerTop;     // the breaker block
   double            breakerBottom;
   long              breakerTime;
   double            shoulderTop;    // the QML candle, for the chart and the log
   double            shoulderBottom;
   long              shoulderTime;
   int               status;         // AFB_QML_*
   bool              touched;        // the pullback reached the breaker / Fib zone
   double            extreme;        // the impulse low since the head (a buy: high): the target
   bool              hasGolden;      // the 50 - 61.8 % retracement
   double            goldenTop;
   double            goldenBottom;
   bool              hasAligned;     // the breaker inside it
   double            alignedTop;
   double            alignedBottom;
   long              triggerTime;    // the candle that closed beyond the zone after the touch (0: none yet)
   long              entryTime;      // the next candle: the entry (0: none yet)
   double            entry;          // its open, when it has one
   double            stop;
   double            target;
   string            note;
                     AfbQmlSetup() { Clear(); }
   void              Clear()
     {
      id = ""; bullish = false; head = 0; headTime = 0; shiftLevel = 0; shiftLevelTime = 0; shiftTime = 0; qml = 0;
      breakerTop = 0; breakerBottom = 0; breakerTime = 0; shoulderTop = 0; shoulderBottom = 0; shoulderTime = 0;
      status = AFB_QML_WAITING; touched = false; extreme = 0; hasGolden = false; goldenTop = 0; goldenBottom = 0;
      hasAligned = false; alignedTop = 0; alignedBottom = 0; triggerTime = 0; entryTime = 0; entry = 0; stop = 0; target = 0; note = "";
     }
   void              operator=(const AfbQmlSetup &o)
     {
      id = o.id; bullish = o.bullish; head = o.head; headTime = o.headTime; shiftLevel = o.shiftLevel; shiftLevelTime = o.shiftLevelTime;
      shiftTime = o.shiftTime; qml = o.qml; breakerTop = o.breakerTop; breakerBottom = o.breakerBottom; breakerTime = o.breakerTime;
      shoulderTop = o.shoulderTop; shoulderBottom = o.shoulderBottom; shoulderTime = o.shoulderTime; status = o.status; touched = o.touched;
      extreme = o.extreme; hasGolden = o.hasGolden; goldenTop = o.goldenTop; goldenBottom = o.goldenBottom; hasAligned = o.hasAligned;
      alignedTop = o.alignedTop; alignedBottom = o.alignedBottom; triggerTime = o.triggerTime; entryTime = o.entryTime; entry = o.entry;
      stop = o.stop; target = o.target; note = o.note;
     }
  };

struct AfbQmlOptions
  {
   int               k;        // swing strength (no longer used by the model: the points are the external structure)
   double            depthAtr; // a real pullback reaches this many ATRs (the SBT minimum correction)
   double            bufferAtr;// the stop beyond the head, in ATRs
   int               maxWait;  // candles the setup waits after the shift
   double            goldenLow;
   double            goldenHigh;
   long              step;     // the candle's length in ms (for the next candle's time)
                     AfbQmlOptions() { k = 2; depthAtr = 1.0; bufferAtr = 0.25; maxWait = 200; goldenLow = 0.5; goldenHigh = 0.618; step = 300000; }
  };

// The ATR as the SBT engine keeps it (the plain average of the first 14, then Wilder's), at every candle.
void AfbAtrSeries(const SbtCandle &c[], double &out[])
  {
   int period = 14;
   int n = ArraySize(c);
   ArrayResize(out, n);
   double atr = 0;
   for(int i = 0; i < n; i++)
     {
      double tr = c[i].high - c[i].low;
      if(i > 0)
        {
         tr = AfbJsMax(tr, MathAbs(c[i].high - c[i - 1].close));
         tr = AfbJsMax(tr, MathAbs(c[i].low - c[i - 1].close));
        }
      atr = i < period ? atr + (tr - atr) / (i + 1) : (atr * (period - 1) + tr) / period;
      out[i] = atr;
     }
  }

int AfbLowestAfter(const SbtCandle &c[], const int from, const int to)
  {
   int k = -1;
   for(int i = from; i <= to; i++)
      if(k < 0 || c[i].low < c[k].low)
         k = i;
   return k;
  }

int AfbHighestAfter(const SbtCandle &c[], const int from, const int to)
  {
   int k = -1;
   for(int i = from; i <= to; i++)
      if(k < 0 || c[i].high > c[k].high)
         k = i;
   return k;
  }

void AfbSetPoint(AfbSwing &out[], const int at, const SbtCandle &c[], const int i, const bool high)
  {
   out[at].index = i;
   out[at].time = c[i].openTime;
   out[at].price = high ? c[i].high : c[i].low;
   out[at].high = high;
  }

// The external structure: the top (bottom) of each leg, once a real pullback
// followed it: a candle closes beyond the far side of the candle that made the
// extreme and the pullback reaches 'depthAtr' ATRs (at the extreme). Highs and
// lows in turn; a new extreme before the next point is real moves the point on.
void AfbExternalSwings(const SbtCandle &c[], const int upTo, const double depthAtr, const double &atr[], AfbSwing &out[])
  {
   ArrayResize(out, 0);
   int count = ArraySize(c);
   int n = upTo < count ? upTo : count;
   int last = 0; // 0: none yet, 1: a high, 2: a low
   int hi = 0, lo = 0;
   int loAfterHi = -1, hiAfterLo = -1;
   for(int i = 1; i < n; i++)
     {
      int top = ArraySize(out) - 1;
      // The leg goes on beyond its last point: the point moves with it.
      if(last == 1 && c[i].high > out[top].price)
        {
         AfbSetPoint(out, top, c, i, true);
         hi = i; lo = i; loAfterHi = -1; hiAfterLo = -1;
         continue;
        }
      if(last == 2 && c[i].low < out[top].price)
        {
         AfbSetPoint(out, top, c, i, false);
         lo = i; hi = i; loAfterHi = -1; hiAfterLo = -1;
         continue;
        }
      if(c[i].high > c[hi].high)
        {
         hi = i;
         loAfterHi = -1;
        }
      else if(loAfterHi < 0 || c[i].low < c[loAfterHi].low)
         loAfterHi = i;
      if(c[i].low < c[lo].low)
        {
         lo = i;
         hiAfterLo = -1;
        }
      else if(hiAfterLo < 0 || c[i].high > c[hiAfterLo].high)
         hiAfterLo = i;
      bool highOk = last != 1 && loAfterHi >= 0 && c[i].close < c[hi].low && c[hi].high - c[loAfterHi].low >= depthAtr * atr[hi];
      bool lowOk = last != 2 && hiAfterLo >= 0 && c[i].close > c[lo].high && c[hiAfterLo].high - c[lo].low >= depthAtr * atr[lo];
      if(highOk && (!lowOk || hi < lo))
        {
         int m = ArraySize(out);
         ArrayResize(out, m + 1, 256);
         AfbSetPoint(out, m, c, hi, true);
         last = 1;
         lo = loAfterHi; // the leg down so far
         hiAfterLo = lo < i ? AfbHighestAfter(c, lo + 1, i) : -1;
        }
      else if(lowOk)
        {
         int m = ArraySize(out);
         ArrayResize(out, m + 1, 256);
         AfbSetPoint(out, m, c, lo, false);
         last = 2;
         hi = hiAfterLo; // the leg up so far
         loAfterHi = hi < i ? AfbLowestAfter(c, hi + 1, i) : -1;
        }
     }
  }

bool AfbClosesBeyond(const SbtCandle &c[], const int closedN, const int from, const int to, const double level, const bool up)
  {
   for(int i = (from > 0 ? from : 0); i <= to && i < closedN; i++)
      if(up ? c[i].close > level : c[i].close < level)
         return true;
   return false;
  }

// Every QML setup in the candles (the last one may be forming), the oldest
// (by its shift) first.
void AfbFindQmlSetups(const SbtCandle &c[], const AfbQmlOptions &o, AfbQmlSetup &out[])
  {
   ArrayResize(out, 0);
   int n = ArraySize(c);
   int closedN = (n > 0 && !c[n - 1].closed) ? n - 1 : n; // the forming candle decides nothing
   if(closedN < 2 * o.k + 4)
      return;
   double atr[];
   AfbAtrSeries(c, atr);
   AfbSwing alt[];
   AfbExternalSwings(c, closedN, o.depthAtr, atr, alt);
   string seen[];
   AfbQmlSetup found[];
   for(int j = 2; j < ArraySize(alt); j++)
     {
      bool bull = alt[j].high; // a lower high broken upwards: a buy
      double pivotPrice = alt[j].price;
      int pivotIndex = alt[j].index;
      if(bull ? !(pivotPrice < alt[j - 2].price) : !(pivotPrice > alt[j - 2].price))
         continue; // a lower high / a higher low
      // 2. The MSS: the first close beyond the pivot.
      int shift = -1;
      for(int i = pivotIndex + 1; i < closedN && i - pivotIndex <= o.maxWait; i++)
         if(bull ? c[i].close > pivotPrice : c[i].close < pivotPrice)
           {
            shift = i;
            break;
           }
      if(shift < 0)
         continue;
      // The head: the extreme between the pivot and the shift, beyond the shoulder.
      double head = bull ? DBL_MAX : -DBL_MAX;
      int headIdx = -1;
      for(int i = pivotIndex + 1; i < shift; i++)
        {
         double v = bull ? c[i].low : c[i].high;
         if(bull ? v < head : v > head)
           {
            head = v;
            headIdx = i;
           }
        }
      if(headIdx < 0 || (bull ? !(head < alt[j - 1].price) : !(head > alt[j - 1].price)))
         continue;
      // The MSS is measured from the last higher low (a buy: lower high) the
      // head was made from: a newer one before the head is the structure instead.
      bool newer = false;
      for(int s = 0; s < ArraySize(alt); s++)
         if(alt[s].high == alt[j].high && alt[s].index > pivotIndex && alt[s].index < headIdx
            && (bull ? alt[s].price < pivotPrice : alt[s].price > pivotPrice))
           {
            newer = true;
            break;
           }
      if(newer)
         continue;
      // 1. The trend confirmed by a break of structure: a close beyond the
      // swing high (a buy: low) before the shoulder, or beyond the shoulder itself.
      bool bos = (j >= 3 && AfbClosesBeyond(c, closedN, alt[j - 2].index + 1, alt[j - 1].index, alt[j - 3].price, !bull))
                 || AfbClosesBeyond(c, closedN, pivotIndex + 1, headIdx, alt[j - 1].price, !bull);
      if(!bos)
         continue;
      string key = bull ? "b" : "s";
      key += "|" + IntegerToString(shift);
      bool had = false;
      for(int s = 0; s < ArraySize(seen); s++)
         if(seen[s] == key)
           {
            had = true;
            break;
           }
      if(had)
         continue;
      int ns = ArraySize(seen);
      ArrayResize(seen, ns + 1, 64);
      seen[ns] = key;
      // ---- the breaker block and the QML ----
      // The last down-close candle (a buy: up-close) at the pivot: the origin of the move to the head.
      int breaker = -1;
      int lowest = pivotIndex - 10 > 0 ? pivotIndex - 10 : 0;
      for(int i = pivotIndex; i >= lowest; i--)
         if(bull ? c[i].close > c[i].open : c[i].close < c[i].open)
           {
            breaker = i;
            break;
           }
      if(breaker < 0)
         continue;
      AfbQmlSetup q;
      int before = alt[j - 1].index;
      string dir = bull ? "bullish" : "bearish";
      q.id = "qml:" + dir + ":" + IntegerToString(c[headIdx].openTime) + ":" + IntegerToString(c[shift].openTime);
      q.bullish = bull;
      q.head = head;
      q.headTime = c[headIdx].openTime;
      q.shiftLevel = pivotPrice;
      q.shiftLevelTime = alt[j].time;
      q.shiftTime = c[shift].openTime;
      q.qml = alt[j - 1].price;
      q.breakerTop = c[breaker].high;
      q.breakerBottom = c[breaker].low;
      q.breakerTime = c[breaker].openTime;
      q.shoulderTop = c[before].high;
      q.shoulderBottom = c[before].low;
      q.shoulderTime = c[before].openTime;
      q.status = AFB_QML_WAITING;
      // ---- after the shift: the pullback into the breaker inside the Fib zone ----
      double extreme = bull ? -DBL_MAX : DBL_MAX;
      for(int i = headIdx; i <= shift; i++)
         extreme = bull ? AfbJsMax(extreme, c[i].high) : AfbJsMin(extreme, c[i].low);
      bool haveZone = false;
      double zoneTop = 0, zoneBottom = 0;
      for(int i = shift + 1; i < closedN; i++)
        {
         if(bull ? c[i].close < head : c[i].close > head)
           {
            q.status = AFB_QML_INVALIDATED;
            q.note = bull ? "a candle closed below the lowest low" : "a candle closed above the highest high";
            break;
           }
         if(i - shift > o.maxWait)
           {
            q.status = AFB_QML_EXPIRED;
            q.note = "no entry in time";
            break;
           }
         if(!q.touched)
           {
            // The impulse runs on until the pullback reaches the zone; the Fib is redrawn with it.
            extreme = bull ? AfbJsMax(extreme, c[i].high) : AfbJsMin(extreme, c[i].low);
            double range = MathAbs(extreme - head);
            q.hasGolden = true;
            if(bull)
              {
               q.goldenBottom = extreme - o.goldenHigh * range;
               q.goldenTop = extreme - o.goldenLow * range;
              }
            else
              {
               q.goldenBottom = extreme + o.goldenLow * range;
               q.goldenTop = extreme + o.goldenHigh * range;
              }
            double ob = AfbJsMax(q.breakerBottom, q.goldenBottom), ot = AfbJsMin(q.breakerTop, q.goldenTop);
            haveZone = ob <= ot;
            zoneTop = ot;
            zoneBottom = ob;
            q.hasAligned = haveZone;
            q.alignedTop = haveZone ? ot : 0;
            q.alignedBottom = haveZone ? ob : 0;
            q.extreme = extreme;
            if(!haveZone)
               continue; // 3. the breaker is not inside the 50 - 61.8 % retracement (yet)
            // The pullback reaches the zone: from here the zone and the impulse stay as they are.
            if(bull ? c[i].low <= zoneTop : c[i].high >= zoneBottom)
               q.touched = true;
            else
               continue;
           }
         // 4. A close back out of the zone, the trade's way.
         bool outOfZone = bull ? (c[i].close > c[i].open && c[i].close > zoneTop) : (c[i].close < c[i].open && c[i].close < zoneBottom);
         if(!outOfZone)
            continue;
         // 5. Stop beyond the head, plus the buffer; target the impulse extreme.
         double buffer = o.bufferAtr * atr[i];
         q.stop = bull ? head - buffer : head + buffer;
         q.target = extreme;
         q.triggerTime = c[i].openTime;
         q.entryTime = i + 1 < n ? c[i + 1].openTime : c[i].openTime + o.step;
         q.entry = i + 1 < n ? c[i + 1].open : 0;
         if(bull ? !(q.target > c[i].close && q.stop < c[i].close) : !(q.target < c[i].close && q.stop > c[i].close))
           {
            q.status = AFB_QML_INVALIDATED;
            q.note = "the close was already past the impulse extreme (no room to the target)";
            break;
           }
         q.status = AFB_QML_ENTERED;
         break;
        }
      int nf = ArraySize(found);
      ArrayResize(found, nf + 1, 16);
      found[nf] = q;
     }
   // In order of the shift, stable (the website's Array.sort).
   int total = ArraySize(found);
   int order[];
   ArrayResize(order, total);
   for(int i = 0; i < total; i++)
     {
      int at = i;
      while(at > 0 && found[order[at - 1]].shiftTime > found[i].shiftTime)
        {
         order[at] = order[at - 1];
         at--;
        }
      order[at] = i;
     }
   ArrayResize(out, total);
   for(int i = 0; i < total; i++)
      out[i] = found[order[i]];
  }

#endif
