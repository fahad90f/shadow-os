//+------------------------------------------------------------------+
//|                                                         Risk.mqh |
//|  The risk rules every trade of the bot passes                     |
//+------------------------------------------------------------------+
// SPDX-License-Identifier: GPL-3.0-or-later
//
// The website's risk rules for a trade of the strategy (lib/core/risk.ts
// evaluate() with sbtRisk(): no confidence, agreement or reward/risk minimum,
// no stop-distance limits and no cooldown), in the same order and with the
// same texts:
//   Signal, Confidence, Analysts agreeing, Stop loss, Reward to risk,
//   Open positions (one per market, at most N), Daily loss limit,
//   Max drawdown (the halt), Cooldown after a loss, Position size.
// The size: the stop loses the risk per trade of the equity, as far as the
// free margin allows (the website: its paper account's free margin at its
// leverage; here the broker's margin for the lots). In MT5 the size is in
// lots, rounded down to the broker's lot step; a size below the broker's
// smallest lot is not placed (rounding it up would risk more than the risk
// per trade).
#ifndef APEX_FOREX_RISK_MQH
#define APEX_FOREX_RISK_MQH

#include "Trail.mqh"

struct AfbRiskSettings
  {
   double            riskPerTradePct;  // 1: of equity, lost if the stop is hit
   double            maxDailyLossPct;  // 3: of the day's starting equity; then no new trades today
   double            maxDrawdownPct;   // 10: from peak equity; then trading halts until resumed
   int               maxOpenPositions; // 3
                     AfbRiskSettings() { riskPerTradePct = 1.0; maxDailyLossPct = 3.0; maxDrawdownPct = 10.0; maxOpenPositions = 3; }
  };

// What the risk rules need to know about the account.
struct AfbAccountView
  {
   double            equity;
   double            freeMargin;
   double            dayStartEquity;
   double            peakEquity;
   int               openPositions;    // the bot's open positions, on every market
   bool              positionOnSymbol; // the bot has a position on this market
   bool              halted;           // the drawdown limit was hit and trading was not resumed
                     AfbAccountView() { equity = 0; freeMargin = 0; dayStartEquity = 0; peakEquity = 0; openPositions = 0; positionOnSymbol = false; halted = false; }
  };

// What the broker says about one lot of the market (OrderCalcProfit,
// OrderCalcMargin and the symbol's volume limits).
struct AfbLotInfo
  {
   double            lossPerLot;   // what one lot loses at the stop, in the account's currency (> 0)
   double            marginPerLot; // the margin one lot needs (> 0)
   double            volumeMin;
   double            volumeMax;
   double            volumeStep;
                     AfbLotInfo() { lossPerLot = 0; marginPerLot = 0; volumeMin = 0; volumeMax = 0; volumeStep = 0; }
  };

struct AfbRiskDecision
  {
   bool              allowed;
   string            reason;       // the first failed check: "Label: detail"
   double            lots;
   double            riskAmount;   // lost if the stop is hit (before costs)
   double            rewardRisk;
   bool              reducedByMargin; // the size was cut to what the free margin covers
   string            checks;       // every rule, one per line: "+ Label: detail" (passed) or "- Label: detail"
                     AfbRiskDecision() { allowed = false; reason = ""; lots = 0; riskAmount = 0; rewardRisk = 0; reducedByMargin = false; checks = ""; }
  };

// The levels of a trade in this direction: the stop and the target on the right sides.
bool AfbUsable(const double x) { return MathIsValidNumber(x) && x > 0; }
bool AfbLevelsValid(const bool buy, const double entry, const double stop, const double takeProfit)
  {
   if(!AfbUsable(entry) || !AfbUsable(stop) || !AfbUsable(takeProfit))
      return false;
   return buy ? (stop < entry && takeProfit > entry) : (stop > entry && takeProfit < entry);
  }

// Reward per unit of risk; 0 when the levels are not valid.
double AfbRewardRisk(const bool buy, const double entry, const double stop, const double takeProfit)
  {
   if(!AfbLevelsValid(buy, entry, stop, takeProfit))
      return 0;
   return MathAbs(takeProfit - entry) / MathAbs(entry - stop); // valid levels: entry != stop
  }

double AfbDrawdownPct(const double equity, const double peakEquity)
  {
   if(!(peakEquity > 0) || !MathIsValidNumber(equity))
      return 0;
   return AfbMax(0.0, ((peakEquity - equity) / peakEquity) * 100.0);
  }

bool AfbDailyLossReached(const AfbAccountView &a, const AfbRiskSettings &s)
  {
   if(!(a.dayStartEquity > 0))
      return false;
   // Open losses count too: equity already includes them.
   double lossPct = ((a.dayStartEquity - a.equity) / a.dayStartEquity) * 100.0;
   return lossPct >= s.maxDailyLossPct;
  }

bool AfbDrawdownReached(const AfbAccountView &a, const AfbRiskSettings &s)
  {
   return AfbDrawdownPct(a.equity, a.peakEquity) >= s.maxDrawdownPct;
  }

// printf("%.*f")
string AfbNum(const double value, const int decimals) { return DoubleToString(value, decimals); }

void AfbCheck(AfbRiskDecision &d, const string label, const bool pass, const string detail)
  {
   d.checks += (pass ? "+ " : "- ") + label + ": " + detail + "\n";
   if(!pass && d.reason == "")
      d.reason = label + ": " + detail;
  }

// The lots of 'lots' on the broker's lot step, rounded down.
double AfbLotsOnStep(const double lots, const AfbLotInfo &info)
  {
   if(!(info.volumeStep > 0))
      return lots;
   double steps = MathFloor(lots / info.volumeStep + 1e-9);
   double out = steps * info.volumeStep;
   int digits = 0;
   double step = info.volumeStep;
   while(digits < 8 && MathAbs(step - MathRound(step)) > 1e-9)
     {
      step *= 10;
      digits++;
     }
   return NormalizeDouble(out, digits);
  }

// The website's evaluate() for a trade of the strategy ('note': the signal's
// note when it is not a trade). 'info' is what the broker says about a lot.
void AfbEvaluate(const bool directional, const bool buy, const string note, const double entry, const double stop, const double takeProfit,
                 const AfbAccountView &account, const AfbRiskSettings &settings, const AfbLotInfo &info, AfbRiskDecision &decision)
  {
   decision.allowed = false;
   decision.reason = "";
   decision.lots = 0;
   decision.riskAmount = 0;
   decision.rewardRisk = 0;
   decision.reducedByMargin = false;
   decision.checks = "";
   AfbCheck(decision, "Signal", directional, directional ? (buy ? "Buy" : "Sell") : (note == "" ? "No trade signal" : note));
   // The strategy's own rules: one voter, confidence 100, no minimums.
   AfbCheck(decision, "Confidence", true, AfbNum(directional ? 100 : 0, 1) + ", needs " + AfbNum(0, 0));
   AfbCheck(decision, "Analysts agreeing", true, AfbNum(1, 0) + " agree, " + AfbNum(1, 0) + " needed");
   bool levels = directional && AfbLevelsValid(buy, entry, stop, takeProfit);
   double stopPct = levels ? (MathAbs(entry - stop) / entry) * 100.0 : 0;
   AfbCheck(decision, "Stop loss", levels,
            !levels ? "No valid stop and target for this direction"
            : AfbNum(stopPct, 2) + " % from entry (allowed " + AfbNum(0, 2) + " to " + AfbNum(1e9, 0) + " %)");
   decision.rewardRisk = directional ? AfbRewardRisk(buy, entry, stop, takeProfit) : 0;
   AfbCheck(decision, "Reward to risk", true, AfbNum(decision.rewardRisk, 2) + ", needs " + AfbNum(0, 2));
   AfbCheck(decision, "Open positions", !account.positionOnSymbol && account.openPositions < settings.maxOpenPositions,
            account.positionOnSymbol ? "Already in a position on this market"
            : AfbNum(account.openPositions, 0) + " of " + AfbNum(settings.maxOpenPositions, 0));
   double dayLossPct = account.dayStartEquity > 0 ? ((account.dayStartEquity - account.equity) / account.dayStartEquity) * 100.0 : 0;
   AfbCheck(decision, "Daily loss limit", !AfbDailyLossReached(account, settings),
            AfbNum(AfbMax(0.0, dayLossPct), 2) + " % lost today, limit " + AfbNum(settings.maxDailyLossPct, 1) + " %");
   double drawdown = AfbDrawdownPct(account.equity, account.peakEquity);
   AfbCheck(decision, "Max drawdown", !account.halted && !AfbDrawdownReached(account, settings),
            account.halted ? "Trading is halted until you resume it"
            : AfbNum(drawdown, 2) + " %, limit " + AfbNum(settings.maxDrawdownPct, 1) + " %");
   AfbCheck(decision, "Cooldown after a loss", true, "Clear");
   // Size: lose riskPerTradePct of equity if the stop is hit, but never more
   // than the free margin covers (half a percent kept back).
   bool sized = false;
   string sizeDetail = "Needs a valid signal";
   if(levels && account.equity > 0)
     {
      if(!(info.lossPerLot > 0) || !(info.marginPerLot > 0))
         sizeDetail = "The broker gave no price for a lot of this market";
      else
        {
         double riskBudget = (account.equity * settings.riskPerTradePct) / 100.0;
         double lots = riskBudget / info.lossPerLot;
         double maxLots = AfbMax(0.0, account.freeMargin) * 0.995 / info.marginPerLot;
         if(lots > maxLots)
           {
            lots = maxLots;
            decision.reducedByMargin = true;
           }
         if(info.volumeMax > 0 && lots > info.volumeMax)
           {
            lots = info.volumeMax;
            decision.reducedByMargin = true;
           }
         lots = AfbLotsOnStep(lots, info);
         decision.lots = lots;
         decision.riskAmount = lots * info.lossPerLot;
         sized = lots > 0 && lots >= info.volumeMin - 1e-12;
         sizeDetail = sized
                      ? AfbNum(decision.riskAmount, 2) + " at risk (" + AfbNum((decision.riskAmount / account.equity) * 100.0, 2) + " % of equity)"
                        + (decision.reducedByMargin ? ", size limited by the account" : "")
                      : "The size for the risk per trade, " + DoubleToString(lots, 2) + " lots, is below the broker's smallest lot "
                        + DoubleToString(info.volumeMin, 2);
        }
     }
   AfbCheck(decision, "Position size", sized, sizeDetail);
   decision.allowed = decision.reason == "";
   if(!decision.allowed)
     {
      decision.lots = 0;
      decision.riskAmount = 0;
     }
  }

#endif
