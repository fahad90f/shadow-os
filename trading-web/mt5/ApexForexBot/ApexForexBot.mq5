//+------------------------------------------------------------------+
//|                                                 ApexForexBot.mq5 |
//|  The Apex Forex Trading bot, on its own in MetaTrader 5           |
//+------------------------------------------------------------------+
// SPDX-License-Identifier: GPL-3.0-or-later
//
// The website's trading bot (trading.apexacademypk.com), whole, inside MT5:
// no website, no bridge, no alerts. It reads the candles of every market you
// give it on the timeframes you choose (3m, 5m, 15m), runs the same strategy
// on them and trades this MT5 account by the same rules:
//
//  - the SBT models 1 to 5, 7A, 7B, 8A, 8B, 9 and 10 (Sbt.mqh, a line-by-line
//    port of the website's engine, checked against it on the same 10,931 test
//    scenarios), or the QML model (Qml.mqh) as the strategy;
//  - the price history is read only to find the present structure: setups
//    in it are never traded (no history). It reads at least 5,000 candles of
//    each market, always from the same first candle (kept between restarts),
//    as the website does; only entries made on live prices are traded;
//  - an entry is traded at once by the rules alone (no AI), in its own candle
//    or just after it; one the bot did not see in time is recorded as missed,
//    never traded late at another price;
//  - no trade when an opposite QML lies inside the setup's zone (on by
//    default), and none from 15 minutes before to 15 minutes after medium or
//    high impact news on the market's currencies (News.mqh);
//  - the risk rules (Risk.mqh): one position per market, at most 10 open, the
//    daily loss limit (3 %), the drawdown halt (20 %, until you press Resume),
//    each trade sized so its stop loses the risk per trade (1 % of equity);
//  - the 1:1 lock and the trailing stop (Trail.mqh): at 1R the stop moves to
//    +1R, then follows the best price 1R behind; the target stays.
// What the website shows on its pages is on the chart: a panel with every
// market's state and the account's limits, and the setup of the chart's
// market drawn on it (the zone, the levels, the BOS, the PD arrays, the
// planned entry, stop and target, the trailing stop's next move). Every
// decision is written to the Experts tab, as the website's log.
//
// The AI desk and the AI review are not part of it: they run on the website.
// Prices come from your broker, so a setup can differ from the website's
// where the broker's candles differ from the website's price service.
//
// Setup:
//  1. File -> Open Data Folder -> MQL5\Experts: copy the folder ApexForexBot
//     (this file and the .mqh files beside it) there.
//  2. Open ApexForexBot.mq5 in MetaEditor and compile it (F7).
//  3. Tools -> Options -> Expert Advisors: tick "Allow algorithmic trading",
//     and for the news filter "Allow WebRequest for listed URL" with
//     https://nfs.faireconomy.media (or set News calendar to MT5's own).
//  4. Drag the bot onto ONE chart (one is enough for every market), set the
//     markets and timeframes, and turn on Algo Trading.
// Try it on a demo account first. Trading involves risk; no result is promised.
#property copyright "Apex Forex Trading"
#property link      "https://trading.apexacademypk.com"
#property version   "1.00"
#property description "The Apex Forex Trading bot, standalone: the SBT models (or the QML model), the risk rules, the news filter, the 1:1 lock and the trailing stop, on your MT5 account."

#include <Trade\Trade.mqh>
#include "Sbt.mqh"
#include "Trail.mqh"
#include "Risk.mqh"
#include "Qml.mqh"
#include "News.mqh"
#include "Hours.mqh"

//+------------------------------------------------------------------+
//| Inputs: the website's settings, with the values of the live       |
//| accounts (the shared validation on, 20 % drawdown, 10 positions,  |
//| news 15 min before and after)                                     |
//+------------------------------------------------------------------+
enum ENUM_AFB_STRATEGY
  {
   AFB_STRATEGY_SBT = 0, // SBT models
   AFB_STRATEGY_QML = 1  // QML model
  };

enum ENUM_AFB_ZONE
  {
   AFB_ZONE_WICK = 0, // Wick: the whole candle
   AFB_ZONE_BODY = 1  // Body: low to open (bearish candle)
  };

enum ENUM_AFB_IMPACT
  {
   AFB_IMPACT_MEDIUM = 0, // Medium and high impact
   AFB_IMPACT_HIGH = 1    // High impact only
  };

enum ENUM_AFB_NEWS_FEED
  {
   AFB_NEWS_FOREX_FACTORY = 0, // Forex Factory, as the website (allow the URL)
   AFB_NEWS_MT5 = 1            // MT5's own economic calendar
  };

input group "Markets and strategy"
input string            InpSymbols          = "XAUUSD,EURUSD,GBPUSD,NAS100"; // Markets, comma separated (the broker's own names are found; empty: this chart's)
input bool              InpM3               = false; // Trade the 3m timeframe
input bool              InpM5               = true;  // Trade the 5m timeframe
input bool              InpM15              = false; // Trade the 15m timeframe
input ENUM_AFB_STRATEGY InpStrategy         = AFB_STRATEGY_SBT; // Strategy
input bool              InpAutoTrade        = true;  // Auto trade (off: signals only)

input group "Risk manager"
input double            InpRiskPct          = 1.0;   // Risk per trade, % of equity
input double            InpMaxDailyLossPct  = 3.0;   // Daily loss limit, % (no new trades today)
input double            InpMaxDrawdownPct   = 20.0;  // Max drawdown, % (halts until you resume)
input int               InpMaxOpenPositions = 5;     // Max open positions (one per market)
input double            InpTrailR           = 1.0;   // Lock 1:1 and trailing stop at R (0: off)

input group "Trading hours (Pakistan time, UTC+5)"
input bool              InpHours            = true;    // No new trades outside the trading hours
input string            InpHoursCurrencies  = "22:00"; // Currency pairs stop at (Pakistan time)
input string            InpHoursAll         = "00:00"; // Every market stops at (Pakistan time)
input string            InpHoursUntil       = "05:00"; // Trading again from (Pakistan time)

input group "News"
input bool              InpNews             = true;  // No trades around economic news
input int               InpNewsBefore       = 15;    // Minutes before a release
input int               InpNewsAfter        = 15;    // Minutes after it
input ENUM_AFB_IMPACT   InpNewsImpact       = AFB_IMPACT_MEDIUM; // Which news
input ENUM_AFB_NEWS_FEED InpNewsFeed        = AFB_NEWS_FOREX_FACTORY; // News calendar

input group "SBT strategy"
input int               InpSwingStrength    = 2;     // Swing strength (1-10)
input ENUM_AFB_ZONE     InpZone             = AFB_ZONE_WICK; // Zone
input double            InpStopBufferAtr    = 0.25;  // Stop buffer, ATR
input double            InpPdDistanceAtr    = 1.5;   // PD array distance, ATR
input int               InpMaxWaitCandles   = 200;   // Candles a setup waits for its retest
input double            InpMinCorrectionAtr = 1.0;   // Minimum correction, ATR
input bool              InpRequirePdArray   = false; // Require a PD array
input bool              InpTouchEntry       = false; // Enter on the first touch of the zone
input bool              InpModel1           = true;  // SBT Model 1
input bool              InpModel2           = true;  // SBT Model 2
input bool              InpModel3           = true;  // SBT Model 3
input bool              InpModel4           = true;  // SBT Model 4
input bool              InpModel5           = true;  // SBT Model 5
input bool              InpModel7A          = true;  // SBT Model 7A
input bool              InpModel7B          = true;  // SBT Model 7B
input bool              InpModel8A          = true;  // SBT Model 8A
input bool              InpModel8B          = true;  // SBT Model 8B
input bool              InpModel9           = true;  // SBT Model 9
input bool              InpModel10          = true;  // SBT Model 10
input bool              InpConditions       = true;  // The trader's conditions when Models 1-5 do not apply
input bool              InpModelOrder       = true;  // The order of the models (one trade at a time)
input bool              InpValidation       = true;  // The shared validation (momentum shift, BOS, impulse-correction, HH/HL)
input bool              InpStrictImpulse    = false; // Strict impulse-correction
input bool              InpQmlFilter        = true;  // No trade at an opposite QML
input bool              InpZoneAtTwo        = true;  // Area of 2 at point 2: its own candle, out to its wick
input bool              InpObExtreme        = true;  // Order block of Models 4 and 5: the highest bullish (lowest bearish) candle
input bool              InpSlFarEdge        = true;  // Stop beyond the far edge of the previous PD array
input bool              InpSlNearest        = true;  // Stop beyond the nearest structure (order block, FVG or swing low/high)
input bool              InpAreaFullWick     = true;  // Area of 1 to the whole wick (sweeps beyond Level 1 included)
input bool              InpWickTest         = true;  // A wick into the zone is the test (it may close back outside, not through)
input bool              InpTestAfterLeave   = true;  // The first test comes after the price leaves the zone (not the breaking move)
input bool              InpNextAfterClose   = true;  // After a trade closes, the next model at once (no cooldown)
input bool              InpStopEndsStructure = true; // A stop ends the structure (MSS): no other model takes it
input bool              InpTwoCandleShift   = true;  // Two candles closing through Level 2 end the structure's pending setups
input bool              InpPdFirstTest      = true;  // Models 9, 10: a previous PD array already tested (mitigated) is not traded again
input bool              InpLevel3Follows    = true;  // Level 3 follows the leg until the test; the target is the leg's furthest body
input bool              InpFiveWaves        = false; // 5 waves rule: five waves against the trend end it; the fifth wave's break of wave 3 is traded
input double            InpSlPips           = 0;     // Fixed stop, pips (0: the strategy's)
input double            InpTpPips           = 0;     // Fixed target, pips (0: Level 3's body)

input group "MetaTrader"
input long              InpMagic            = 7319001; // Magic number (one per bot; +3, +5, +15 for the timeframes)
input int               InpSlippage         = 30;    // Max slippage, points
input bool              InpDraw             = true;  // Draw the setup on the chart
input bool              InpPanel            = true;  // Show the panel
input bool              InpPopups           = true;  // Pop-up alert on every trade
input bool              InpPush             = false; // Push notification on every trade (MT5 mobile app)

//+------------------------------------------------------------------+
//| Constants                                                         |
//+------------------------------------------------------------------+
#define AFB_HISTORY_MIN   5000   // candles read at least, where the broker has them
#define AFB_HISTORY_MAX   7000   // the start moves forward past this many
#define AFB_LATE_ENTRY_MS 90000  // an entry seen this long after the previous look in its candle is still in time
#define AFB_KEEP_IDS      2000
#define AFB_KEEP_LOGGED   3000
#define AFB_NEWS_URL      "https://nfs.faireconomy.media/ff_calendar_thisweek.json"
#define AFB_NEWS_EVERY_MS 3600000 // the calendar asks its readers not to come more often
#define AFB_NEWS_RETRY_MS 600000

// The academy's colours.
#define AFB_GOLD   C'212,168,76'
#define AFB_GOLD2  C'240,208,128'
#define AFB_NAVY   C'2,7,30'
#define AFB_PANEL  C'3,13,48'
#define AFB_TEXT   C'230,235,245'
#define AFB_MUTED  C'150,160,190'
#define AFB_UP     C'46,230,168'
#define AFB_DOWN   C'255,90,126'
#define AFB_WARN   C'255,195,92'
#define AFB_ROYAL  C'125,151,255'

//+------------------------------------------------------------------+
//| Globals                                                           |
//+------------------------------------------------------------------+
CTrade         g_trade;
string         g_gv;               // "AFB<magic>|": the prefix of the bot's global variables
bool           g_autoTrade = true;
bool           g_halted = false;
double         g_peak = 0;
double         g_dayStart = 0;
long           g_day = -1;
AfbNewsEvent   g_news[];
long           g_newsRead = 0;     // when the calendar was last read (0: never)
long           g_newsTried = 0;
string         g_newsError = "";
bool           g_newsWarned = false;
string         g_log[];            // the newest lines of the log, for the panel
ulong          g_lastRun = 0;
long           g_lastDraw = 0;
AfbRiskSettings g_risk;
AfbNewsRules   g_newsRules;

//+------------------------------------------------------------------+
//| Small helpers                                                     |
//+------------------------------------------------------------------+
bool AfbTester() { return MQLInfoInteger(MQL_TESTER) != 0; }

// The time now on the trade server, in ms (the candles' clock).
long AfbNowMs()
  {
   datetime t = AfbTester() ? TimeCurrent() : TimeTradeServer();
   if(TimeCurrent() > t)
      t = TimeCurrent();
   return (long)t * 1000;
  }

// The time now in UTC, in ms (the news calendar's clock).
long AfbUtcMs() { return (long)TimeGMT() * 1000; }

// Trading hours, Pakistan time (Hours.mqh, as the website's lib/hours.ts): why a
// new trade on market 'canon' is held back now ("Not traded: ..."), or "".
string AfbHoursHold(const string canon)
  {
   return AfbHoursHoldAt(canon, InpHours, InpHoursCurrencies, InpHoursAll, InpHoursUntil, AfbUtcMs());
  }

string AfbCanon(const string symbol); // below

// The broker's name for market 'wanted' ("XAUUSD" may be "XAUUSD.m",
// or "NAS100" "USTEC"): the name itself when offered, else the first symbol
// whose website name (AfbCanon) is the same; "" when none.
string AfbBrokerSymbol(const string wanted)
  {
   if(SymbolSelect(wanted, true))
      return wanted;
   string up = wanted;
   StringToUpper(up);
   int total = SymbolsTotal(false);
   for(int i = 0; i < total; i++)
     {
      string name = SymbolName(i, false);
      if(AfbCanon(name) == up && SymbolSelect(name, true))
         return name;
     }
   return "";
  }

// A price as the website writes it (8 significant digits).
string AfbP8(const double x) { return StringFormat("%.8g", x); }

// "2025-12-15 14:05" of a candle time in ms (the trade server's clock).
string AfbClock(const long ms) { return TimeToString((datetime)(ms / 1000), TIME_DATE | TIME_MINUTES); }

uint AfbHash(const string text)
  {
   uint h = 2166136261;
   int n = StringLen(text);
   for(int i = 0; i < n; i++)
     {
      h ^= (uint)StringGetCharacter(text, i);
      h *= 16777619;
     }
   return h;
  }

double AfbGv(const string name, const double fallback)
  {
   string key = g_gv + name;
   return GlobalVariableCheck(key) ? GlobalVariableGet(key) : fallback;
  }

void AfbGvSet(const string name, const double value) { GlobalVariableSet(g_gv + name, value); }
void AfbGvDel(const string name) { GlobalVariableDel(g_gv + name); }

bool AfbHas(const string &list[], const string item)
  {
   for(int i = ArraySize(list) - 1; i >= 0; i--)
      if(list[i] == item)
         return true;
   return false;
  }

void AfbPush(string &list[], const string item, const int keep)
  {
   int n = ArraySize(list);
   if(n >= keep)
     {
      for(int i = 1; i < n; i++)
         list[i - 1] = list[i];
      list[n - 1] = item;
      return;
     }
   ArrayResize(list, n + 1, 256);
   list[n] = item;
  }

void AfbRemove(string &list[], const string item)
  {
   int n = ArraySize(list), k = 0;
   for(int i = 0; i < n; i++)
      if(list[i] != item)
         list[k++] = list[i];
   ArrayResize(list, k);
  }

// The website's log: the Experts tab, the panel, and for trades a pop-up and a push.
void AfbLog(const string kind, const string text)
  {
   Print("[", kind, "] ", text);
   string line = TimeToString(TimeCurrent(), TIME_MINUTES) + "  " + text;
   int n = ArraySize(g_log);
   if(n >= 4)
     {
      for(int i = 1; i < n; i++)
         g_log[i - 1] = g_log[i];
      g_log[n - 1] = line;
     }
   else
     {
      ArrayResize(g_log, n + 1);
      g_log[n] = line;
     }
   if(kind == "trade" && !AfbTester())
     {
      if(InpPopups)
         Alert("Apex Forex Bot: ", text);
      if(InpPush)
         SendNotification("Apex Forex Bot: " + (StringLen(text) > 250 ? StringSubstr(text, 0, 250) : text));
     }
  }

// The timeframe's name as the website writes it.
string AfbTfName(const ENUM_TIMEFRAMES tf)
  {
   if(tf == PERIOD_M3) return "3m";
   if(tf == PERIOD_M5) return "5m";
   if(tf == PERIOD_M15) return "15m";
   return EnumToString(tf);
  }

// The market's name as the website knows it ("XAUUSD", "EURUSD", "NAS100"),
// for the news it concerns and its pip.
string AfbCanon(const string symbol)
  {
   string base = SymbolInfoString(symbol, SYMBOL_CURRENCY_BASE);
   string quote = SymbolInfoString(symbol, SYMBOL_CURRENCY_PROFIT);
   string up = symbol;
   StringToUpper(up);
   StringToUpper(base);
   StringToUpper(quote);
   if(StringLen(base) == 3 && StringLen(quote) == 3 && base != quote && StringFind(up, base) == 0)
      return base + quote;
   if(StringFind(up, "PAXG") == 0)
      return "PAXGUSD";
   if(StringFind(up, "NAS") == 0 || StringFind(up, "USTEC") == 0 || StringFind(up, "US100") == 0 || StringFind(up, "NDX") == 0)
      return "NAS100";
   if(StringFind(up, "US30") == 0 || StringFind(up, "DJ") == 0 || StringFind(up, "WS30") == 0)
      return "US30";
   if(StringFind(up, "USOIL") == 0 || StringFind(up, "WTI") == 0 || StringFind(up, "XTI") == 0 || StringFind(up, "CL") == 0)
      return "USOIL";
   string out = "";
   int n = StringLen(up);
   for(int i = 0; i < n; i++)
     {
      int ch = StringGetCharacter(up, i);
      if((ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9'))
         out += ShortToString((ushort)ch);
      else
         break;
     }
   return out;
  }

// "XAU/USD", as the website shows a market.
string AfbDisplay(const string canon)
  {
   if(StringLen(canon) == 6 && canon != "NAS100" && canon != "USOIL")
      return StringSubstr(canon, 0, 3) + "/" + StringSubstr(canon, 3);
   if(canon == "PAXGUSD")
      return "PAXG/USD";
   return canon;
  }

// The website's pip of a market (for the fixed stop and target in pips).
double AfbPipSize(const string canon)
  {
   if(canon == "NAS100" || canon == "US30") return 1;
   if(canon == "USOIL") return 0.01;
   if(StringFind(canon, "XAU") == 0 || StringFind(canon, "PAXG") == 0) return 0.1;
   if(StringFind(canon, "XAG") == 0 || (StringLen(canon) >= 3 && StringSubstr(canon, StringLen(canon) - 3) == "JPY")) return 0.01;
   return 0.0001;
  }

string AfbModelName(const int model) { return "SBT Model " + SbtModelLabel(model); }

// The strategy's rules (the website's sbtRules()).
void AfbRules(const string canon, SbtSettings &s)
  {
   SbtSettings defaults;
   s = defaults;
   int k = InpSwingStrength < 1 ? 1 : (InpSwingStrength > 10 ? 10 : InpSwingStrength);
   s.swingStrength = k;
   s.zoneBody = InpZone == AFB_ZONE_BODY;
   s.zoneAtTwo = InpZoneAtTwo;
   s.blockExtreme = InpObExtreme;
   s.stopBufferAtr = InpStopBufferAtr;
   s.stopFarEdge = InpSlFarEdge;
   s.stopNearest = InpSlNearest;
   s.areaFullWick = InpAreaFullWick;
   s.wickTest = InpWickTest;
   s.testAfterLeave = InpTestAfterLeave;
   s.nextAfterClose = InpNextAfterClose;
   s.stopEndsStructure = InpStopEndsStructure;
   s.twoCandleShift = InpTwoCandleShift;
   s.pdFirstTest = InpPdFirstTest;
   s.level3Follows = InpLevel3Follows;
   s.fiveWaves = InpFiveWaves;
   s.model1 = InpModel1;
   s.model2 = InpModel2;
   s.model3 = InpModel3;
   s.model4 = InpModel4;
   s.model5 = InpModel5;
   s.model7a = InpModel7A;
   s.model7b = InpModel7B;
   s.model8a = InpModel8A;
   s.model8b = InpModel8B;
   s.model9 = InpModel9;
   s.model10 = InpModel10;
   s.conditions = InpConditions;
   s.modelOrder = InpModelOrder;
   s.validation = InpValidation;
   s.minCorrectionAtr = InpMinCorrectionAtr;
   s.strictImpulse = InpStrictImpulse;
   s.requirePdArray = InpRequirePdArray;
   s.touchEntry = InpTouchEntry;
   s.pdDistanceAtr = InpPdDistanceAtr;
   s.maxArmedCandles = InpMaxWaitCandles;
   double pip = AfbPipSize(canon);
   s.fixedStop = InpSlPips * pip;
   s.fixedTarget = InpTpPips * pip;
  }

void AfbCandleOf(const MqlRates &r, const bool closed, SbtCandle &c)
  {
   c.openTime = (long)r.time * 1000;
   c.open = r.open;
   c.high = r.high;
   c.low = r.low;
   c.close = r.close;
   c.volume = (double)r.tick_volume;
   c.closed = closed;
  }

bool AfbSameCandle(const SbtCandle &a, const SbtCandle &b)
  {
   return a.openTime == b.openTime && a.open == b.open && a.high == b.high && a.low == b.low && a.close == b.close;
  }

//+------------------------------------------------------------------+
//| The account: positions of the bot, the day, the peak, the halt    |
//+------------------------------------------------------------------+
// The bot's magic numbers: one per timeframe (the magic number plus the
// timeframe's minutes: 3, 5, 15), and the plain one of positions placed
// before positions had a timeframe.
long AfbMagicFor(const ENUM_TIMEFRAMES tf) { return InpMagic + PeriodSeconds(tf) / 60; }

// The markets (symbol and magic) whose last trade closed at its stop, its
// trailing stop or its break-even stop (OnTradeTransaction), until the
// engine is told (CAfbMarket::ReleaseClosed): a stop ends the structure
// (InpStopEndsStructure).
string g_afbStopped[];
void AfbNoteClose(const string sym, const long magic, const bool stopped)
  {
   string key = sym + "|" + IntegerToString(magic);
   int n = ArraySize(g_afbStopped);
   for(int i = 0; i < n; i++)
      if(g_afbStopped[i] == key)
        {
         if(!stopped)
           {
            g_afbStopped[i] = g_afbStopped[n - 1];
            ArrayResize(g_afbStopped, n - 1);
           }
         return;
        }
   if(!stopped)
      return;
   ArrayResize(g_afbStopped, n + 1, 16);
   g_afbStopped[n] = key;
  }
bool AfbClosedAtStop(const string sym, const long magic)
  {
   string key = sym + "|" + IntegerToString(magic);
   for(int i = 0; i < ArraySize(g_afbStopped); i++)
      if(g_afbStopped[i] == key)
         return true;
   return false;
  }
bool AfbIsBotMagic(const long magic)
  {
   return magic == InpMagic || magic == AfbMagicFor(PERIOD_M3) || magic == AfbMagicFor(PERIOD_M5) || magic == AfbMagicFor(PERIOD_M15);
  }
bool AfbNetting()
  {
   ENUM_ACCOUNT_MARGIN_MODE mode = (ENUM_ACCOUNT_MARGIN_MODE)AccountInfoInteger(ACCOUNT_MARGIN_MODE);
   return mode != ACCOUNT_MARGIN_MODE_RETAIL_HEDGING;
  }

int AfbBotPositions()
  {
   int n = 0;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong t = PositionGetTicket(i);
      if(t == 0)
         continue;
      if(AfbIsBotMagic(PositionGetInteger(POSITION_MAGIC)))
         n++;
     }
   return n;
  }

// The bot's position on a market and timeframe (one per market AND timeframe,
// as the website: a setup on 5m and one on 15m are both traded): its ticket
// (0: none) and side. A netting account holds one position per market, so
// there any of the bot's positions on the market counts; so does one placed
// with the plain magic number (before positions had a timeframe).
ulong AfbPositionOn(const string symbol, const ENUM_TIMEFRAMES tf, bool &isLong)
  {
   bool netting = AfbNetting();
   long mine = AfbMagicFor(tf);
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong t = PositionGetTicket(i);
      if(t == 0)
         continue;
      long magic = PositionGetInteger(POSITION_MAGIC);
      if(!AfbIsBotMagic(magic) || PositionGetString(POSITION_SYMBOL) != symbol)
         continue;
      if(!netting && magic != mine && magic != InpMagic)
         continue; // another timeframe's
      isLong = PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY;
      return t;
     }
   return 0;
  }

void AfbSaveAccount()
  {
   AfbGvSet("peak", g_peak);
   AfbGvSet("dayStart", g_dayStart);
   AfbGvSet("day", (double)g_day);
   AfbGvSet("halted", g_halted ? 1 : 0);
   AfbGvSet("auto", g_autoTrade ? 1 : 0);
  }

// Roll the day (UTC) and track the equity peak; the drawdown halt.
void AfbMark()
  {
   double equity = AccountInfoDouble(ACCOUNT_EQUITY);
   long today = AfbUtcMs() / 86400000;
   bool changed = false;
   if(today != g_day)
     {
      g_day = today;
      g_dayStart = equity;
      changed = true;
     }
   if(equity > g_peak)
     {
      g_peak = equity;
      changed = true;
     }
   AfbAccountView view;
   view.equity = equity;
   view.peakEquity = g_peak;
   if(!g_halted && AfbDrawdownReached(view, g_risk))
     {
      g_halted = true;
      changed = true;
      AfbLog("risk", "Trading halted: the account is " + DoubleToString(AfbDrawdownPct(equity, g_peak), 1) + " % below its peak (limit "
             + DoubleToString(g_risk.maxDrawdownPct, 0) + " %). Open positions keep their stops; no new trade is placed until you press Resume.");
      if(!AfbTester())
        {
         if(InpPopups) Alert("Apex Forex Bot: trading halted at the drawdown limit.");
         if(InpPush) SendNotification("Apex Forex Bot: trading halted at the drawdown limit.");
        }
     }
   if(changed)
      AfbSaveAccount();
  }

void AfbView(const string symbol, const ENUM_TIMEFRAMES tf, AfbAccountView &view, const bool excludeSymbol)
  {
   view.equity = AccountInfoDouble(ACCOUNT_EQUITY);
   view.freeMargin = AccountInfoDouble(ACCOUNT_MARGIN_FREE);
   view.dayStartEquity = g_dayStart;
   view.peakEquity = g_peak;
   view.openPositions = AfbBotPositions();
   bool isLong = false;
   view.positionOnSymbol = AfbPositionOn(symbol, tf, isLong) != 0;
   view.halted = g_halted;
   if(excludeSymbol && view.positionOnSymbol)
     {
      view.positionOnSymbol = false;
      view.openPositions = view.openPositions > 0 ? view.openPositions - 1 : 0;
     }
  }

// What the broker says about one lot at these prices.
void AfbLots(const string symbol, const bool buy, const double entry, const double stop, AfbLotInfo &info)
  {
   double profit = 0, margin = 0;
   ENUM_ORDER_TYPE type = buy ? ORDER_TYPE_BUY : ORDER_TYPE_SELL;
   if(OrderCalcProfit(type, symbol, 1.0, entry, stop, profit) && profit < 0)
      info.lossPerLot = -profit;
   if(OrderCalcMargin(type, symbol, 1.0, entry, margin) && margin > 0)
      info.marginPerLot = margin;
   info.volumeMin = SymbolInfoDouble(symbol, SYMBOL_VOLUME_MIN);
   info.volumeMax = SymbolInfoDouble(symbol, SYMBOL_VOLUME_MAX);
   info.volumeStep = SymbolInfoDouble(symbol, SYMBOL_VOLUME_STEP);
  }

double AfbToTick(const string symbol, const double price)
  {
   double tick = SymbolInfoDouble(symbol, SYMBOL_TRADE_TICK_SIZE);
   int digits = (int)SymbolInfoInteger(symbol, SYMBOL_DIGITS);
   if(tick > 0)
      return NormalizeDouble(MathRound(price / tick) * tick, digits);
   return NormalizeDouble(price, digits);
  }

//+------------------------------------------------------------------+
//| The trailing stop's state of a position, kept between restarts   |
//+------------------------------------------------------------------+
bool AfbLoadTrail(const ulong ticket, AfbTrail &t)
  {
   string k = "t" + IntegerToString((long)ticket) + "|";
   if(!GlobalVariableCheck(g_gv + k + "first"))
      return false;
   t.first = AfbGv(k + "first", 0);
   t.risk = AfbGv(k + "risk", 0);
   t.best = AfbGv(k + "best", 0);
   t.locked = (int)AfbGv(k + "locked", -1);
   return t.risk > 0;
  }

void AfbSaveTrail(const ulong ticket, const AfbTrail &t)
  {
   string k = "t" + IntegerToString((long)ticket) + "|";
   AfbGvSet(k + "first", t.first);
   AfbGvSet(k + "risk", t.risk);
   AfbGvSet(k + "best", t.best);
   AfbGvSet(k + "locked", t.locked);
  }

void AfbForgetTrail(const ulong ticket)
  {
   string k = "t" + IntegerToString((long)ticket) + "|";
   AfbGvDel(k + "first");
   AfbGvDel(k + "risk");
   AfbGvDel(k + "best");
   AfbGvDel(k + "locked");
   AfbGvDel(k + "virtual");
  }

// The stop and the trail of the open positions: the website's runTick()
// before the strategy (the stops and the targets are the broker's).
void AfbManagePositions()
  {
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0 || !AfbIsBotMagic(PositionGetInteger(POSITION_MAGIC)))
         continue;
      string sym = PositionGetString(POSITION_SYMBOL);
      bool isLong = PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY;
      double open = PositionGetDouble(POSITION_PRICE_OPEN);
      double sl = PositionGetDouble(POSITION_SL);
      double tp = PositionGetDouble(POSITION_TP);
      double bid = SymbolInfoDouble(sym, SYMBOL_BID), ask = SymbolInfoDouble(sym, SYMBOL_ASK);
      if(!(bid > 0) || !(ask > 0))
         continue;
      int digits = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
      string k = "t" + IntegerToString((long)ticket) + "|";
      // A stop the broker could not take yet (too near the price): kept by the bot.
      double virt = AfbGv(k + "virtual", 0);
      double point = SymbolInfoDouble(sym, SYMBOL_POINT);
      long level = SymbolInfoInteger(sym, SYMBOL_TRADE_STOPS_LEVEL);
      long freeze = SymbolInfoInteger(sym, SYMBOL_TRADE_FREEZE_LEVEL);
      double gap = (double)(level > freeze ? level : freeze) * point;
      if(virt > 0 && (isLong ? virt <= bid - gap : virt >= ask + gap) && (isLong ? virt > sl : (sl <= 0 || virt < sl)))
        {
         if(g_trade.PositionModify(ticket, virt, tp))
           {
            AfbGvDel(k + "virtual");
            sl = virt;
            virt = 0;
           }
        }
      if(virt > 0 && (isLong ? bid <= virt : ask >= virt))
        {
         if(g_trade.PositionClose(ticket))
            AfbLog("trade", (isLong ? "Closed long " : "Closed short ") + sym + " at its trailing stop " + DoubleToString(virt, digits)
                   + " (kept by the bot: the broker did not take a stop that near the price).");
         continue;
        }
      if(!(InpTrailR > 0))
         continue;
      AfbTrail t;
      if(!AfbLoadTrail(ticket, t))
        {
         if(!(sl > 0) || !AfbStartTrail(open, sl, t))
            continue;
         AfbSaveTrail(ticket, t);
        }
      double stop = virt > 0 ? virt : sl;
      if(!(stop > 0))
         stop = t.first;
      int was = t.locked;
      double bestBefore = t.best;
      int event = AFB_TRAIL_NONE;
      double now = isLong ? bid : ask;
      double next = AfbTrailStop(isLong, open, stop, t, now, now, InpTrailR, event);
      if(t.best != bestBefore)
         AfbGvSet(k + "best", t.best);
      double target = tp;
      next = AfbToTick(sym, next);
      bool moved = isLong ? next > stop : next < stop;
      if(!moved || !MathIsValidNumber(next) || next <= 0 || (target > 0 && (isLong ? next >= target : next <= target)))
        {
         if(t.locked != was)
           {
            t.locked = was;
            AfbGvSet(k + "locked", t.locked);
           }
         continue;
        }
      bool brokerTakes = isLong ? next <= bid - gap : next >= ask + gap;
      if(brokerTakes && g_trade.PositionModify(ticket, next, tp))
         AfbGvDel(k + "virtual");
      else
         AfbGvSet(k + "virtual", next); // kept by the bot until the broker can take it
      AfbGvSet(k + "locked", t.locked);
      if(event == AFB_TRAIL_LOCKED)
        {
         string name = (isLong ? "BUY" : "SELL");
         name += " on " + sym;
         string reached = DoubleToString((isLong ? t.best - open : open - t.best) / t.risk, 2);
         if(was < 0)
            AfbLog("trade", "Trailing stop: " + name + " went " + reached + "R its way (best " + DoubleToString(t.best, digits) + "); its stop moved from "
                   + DoubleToString(t.first, digits) + " to " + DoubleToString(next, digits) + ", +" + IntegerToString(t.locked) + "R locked (the full "
                   + DoubleToString(InpTrailR, 2) + ":1; the entry was " + DoubleToString(open, digits) + "). It now follows the best price "
                   + DoubleToString(InpTrailR, 2) + "R behind; the target stays at " + DoubleToString(tp, digits) + ".");
         else
            AfbLog("trade", "Trailing stop: " + name + " reached " + reached + "R (best " + DoubleToString(t.best, digits) + "); its stop is now "
                   + DoubleToString(next, digits) + ", +" + IntegerToString(t.locked) + "R locked.");
        }
     }
  }

// The bot's global variables of positions that are closed.
void AfbCleanTrails()
  {
   for(int i = GlobalVariablesTotal() - 1; i >= 0; i--)
     {
      string name = GlobalVariableName(i);
      if(StringFind(name, g_gv + "t") != 0)
         continue;
      string rest = StringSubstr(name, StringLen(g_gv) + 1);
      int bar = StringFind(rest, "|");
      if(bar <= 0)
         continue;
      ulong ticket = (ulong)StringToInteger(StringSubstr(rest, 0, bar));
      if(!PositionSelectByTicket(ticket))
         GlobalVariableDel(name);
     }
  }

//+------------------------------------------------------------------+
//| The news calendar                                                 |
//+------------------------------------------------------------------+
void AfbReadNews()
  {
   if(!InpNews || AfbTester())
      return;
   long now = AfbUtcMs();
   if(g_newsTried > 0 && now >= g_newsTried && now - g_newsTried < (g_newsError != "" ? AFB_NEWS_RETRY_MS : AFB_NEWS_EVERY_MS))
      return;
   g_newsTried = now;
   string error = "";
   AfbNewsEvent events[];
   if(InpNewsFeed == AFB_NEWS_MT5)
     {
      MqlCalendarValue values[];
      datetime from = TimeTradeServer() - 2 * 86400, to = TimeTradeServer() + 8 * 86400;
      long offset = (long)(TimeTradeServer() - TimeGMT()); // the calendar is in the trade server's time
      if(CalendarValueHistory(values, from, to) && ArraySize(values) > 0)
        {
         for(int i = 0; i < ArraySize(values); i++)
           {
            MqlCalendarEvent ev;
            MqlCalendarCountry country;
            if(!CalendarEventById(values[i].event_id, ev) || !CalendarCountryById(ev.country_id, country))
               continue;
            if(ev.importance != CALENDAR_IMPORTANCE_HIGH && ev.importance != CALENDAR_IMPORTANCE_MODERATE)
               continue;
            int n = ArraySize(events);
            ArrayResize(events, n + 1, 64);
            events[n].time = ((long)values[i].time - offset) * 1000;
            events[n].high = ev.importance == CALENDAR_IMPORTANCE_HIGH;
            events[n].currency = country.currency == "ALL" ? "All" : country.currency;
            events[n].title = ev.name;
           }
         // In time order.
         for(int i = 1; i < ArraySize(events); i++)
           {
            AfbNewsEvent e;
            e = events[i];
            int at = i;
            while(at > 0 && events[at - 1].time > e.time)
              {
               events[at] = events[at - 1];
               at--;
              }
            events[at] = e;
           }
        }
      else
         error = "MT5's economic calendar gave no releases (error " + IntegerToString(GetLastError()) + ")";
     }
   else
     {
      char data[];
      char result[];
      string headers;
      ResetLastError();
      int code = WebRequest("GET", AFB_NEWS_URL, "Accept: application/json\r\nUser-Agent: Mozilla/5.0 (compatible; calendar-reader)\r\n", 8000, data, result, headers);
      if(code == -1)
         error = GetLastError() == 4014
                 ? "WebRequest is not allowed for https://nfs.faireconomy.media (Tools -> Options -> Expert Advisors)"
                 : "it did not answer (error " + IntegerToString(GetLastError()) + ")";
      else if(code != 200)
         error = "the calendar answered with error " + IntegerToString(code);
      else
        {
         uchar bytes[];
         int size = ArraySize(result);
         ArrayResize(bytes, size);
         for(int i = 0; i < size; i++)
            bytes[i] = (uchar)result[i];
         string body = CharArrayToString(bytes, 0, size, CP_UTF8);
         if(!AfbParseCalendar(body, events))
            error = "the answer is not a calendar";
        }
     }
   if(error == "")
     {
      ArrayResize(g_news, ArraySize(events));
      for(int i = 0; i < ArraySize(events); i++)
         g_news[i] = events[i];
      g_newsRead = now;
      g_newsError = "";
      if(g_newsWarned)
        {
         g_newsWarned = false;
         AfbLog("info", "The news calendar is read again.");
        }
     }
   else
     {
      g_newsError = error;
      if(!g_newsWarned)
        {
         g_newsWarned = true;
         AfbLog("risk", "The news calendar could not be read (" + error + "). "
                + (g_newsRead > 0 ? "The copy read before is used meanwhile."
                   : "No copy of it is kept yet, so no trade is held back around news until it can be read; the bot tries again every ten minutes."));
        }
     }
  }

//+------------------------------------------------------------------+
//| A signal: the setup as the panel shows it and the order takes it  |
//+------------------------------------------------------------------+
struct AfbSignal
  {
   bool              directional; // triggered or entered: a trade signal
   bool              buy;
   double            entry;
   double            stop;
   double            takeProfit;
   double            rewardRisk;
   string            reasoning;
   string            note;
                     AfbSignal() { directional = false; buy = true; entry = 0; stop = 0; takeProfit = 0; rewardRisk = 0; reasoning = ""; note = ""; }
  };

string AfbPdList(const SbtSetup &s)
  {
   string out = "";
   for(int i = 0; i < ArraySize(s.confirmations); i++)
      out += (i > 0 ? ", " : "") + SbtPdName(s.confirmations[i].kind, s.confirmations[i].bullish);
   return out;
  }

// The website's signalFor(): the levels (before the retest: the plan) and the texts.
void AfbSignalFor(CSbtEngine &engine, const SbtSetup &s, AfbSignal &sig)
  {
   bool bull = s.direction == SBT_BULLISH;
   bool signal = s.status == SBT_TRIGGERED || s.status == SBT_ENTERED;
   sig.directional = signal;
   sig.buy = bull;
   SbtSettings rules;
   engine.GetSettings(rules);
   double buffer = rules.stopBufferAtr * engine.Atr();
   sig.stop = s.stop > 0 ? s.stop : SbtPlannedStop(s, buffer, rules.stopFarEdge);
   sig.takeProfit = s.target > 0 ? s.target : SbtLevel3Target(s);
   sig.entry = s.entry > 0 ? s.entry : (s.retest.index >= 0 ? s.retest.price : (bull ? s.zoneTop : s.zoneBottom));
   if(s.stop <= 0 && rules.fixedStop > 0)
      sig.stop = bull ? sig.entry - rules.fixedStop : sig.entry + rules.fixedStop;
   if(s.target <= 0 && rules.fixedTarget > 0)
      sig.takeProfit = bull ? sig.entry + rules.fixedTarget : sig.entry - rules.fixedTarget;
   sig.rewardRisk = AfbRewardRisk(bull, sig.entry, sig.stop, sig.takeProfit);
   string pd = AfbPdList(s);
   string zone = SbtZoneName(s);
   string middle = ", ";
   string block = InpObExtreme ? (bull ? "lowest bearish" : "highest bullish") : (bull ? "last bearish" : "last bullish"); // Models 4 and 5
   if(s.model == 2)
     {
      middle = bull ? ", a demand candle" : ", a supply candle";
      middle += " whose body touches the area of 1, ";
     }
   else if(s.model == 3)
      middle = ", a fair value gap overlapping the area of 1, ";
   else if(s.model == 4)
     {
      middle = ", the " + block + " candle before the BOS (the MCOB)";
      middle += " with a fair value gap after it, ";
     }
   else if(s.model == 5)
     {
      middle = ", the " + block + " candle on the area of 1 (the SCOB)";
      middle += " with a fair value gap after it, ";
     }
   else if(s.model == 71 || s.model == 72)
     {
      string what = s.model == 71 ? (bull ? "a support above it" : "a resistance below it") : "an IDM order block above it";
      middle = ", the demand at the area of 2 tested before the BOS, " + what + " to induce early entries, broken, ";
     }
   else if(s.model == 81 || s.model == 82)
     {
      string what = s.model == 81 ? (bull ? "a support above it" : "a resistance below it") : "an IDM order block above it";
      middle = ", no PD array on the area of 1, " + what + " to induce early entries, broken, ";
     }
   else if(s.model == 9)
      middle = ", no PD array on the area of 1 and no inducement, the previous PD array tested and a close in the area of 1, ";
   else if(s.model == 10)
     {
      string how = s.retest.index >= 0 ? (s.pdTouched ? "the previous PD array tested" : "the mitigation swept")
                   : (s.mitigation <= 0 ? "the previous PD array tested"
                      : (s.gapTop > s.gapBottom ? "the previous PD array tested or the mitigation swept" : "the mitigation swept"));
      middle = ", a PD array tested at the area of 2 and no inducement, " + how + " and a close in the area of 2, ";
     }
   sig.reasoning = AfbModelName(s.model) + ", " + SbtDirectionName(s.direction) + ": 1-2-3 with a BOS beyond Level 1" + middle
                   + (s.retest.index >= 0 ? "the " + zone + " retested" : "waiting for the retest of the " + zone)
                   + (pd != "" ? "; PD arrays: " + pd : "") + ".";
   if(s.status == SBT_ARMED)
     {
      sig.note = "Setup armed: waiting for the retest of the " + zone + ".";
      if(s.shiftedFrom > 0)
         sig.note += " " + AfbModelName(s.shiftedFrom) + (s.shiftedOnStop ? " was stopped out" : " was invalidated")
                     + ": the structure carries on as " + AfbModelName(s.model) + ".";
     }
   else if(s.status == SBT_TRIGGERED)
      sig.note = "Retest confirmed: entry at the next candle's open.";
   else if(s.status == SBT_ENTERED)
      sig.note = "";
   else if(s.status == SBT_TARGET)
      sig.note = "The target was reached.";
   else if(s.status == SBT_STOPPED)
      sig.note = "The stop was reached.";
   else
      sig.note = s.note;
  }

// The setup the panel shows and the chart draws (the website's
// currentSetup()): one entered (on live prices), then triggered, then armed
// (of two on one structure, the nearer zone); nothing in play: the newest
// trade that ended, until a newer structure breaks. -1: none.
double AfbDistance(const SbtSetup &x, const double price)
  {
   return price > x.zoneTop ? price - x.zoneTop : (price < x.zoneBottom ? x.zoneBottom - price : 0);
  }

int AfbCurrentSetup(CSbtEngine &engine, const double price)
  {
   int n = ArraySize(engine.setups);
   for(int w = 0; w < 3; w++)
     {
      ENUM_SBT_STATUS want = w == 0 ? SBT_ENTERED : (w == 1 ? SBT_TRIGGERED : SBT_ARMED);
      int found = -1;
      for(int i = n - 1; i >= 0; i--)
        {
         if(engine.setups[i].status != want || (want == SBT_ENTERED && engine.setups[i].historical))
            continue;
         if(found < 0)
           {
            found = i;
            continue;
           }
         if(want == SBT_ARMED && engine.setups[i].level1.time == engine.setups[found].level1.time
            && engine.setups[i].direction == engine.setups[found].direction)
            if(AfbDistance(engine.setups[i], price) < AfbDistance(engine.setups[found], price))
               found = i;
        }
      if(found >= 0)
         return found;
     }
   int last = -1;
   long lastTime = -1;
   for(int i = n - 1; i >= 0; i--)
     {
      if(engine.setups[i].historical || (engine.setups[i].status != SBT_TARGET && engine.setups[i].status != SBT_STOPPED))
         continue;
      long t = engine.setups[i].updated > engine.setups[i].outcomeTime ? engine.setups[i].updated : engine.setups[i].outcomeTime;
      if(t > lastTime)
        {
         last = i;
         lastTime = t;
        }
     }
   SbtValidation check;
   engine.GetValidation(check);
   return (last >= 0 && check.time <= lastTime) ? last : -1;
  }

//+------------------------------------------------------------------+
//| A market on one timeframe                                         |
//+------------------------------------------------------------------+
class CAfbMarket
  {
public:
   string            symbol;    // the broker's name
   string            canon;     // the website's name (XAUUSD), for the news and the pip
   string            display;   // "XAU/USD"
   ENUM_TIMEFRAMES   tf;
   string            tfName;    // "5m"
   long              step;      // the candle's length in ms
   string            key;       // "mt5:XAUUSD:5m"
   string            name;      // "XAU/USD 5m"
   bool              ready;
   CSbtEngine        engine;    // fed the closed candles only
   CSbtEngine        scratch;   // a copy with the forming candle, at every look (the website's replay())
   SbtCandle         candles[]; // the closed candles read, from the start, oldest first
   SbtCandle         forming;   // the candle forming now
   bool              hasForming;
   long              liveSince; // candles that closed before this are history
   long              lastTick;  // the bot's previous look
   string            traded[];  // setups whose entry was handled (never twice)
   string            outcomeIds[];
   string            outcomeTexts[];
   string            logged[];  // events written to the log once
   string            status;    // the panel's line
   string            draw;      // what the chart shows, to redraw only on a change
   AfbQmlSetup       qmlDraw;   // the QML model's setup in play, for the chart
   bool              hasQmlDraw;
   long              shownFormingTime;
   double            shownFormingClose;

                     CAfbMarket()
     {
      ready = false;
      hasForming = false;
      liveSince = 0;
      lastTick = 0;
      status = "Reading the price history...";
      draw = "";
      hasQmlDraw = false;
      shownFormingTime = 0;
      shownFormingClose = 0;
     }

   void              Setup(const string sym, const ENUM_TIMEFRAMES period)
     {
      symbol = sym;
      canon = AfbCanon(sym);
      display = AfbDisplay(canon);
      tf = period;
      tfName = AfbTfName(period);
      step = (long)PeriodSeconds(period) * 1000;
      key = "mt5:" + sym + ":" + tfName;
      name = display + " " + tfName;
     }

   // The next model at once after a close (InpNextAfterClose): a trade the
   // bot placed whose position is gone (its trailing stop, closed by hand)
   // no longer holds its structure, from the candle closing now
   // (CSbtEngine::Release; the website's bot does the same).
   void              ReleaseClosed(const long time)
     {
      if(!InpNextAfterClose)
         return;
      bool isLong = false;
      bool open = AfbPositionOn(symbol, tf, isLong) != 0;
      for(int i = 0; i < ArraySize(engine.setups); i++)
        {
         if(engine.setups[i].status != SBT_ENTERED || Outcome(engine.setups[i].id) != "Placed on MT5.")
            continue;
         if(open && isLong == (engine.setups[i].direction == SBT_BULLISH))
            continue; // still open
         // At its stop, trailing stop or break-even stop: a stop ends the structure (InpStopEndsStructure).
         engine.Release(engine.setups[i].id, time, AfbClosedAtStop(symbol, AfbMagicFor(tf)));
        }
      AfbNoteClose(symbol, AfbMagicFor(tf), false);
     }

   string            Outcome(const string id)
     {
      for(int i = ArraySize(outcomeIds) - 1; i >= 0; i--)
         if(outcomeIds[i] == id)
            return outcomeTexts[i];
      return "";
     }

   void              SetOutcome(const string id, const string text)
     {
      for(int i = ArraySize(outcomeIds) - 1; i >= 0; i--)
         if(outcomeIds[i] == id)
           {
            outcomeTexts[i] = text;
            return;
           }
      int n = ArraySize(outcomeIds);
      if(n >= AFB_KEEP_IDS)
        {
         for(int i = 1; i < n; i++)
           {
            outcomeIds[i - 1] = outcomeIds[i];
            outcomeTexts[i - 1] = outcomeTexts[i];
           }
         outcomeIds[n - 1] = id;
         outcomeTexts[n - 1] = text;
         return;
        }
      ArrayResize(outcomeIds, n + 1, 64);
      ArrayResize(outcomeTexts, n + 1, 64);
      outcomeIds[n] = id;
      outcomeTexts[n] = text;
     }

   // Handled once, also across restarts of the bot.
   bool              WasTraded(const string id)
     {
      if(AfbHas(traded, id))
         return true;
      return GlobalVariableCheck(g_gv + "x" + IntegerToString((long)AfbHash(id)));
     }

   void              MarkTraded(const string id)
     {
      AfbPush(traded, id, AFB_KEEP_IDS);
      GlobalVariableSet(g_gv + "x" + IntegerToString((long)AfbHash(id)), (double)TimeCurrent());
     }

   void              Unmark(const string id)
     {
      AfbRemove(traded, id);
      GlobalVariableDel(g_gv + "x" + IntegerToString((long)AfbHash(id)));
     }

   void              Once(const string eventKey, const string kind, const string text)
     {
      if(AfbHas(logged, eventKey))
         return;
      AfbPush(logged, eventKey, AFB_KEEP_LOGGED);
      AfbLog(kind, text);
     }

   // ---- reading the candles -------------------------------------------------------

   // The history from the start kept for this market (the website's
   // history()): kept while its candle is still there and at most 7,000
   // candles follow it; else 5,000 candles back (or all there is).
   bool              Load(const long now)
     {
      SymbolSelect(symbol, true);
      int total = Bars(symbol, tf);
      if(total <= 0 || !SeriesInfoInteger(symbol, tf, SERIES_SYNCHRONIZED))
        {
         status = "Reading the price history of " + name + "...";
         return false;
        }
      string sk = "s|" + symbol + "|" + tfName;
      long startTime = (long)AfbGv(sk + "|time", 0);
      double startOpen = AfbGv(sk + "|open", 0);
      int count = 0;
      MqlRates rates[];
      if(startTime > 0)
        {
         int shift = iBarShift(symbol, tf, (datetime)startTime, true);
         if(shift >= 0 && shift + 1 <= AFB_HISTORY_MAX)
            count = shift + 1;
        }
      if(count > 0)
        {
         int got = CopyRates(symbol, tf, 0, count, rates);
         if(got != count || rates[0].time != (datetime)startTime || rates[0].open != startOpen)
            count = 0;
        }
      if(count == 0)
        {
         int want = total < AFB_HISTORY_MIN ? total : AFB_HISTORY_MIN;
         int got = CopyRates(symbol, tf, 0, want, rates);
         if(got <= 0)
           {
            status = "Reading the price history of " + name + "... (error " + IntegerToString(GetLastError()) + ")";
            return false;
           }
         count = got;
         AfbGvSet(sk + "|time", (double)rates[0].time);
         AfbGvSet(sk + "|open", rates[0].open);
        }
      // Every candle but a forming last one is closed.
      ArrayResize(candles, 0);
      int n = ArraySize(rates);
      long nowSec = now / 1000;
      ArrayResize(candles, n, 1024);
      int closed = 0;
      hasForming = false;
      for(int i = 0; i < n; i++)
        {
         bool isClosed = i < n - 1 || (long)rates[i].time + PeriodSeconds(tf) <= nowSec;
         if(isClosed)
           {
            AfbCandleOf(rates[i], true, candles[closed]);
            closed++;
           }
         else
           {
            AfbCandleOf(rates[i], false, forming);
            hasForming = true;
           }
        }
      ArrayResize(candles, closed);
      if(liveSince == 0)
         liveSince = now;
      Replay();
      ready = true;
      return true;
     }

   // The engine from the first candle read, with the time the bot went live.
   void              Replay()
     {
      SbtSettings rules;
      AfbRules(canon, rules);
      engine.Init(rules);
      engine.SetIdPrefix(key + ":");
      SbtEvent events[];
      for(int i = 0; i < ArraySize(candles); i++)
        {
         engine.SetLive(candles[i].openTime + step > liveSince); // closed after the bot went live
         engine.Close(candles[i], events);
        }
     }

   // The candles that came since the last look; false when they do not
   // continue what was read (the history is read again).
   bool              ReadNew(const long now, SbtEvent &events[], bool &newClosed)
     {
      newClosed = false;
      ArrayResize(events, 0);
      int n = ArraySize(candles);
      if(n == 0)
         return false;
      datetime lastTime = (datetime)(candles[n - 1].openTime / 1000);
      int shift = iBarShift(symbol, tf, lastTime, true);
      if(shift < 0)
         return false;
      MqlRates rates[];
      int got = CopyRates(symbol, tf, 0, shift + 1, rates);
      if(got != shift + 1)
         return false;
      SbtCandle first;
      AfbCandleOf(rates[0], true, first);
      if(!AfbSameCandle(first, candles[n - 1]))
         return false; // the closed candle is not as it was
      long nowSec = now / 1000;
      hasForming = false;
      for(int i = 1; i < got; i++)
        {
         bool isClosed = i < got - 1 || (long)rates[i].time + PeriodSeconds(tf) <= nowSec;
         if(!isClosed)
           {
            AfbCandleOf(rates[i], false, forming);
            hasForming = true;
            continue;
           }
         int m = ArraySize(candles);
         ArrayResize(candles, m + 1, 1024);
         AfbCandleOf(rates[i], true, candles[m]);
         ReleaseClosed(candles[m].openTime);
         engine.SetLive(candles[m].openTime + step > liveSince);
         SbtEvent got_[];
         engine.Close(candles[m], got_);
         for(int e = 0; e < ArraySize(got_); e++)
           {
            int k = ArraySize(events);
            ArrayResize(events, k + 1, 16);
            events[k] = got_[e];
           }
         newClosed = true;
        }
      // The start moves forward past 7,000 candles: read again.
      if(ArraySize(candles) + (hasForming ? 1 : 0) > AFB_HISTORY_MAX)
         return false;
      return true;
     }

   // ---- one look (the website's runTick() for one market) ------------------------

   void              Look(const long now)
     {
      if(!ready)
        {
         if(!Load(now))
            return;
         AfbLog("info", "SBT read the price history of " + name + " (" + IntegerToString(ArraySize(candles)) + " candles from "
                + AfbClock(candles[0].openTime) + ") to find the present structure. Nothing in the history is traded: only setups made on live prices are.");
        }
      // The gap rule: candles missed while the bot did not look are history.
      if(lastTick > 0 && now - lastTick > (long)MathMax(1.5 * (double)step, 90000.0))
        {
         int minutes = (int)MathRound((double)(now - lastTick) / 60000.0);
         liveSince = now;
         AfbLog("info", "SBT: candles were missed on " + name + " (the bot did not look for " + IntegerToString(minutes)
                + " min); what happened meanwhile is read as history and not traded.");
         ready = false;
         if(!Load(now))
            return;
        }
      SbtEvent events[];
      bool newClosed = false;
      if(!ReadNew(now, events, newClosed))
        {
         ready = false;
         if(!Load(now))
            return;
         ArrayResize(events, 0);
        }
      double bid = SymbolInfoDouble(symbol, SYMBOL_BID);
      double price = hasForming ? forming.close : (ArraySize(candles) > 0 ? candles[ArraySize(candles) - 1].close : bid);
      // The candle forming now (when the newest one has closed, the next one).
      long formingTime = hasForming ? forming.openTime : candles[ArraySize(candles) - 1].openTime + step;
      // The engine with the forming candle: a copy, as the website's.
      bool changed = newClosed || !hasForming || forming.openTime != shownFormingTime || forming.close != shownFormingClose
                     || ArraySize(events) > 0;
      if(changed)
        {
         scratch.CopyFrom(engine);
         scratch.SetLive(true);
         if(hasForming)
           {
            SbtEvent more[];
            scratch.Forming(forming, more);
            for(int e = 0; e < ArraySize(more); e++)
              {
               int k = ArraySize(events);
               ArrayResize(events, k + 1, 16);
               events[k] = more[e];
              }
            shownFormingTime = forming.openTime;
            shownFormingClose = forming.close;
           }
        }
      if(InpStrategy == AFB_STRATEGY_QML)
        {
         if(changed)
            HandleQml(now, formingTime, price);
        }
      else
        {
         HandleEvents(events, now, formingTime);
         Describe(price);
        }
      lastTick = now;
     }

   // ---- the SBT models' events (the website's handleEvents()) ------------------------

   string            EventKey(const SbtEvent &e)
     {
      if(e.kind == "wait")
         return "wait|" + SbtDirectionName(e.setup.direction) + "|" + IntegerToString(e.setup.bos.time);
      return e.setup.id + "|" + e.kind + (e.setup.shiftedFrom > 0 ? "|" + IntegerToString(e.setup.shiftedFrom) : "");
     }

   void              HandleEvents(const SbtEvent &events[], const long now, const long formingTime)
     {
      int digits = (int)SymbolInfoInteger(symbol, SYMBOL_DIGITS);
      for(int i = 0; i < ArraySize(events); i++)
        {
         if(!events[i].live)
            continue; // history: never acted on
         string dir = SbtDirectionName(events[i].setup.direction);
         string model = AfbModelName(events[i].setup.model);
         string k = EventKey(events[i]);
         string kind = events[i].kind;
         if(kind == "armed" && events[i].setup.shiftedFrom > 0)
            Once(k, "signal", model + ", " + name + " " + dir + ": " + AfbModelName(events[i].setup.shiftedFrom)
                 + (events[i].setup.shiftedOnStop ? " was stopped out" : " was invalidated") + ", so the structure carries on as " + model
                 + (events[i].setup.shiftedOnStop ? " at once" : "") + ". Waiting for the retest of the " + SbtZoneName(events[i].setup) + " "
                 + DoubleToString(events[i].setup.zoneBottom, digits) + " - " + DoubleToString(events[i].setup.zoneTop, digits) + "; target "
                 + DoubleToString(SbtLevel3Target(events[i].setup), digits) + " (Level 3's body).");
         else if(kind == "armed")
            Once(k, "signal", model + ", " + name + " " + dir + ": Level 1 " + DoubleToString(events[i].setup.level1.price, digits) + ", Level 2 "
                 + DoubleToString(events[i].setup.level2.price, digits) + ", BOS at " + DoubleToString(events[i].setup.bos.price, digits)
                 + ". Waiting for the retest of the " + SbtZoneName(events[i].setup) + " " + DoubleToString(events[i].setup.zoneBottom, digits) + " - "
                 + DoubleToString(events[i].setup.zoneTop, digits) + ".");
         else if(kind == "wait")
           {
            string why = events[i].setup.note;
            if(StringFind(why, "WAIT: ") == 0)
               why = StringSubstr(why, 6);
            Once(k, "info", name + " " + dir + ": break of structure at " + DoubleToString(events[i].setup.bos.price, digits) + " (Level 1 "
                 + DoubleToString(events[i].setup.level1.price, digits) + ", Level 2 " + DoubleToString(events[i].setup.level2.price, digits)
                 + "), WAIT for every SBT model: " + why + ".");
           }
         else if(kind == "triggered")
            Once(k, "signal", model + ", " + name + " " + dir + ": the " + SbtZoneName(events[i].setup) + " was retested and the candle closed "
                 + (events[i].setup.direction == SBT_BULLISH ? "above" : "below") + " it. Entry at the next candle's open; target "
                 + DoubleToString(events[i].setup.target, digits) + (events[i].setup.target == SbtLevel3Target(events[i].setup) ? " (Level 3's body)" : "") + ".");
         else if(kind == "entered")
           {
            string id = events[i].setup.id;
            if(WasTraded(id) || events[i].setup.historical)
               continue;
            if(Outcome(id) != "")
               continue; // weighed already
            // Only the strategy's own entry is a trade: in its candle, or just
            // after it (the bot's previous look was in that candle, a moment ago).
            long entryTime = events[i].setup.entryTime;
            bool inTime = entryTime >= formingTime
                          || (lastTick >= entryTime && lastTick < entryTime + step && now - lastTick <= AFB_LATE_ENTRY_MS);
            int release = inTime ? AfbNewsNear(g_news, canon, g_newsRules, AfbUtcMs()) : -1;
            // Outside the trading hours (Pakistan time): recorded, not traded.
            string closed = (inTime && release < 0) ? AfbHoursHold(canon) : "";
            string qml = (inTime && release < 0 && closed == "") ? QmlAgainst(events[i].setup) : "";
            if(release >= 0)
               HeldByNews(events[i].setup, release);
            else if(closed != "")
               HeldByHours(events[i].setup, closed);
            else if(qml != "")
               HeldByQml(events[i].setup, qml);
            else if(inTime)
               ExecuteSbt(events[i].setup);
            else
               Missed(events[i].setup);
           }
         else if(kind == "invalidated")
           {
            string after = SbtAfterInvalidation(events[i].setup);
            Once(k, "info", model + ", " + name + " " + dir + " setup invalidated: " + events[i].setup.note + "." + (after != "" ? " " + after : ""));
           }
         else if(kind == "skipped" || kind == "expired")
            Once(k, "info", model + ", " + name + " " + dir + " setup " + (kind == "skipped" ? "not taken" : "expired") + ": " + events[i].setup.note + ".");
         else if((kind == "target" || kind == "stopped") && !events[i].setup.historical)
           {
            string what = kind == "target" ? "the target was reached"
                          : (events[i].setup.handedTo > 0 ? "the stop was reached; the structure carries on as " + AfbModelName(events[i].setup.handedTo)
                             : "the stop was reached");
            Once(k, "info", model + ", " + name + " " + dir + " setup: " + what + ".");
           }
        }
     }

   // Why a setup is not traded for a QML: an opposite QML inside its zone, on
   // the strategy's own candles before its entry. "" when none, or the rule is off.
   string            QmlAgainst(const SbtSetup &s)
     {
      if(!InpQmlFilter || ArraySize(candles) == 0)
         return "";
      int k = InpSwingStrength < 1 ? 1 : (InpSwingStrength > 10 ? 10 : InpSwingStrength);
      SbtCandle all[];
      AllCandles(all);
      AfbQml q;
      if(!AfbBlockingQml(all, k, s.direction == SBT_BULLISH, s.zoneTop, s.zoneBottom, s.entryTime, q))
         return "";
      int digits = (int)SymbolInfoInteger(symbol, SYMBOL_DIGITS);
      string kind = q.bullish ? "bullish QML (a buy level)" : "bearish QML (a sell level)";
      return "a " + kind + " at " + DoubleToString(q.level, digits)
             + " (left shoulder " + AfbClock(q.time) + ", head " + DoubleToString(q.head, digits) + ") lies inside the zone, against this "
             + (s.direction == SBT_BULLISH ? "buy" : "sell");
     }

   void              AllCandles(SbtCandle &all[])
     {
      int n = ArraySize(candles);
      ArrayResize(all, n + (hasForming ? 1 : 0));
      for(int i = 0; i < n; i++)
         all[i] = candles[i];
      if(hasForming)
         all[n] = forming;
     }

   void              HeldByQml(const SbtSetup &s, const string why)
     {
      MarkTraded(s.id);
      string outcome = "Not traded: " + why + ".";
      AfbLog("risk", AfbModelName(s.model) + " " + (s.direction == SBT_BULLISH ? "BUY" : "SELL") + " on " + name + ": " + outcome);
      SetOutcome(s.id, outcome);
     }

   void              Missed(const SbtSetup &s)
     {
      MarkTraded(s.id);
      string outcome = "Missed: its candle closed before the bot looked again, so it was not traded late.";
      SetOutcome(s.id, outcome);
      AfbLog("risk", AfbModelName(s.model) + " " + (s.direction == SBT_BULLISH ? "BUY" : "SELL") + " on " + name + ": missed. The entry ("
             + AfbP8(s.entry) + ") came in a candle that closed before the bot looked again. It is not traded late: that would be another trade at another price.");
     }

   // An entry outside the trading hours (Pakistan time): recorded, not traded, never bought later.
   void              HeldByHours(const SbtSetup &s, const string outcome)
     {
      MarkTraded(s.id);
      SetOutcome(s.id, outcome);
      AfbLog("risk", AfbModelName(s.model) + " " + (s.direction == SBT_BULLISH ? "BUY" : "SELL") + " on " + name
             + (s.entry > 0 ? ": entry " + AfbP8(s.entry) : "") + ". " + outcome);
     }

   void              HeldByNews(const SbtSetup &s, const int release)
     {
      MarkTraded(s.id);
      string outcome = AfbHeldText(g_news[release], display, g_newsRules);
      SetOutcome(s.id, outcome);
      AfbLog("risk", AfbModelName(s.model) + " " + (s.direction == SBT_BULLISH ? "BUY" : "SELL") + " on " + name
             + (s.entry > 0 ? ": entry " + AfbP8(s.entry) : "") + ". " + outcome);
     }

   // The setup the rules made is traded at once: no AI confirmation, no
   // confidence or reward/risk minimum (the website's executeSbt()).
   void              ExecuteSbt(const SbtSetup &s)
     {
      MarkTraded(s.id);
      AfbSignal sig;
      AfbSignalFor(scratch, s, sig);
      bool buy = s.direction == SBT_BULLISH;
      // The order is filled at the price now.
      sig.entry = buy ? SymbolInfoDouble(symbol, SYMBOL_ASK) : SymbolInfoDouble(symbol, SYMBOL_BID);
      sig.rewardRisk = AfbRewardRisk(buy, sig.entry, sig.stop, sig.takeProfit);
      TradeIt(s.id, buy, sig, AfbModelName(s.model), SbtModelLabel(s.model), true);
     }

   // Weigh the trade by the risk rules and place it (the website's
   // executeSbt() and placeOrder(); for the QML model executeQml()).
   void              TradeIt(const string id, const bool buy, AfbSignal &sig, const string modelName, const string shortName, const bool flip)
     {
      int digits = (int)SymbolInfoInteger(symbol, SYMBOL_DIGITS);
      bool oppositeLong = false;
      ulong opposite = AfbPositionOn(symbol, tf, oppositeLong);
      if(opposite != 0 && oppositeLong == buy)
         opposite = 0;
      AfbAccountView view;
      AfbView(symbol, tf, view, flip && opposite != 0);
      AfbLotInfo info;
      AfbLots(symbol, buy, sig.entry, sig.stop, info);
      AfbRiskDecision decision;
      AfbEvaluate(true, buy, "", sig.entry, sig.stop, sig.takeProfit, view, g_risk, info, decision);
      if(flip && decision.allowed && opposite != 0 && g_autoTrade)
        {
         if(g_trade.PositionClose(opposite))
            AfbLog("trade", (oppositeLong ? "Closed long " : "Closed short ") + display + " (signal reversed).");
         AfbView(symbol, tf, view, false);
         AfbEvaluate(true, buy, "", sig.entry, sig.stop, sig.takeProfit, view, g_risk, info, decision);
        }
      AfbLog("signal", modelName + " " + (buy ? "BUY" : "SELL") + " on " + name + ": entry " + DoubleToString(sig.entry, digits) + ", stop "
             + DoubleToString(sig.stop, digits) + ", target " + DoubleToString(sig.takeProfit, digits) + ", reward/risk " + DoubleToString(sig.rewardRisk, 2) + ".");
      string outcome;
      if(!decision.allowed)
        {
         outcome = "Not traded. " + decision.reason;
         AfbLog("risk", modelName + " on " + name + ": " + outcome);
        }
      else if(g_autoTrade)
        {
         string error = Place(buy, decision, sig, modelName, shortName);
         outcome = error != "" ? "Not placed: " + error : "Placed on MT5.";
        }
      else
        {
         outcome = "Passes the risk rules. Auto trade is off, so nothing was placed.";
         AfbLog("risk", modelName + " on " + name + ": " + outcome);
        }
      SetOutcome(id, outcome);
     }

   string            Place(const bool buy, const AfbRiskDecision &decision, const AfbSignal &sig, const string modelName, const string shortName)
     {
      int digits = (int)SymbolInfoInteger(symbol, SYMBOL_DIGITS);
      double sl = AfbToTick(symbol, sig.stop);
      double tp = AfbToTick(symbol, sig.takeProfit);
      g_trade.SetTypeFillingBySymbol(symbol);
      g_trade.SetExpertMagicNumber((ulong)AfbMagicFor(tf)); // the timeframe's (one position per market and timeframe)
      string comment = "AFB " + shortName + " " + tfName;
      bool ok = buy ? g_trade.Buy(decision.lots, symbol, 0.0, sl, tp, comment) : g_trade.Sell(decision.lots, symbol, 0.0, sl, tp, comment);
      uint code = g_trade.ResultRetcode();
      if(!ok || (code != TRADE_RETCODE_DONE && code != TRADE_RETCODE_PLACED && code != TRADE_RETCODE_DONE_PARTIAL))
        {
         string why = g_trade.ResultRetcodeDescription() + " (" + IntegerToString(code) + ")";
         AfbLog("error", "Order refused on " + name + ": " + why);
         return why;
        }
      // The trailing stop starts from the position's fill and its stop.
      bool isLong = false;
      ulong ticket = AfbPositionOn(symbol, tf, isLong);
      if(ticket != 0 && PositionSelectByTicket(ticket))
        {
         AfbTrail t;
         if(AfbStartTrail(PositionGetDouble(POSITION_PRICE_OPEN), PositionGetDouble(POSITION_SL), t))
            AfbSaveTrail(ticket, t);
        }
      AfbLog("trade", (buy ? "Opened long " : "Opened short ") + display + " (" + modelName + ", " + tfName + "): " + DoubleToString(decision.lots, 2) + " lots, "
             + DoubleToString(decision.riskAmount, 2) + " " + AccountInfoString(ACCOUNT_CURRENCY) + " at risk at the stop (" + DoubleToString(g_risk.riskPerTradePct, 2)
             + " % of the account" + (decision.reducedByMargin ? ", the size limited by the account's free margin" : "") + "), at "
             + DoubleToString(g_trade.ResultPrice() > 0 ? g_trade.ResultPrice() : sig.entry, digits) + ", stop " + DoubleToString(sl, digits) + ", target " + DoubleToString(tp, digits) + ".");
      AfbMark();
      return "";
     }

   // The panel's line for an SBT market (the website's buildView()).
   void              Describe(const double price)
     {
      int at = AfbCurrentSetup(scratch, price);
      if(at < 0)
        {
         // The shared validation of the newest break (the website's validation view).
         SbtValidation check;
         scratch.GetValidation(check);
         string dir = SbtDirectionName(check.direction);
         if(check.time > 0 && check.momentumShift)
            status = "Momentum shift " + dir + " (the first break against the old trend; not traded): watching for the break of structure.";
         else if(check.time > 0 && !check.passed && check.reason != "")
            status = "WAIT for every SBT model (" + dir + " break of structure): " + (StringFind(check.reason, "WAIT: ") == 0 ? StringSubstr(check.reason, 6) : check.reason);
         else if(check.time > 0 && check.passed)
            status = "Structure validated (" + dir + ", impulse-correction pattern " + IntegerToString(check.pattern) + "): watching for the models' setups.";
         else
            status = "No SBT setup in play: watching for a new 1-2-3 with a break of structure.";
         return;
        }
      AfbSignal sig;
      AfbSignalFor(scratch, scratch.setups[at], sig);
      int digits = (int)SymbolInfoInteger(symbol, SYMBOL_DIGITS);
      string head = AfbModelName(scratch.setups[at].model) + " " + SbtDirectionName(scratch.setups[at].direction) + ", " + SbtStatusName(scratch.setups[at].status);
      string levels = " (entry " + DoubleToString(sig.entry, digits) + ", stop " + DoubleToString(sig.stop, digits) + ", target "
                      + DoubleToString(sig.takeProfit, digits) + ")";
      string outcome = Outcome(scratch.setups[at].id);
      status = head + levels + ": " + (outcome != "" ? outcome : (sig.note != "" ? sig.note : sig.reasoning));
     }

   // ---- the QML model (the website's handleQml() and executeQml()) -------------------

   void              HandleQml(const long now, const long formingTime, const double price)
     {
      SbtCandle all[];
      AllCandles(all);
      AfbQmlOptions o;
      o.k = InpSwingStrength < 1 ? 1 : (InpSwingStrength > 10 ? 10 : InpSwingStrength);
      o.depthAtr = InpMinCorrectionAtr;
      o.bufferAtr = InpStopBufferAtr;
      o.maxWait = InpMaxWaitCandles;
      o.step = step;
      AfbQmlSetup setups[];
      AfbFindQmlSetups(all, o, setups);
      int digits = (int)SymbolInfoInteger(symbol, SYMBOL_DIGITS);
      string note = "QML model: no momentum structure shift in play; waiting for one.";
      hasQmlDraw = false;
      for(int i = 0; i < ArraySize(setups); i++)
        {
         if(setups[i].shiftTime + step <= liveSince)
            continue; // history: never acted on or listed
         bool bull = setups[i].bullish;
         if(setups[i].status == AFB_QML_WAITING || setups[i].status == AFB_QML_ENTERED)
           {
            qmlDraw = setups[i];
            hasQmlDraw = true;
           }
         string dir = bull ? "bullish" : "bearish";
         Once(setups[i].id + "|shift", "signal", "QML model, " + name + " " + dir + ": " + (bull ? "a down-trend" : "an up-trend")
              + " confirmed by a break of structure, then the MSS: a close " + (bull ? "above the last lower high " : "below the last higher low ")
              + DoubleToString(setups[i].shiftLevel, digits) + " after the " + (bull ? "lowest low " : "highest high ") + DoubleToString(setups[i].head, digits)
              + " (QML " + DoubleToString(setups[i].qml, digits) + "). Breaker block " + DoubleToString(setups[i].breakerBottom, digits) + " - "
              + DoubleToString(setups[i].breakerTop, digits) + ". Waiting for the pullback into the breaker inside the 50 - 61.8 % retracement, then a "
              + (bull ? "bullish close above" : "bearish close below") + " it.");
         if(setups[i].status == AFB_QML_WAITING)
           {
            string where;
            if(setups[i].touched && setups[i].hasAligned)
               where = "the pullback reached the breaker / Fib zone " + DoubleToString(setups[i].alignedBottom, digits) + " - " + DoubleToString(setups[i].alignedTop, digits)
                       + ": waiting for a " + (bull ? "bullish close above" : "bearish close below") + " it.";
            else if(setups[i].hasAligned)
               where = "the breaker is inside the Fib zone at " + DoubleToString(setups[i].alignedBottom, digits) + " - " + DoubleToString(setups[i].alignedTop, digits)
                       + ": waiting for the pullback to reach it.";
            else if(setups[i].hasGolden)
               where = "the breaker is not inside the 50 - 61.8 % retracement (" + DoubleToString(setups[i].goldenBottom, digits) + " - "
                       + DoubleToString(setups[i].goldenTop, digits) + ") yet.";
            else
               where = "waiting for the pullback.";
            note = "QML model " + dir + ": MSS at " + DoubleToString(setups[i].shiftLevel, digits) + " after the " + (bull ? "lowest low " : "highest high ")
                   + DoubleToString(setups[i].head, digits) + "; " + where;
           }
         else if(setups[i].status == AFB_QML_INVALIDATED || setups[i].status == AFB_QML_EXPIRED)
            Once(setups[i].id + "|end", "info", "QML model, " + name + " " + dir + ": ended, " + setups[i].note + ".");
         else if(setups[i].status == AFB_QML_ENTERED)
           {
            string id = setups[i].id;
            if(WasTraded(id) || Outcome(id) != "")
              {
               string done = Outcome(id);
               note = "QML model " + dir + ": " + (done != "" ? done : "handled");
               continue;
              }
            Once(id + "|trigger", "signal", "QML model, " + name + " " + dir + ": the pullback reached the breaker inside the Fib zone "
                 + DoubleToString(setups[i].alignedBottom, digits) + " - " + DoubleToString(setups[i].alignedTop, digits) + " and a "
                 + (bull ? "bullish candle closed above" : "bearish candle closed below") + " it. Entry at the next candle's open; stop "
                 + DoubleToString(setups[i].stop, digits) + " (" + (bull ? "below the lowest low " : "above the highest high ") + DoubleToString(setups[i].head, digits)
                 + "), target " + DoubleToString(setups[i].target, digits) + " (the impulse " + (bull ? "high" : "low") + ").");
            bool inTime = setups[i].entryTime >= formingTime
                          || (lastTick >= setups[i].entryTime && lastTick < setups[i].entryTime + step && now - lastTick <= AFB_LATE_ENTRY_MS);
            int release = inTime ? AfbNewsNear(g_news, canon, g_newsRules, AfbUtcMs()) : -1;
            string closed = (inTime && release < 0) ? AfbHoursHold(canon) : "";
            string qmlName = bull ? "QML model BUY" : "QML model SELL";
            if(release >= 0 || closed != "")
              {
               MarkTraded(id);
               SetOutcome(id, release >= 0 ? AfbHeldText(g_news[release], display, g_newsRules) : closed);
               AfbLog("risk", qmlName + " on " + name + ": " + Outcome(id));
              }
            else if(inTime)
               ExecuteQml(setups[i]);
            else
              {
               MarkTraded(id);
               SetOutcome(id, "Missed: the entry came in a candle that closed before the bot looked again; not traded late.");
               AfbLog("risk", qmlName + " on " + name + ": " + Outcome(id));
              }
            note = "QML model " + dir + ": " + Outcome(id);
           }
        }
      status = note;
     }

   void              ExecuteQml(const AfbQmlSetup &q)
     {
      MarkTraded(q.id);
      AfbSignal sig;
      sig.directional = true;
      sig.buy = q.bullish;
      double price = q.bullish ? SymbolInfoDouble(symbol, SYMBOL_ASK) : SymbolInfoDouble(symbol, SYMBOL_BID); // the next candle's open: the price now
      sig.entry = price;
      sig.stop = q.stop;
      sig.takeProfit = q.target;
      sig.rewardRisk = AfbRewardRisk(q.bullish, price, q.stop, q.target);
      if(q.bullish ? !(q.stop < price && q.target > price) : !(q.stop > price && q.target < price))
        {
         string outcome = "Not traded: the price is already beyond the stop or the target.";
         SetOutcome(q.id, outcome);
         string who = q.bullish ? "QML model BUY" : "QML model SELL";
         AfbLog("risk", who + " on " + name + ": " + outcome);
         return;
        }
      TradeIt(q.id, q.bullish, sig, "QML model", "QML", false);
     }
  };

CAfbMarket *g_markets[];

//+------------------------------------------------------------------+
//| The panel and the drawings                                        |
//+------------------------------------------------------------------+
void AfbLabel(const string name, const int x, const int y, const string text, const color clr, const int size, const string font)
  {
   if(ObjectFind(0, name) < 0)
     {
      ObjectCreate(0, name, OBJ_LABEL, 0, 0, 0);
      ObjectSetInteger(0, name, OBJPROP_CORNER, CORNER_LEFT_UPPER);
      ObjectSetInteger(0, name, OBJPROP_SELECTABLE, false);
      ObjectSetInteger(0, name, OBJPROP_HIDDEN, true);
      ObjectSetInteger(0, name, OBJPROP_BACK, false);
     }
   ObjectSetInteger(0, name, OBJPROP_XDISTANCE, x);
   ObjectSetInteger(0, name, OBJPROP_YDISTANCE, y);
   ObjectSetString(0, name, OBJPROP_TEXT, text);
   ObjectSetString(0, name, OBJPROP_FONT, font);
   ObjectSetInteger(0, name, OBJPROP_FONTSIZE, size);
   ObjectSetInteger(0, name, OBJPROP_COLOR, clr);
  }

void AfbButton(const string name, const int x, const int y, const int w, const string text, const color bg, const color fg)
  {
   if(ObjectFind(0, name) < 0)
     {
      ObjectCreate(0, name, OBJ_BUTTON, 0, 0, 0);
      ObjectSetInteger(0, name, OBJPROP_CORNER, CORNER_LEFT_UPPER);
      ObjectSetInteger(0, name, OBJPROP_SELECTABLE, false);
      ObjectSetInteger(0, name, OBJPROP_HIDDEN, true);
      ObjectSetInteger(0, name, OBJPROP_YSIZE, 20);
      ObjectSetString(0, name, OBJPROP_FONT, "Segoe UI Semibold");
      ObjectSetInteger(0, name, OBJPROP_FONTSIZE, 8);
     }
   ObjectSetInteger(0, name, OBJPROP_XDISTANCE, x);
   ObjectSetInteger(0, name, OBJPROP_YDISTANCE, y);
   ObjectSetInteger(0, name, OBJPROP_XSIZE, w);
   ObjectSetString(0, name, OBJPROP_TEXT, text);
   ObjectSetInteger(0, name, OBJPROP_BGCOLOR, bg);
   ObjectSetInteger(0, name, OBJPROP_COLOR, fg);
   ObjectSetInteger(0, name, OBJPROP_BORDER_COLOR, AFB_GOLD);
  }

string AfbFit(const string text, const int limit)
  {
   return StringLen(text) > limit ? StringSubstr(text, 0, limit - 3) + "..." : text;
  }

void AfbPanel()
  {
   if(!InpPanel)
      return;
   int x = 12, y = 24, w = 640, line = 17;
   string lines[];
   color colors[];
   double equity = AccountInfoDouble(ACCOUNT_EQUITY);
   string cur = AccountInfoString(ACCOUNT_CURRENCY);
   double dayLoss = g_dayStart > 0 ? (g_dayStart - equity) / g_dayStart * 100.0 : 0;
   int n = 0;
   ArrayResize(lines, 64);
   ArrayResize(colors, 64);
   lines[n] = "Equity " + DoubleToString(equity, 2) + " " + cur + "   today " + DoubleToString(-dayLoss, 2) + " % (limit -" + DoubleToString(g_risk.maxDailyLossPct, 1)
              + " %)   drawdown " + DoubleToString(AfbDrawdownPct(equity, g_peak), 2) + " % (limit " + DoubleToString(g_risk.maxDrawdownPct, 1) + " %)";
   colors[n++] = AFB_TEXT;
   lines[n] = "Open trades " + IntegerToString(AfbBotPositions()) + " of " + IntegerToString(g_risk.maxOpenPositions) + "   risk "
              + DoubleToString(g_risk.riskPerTradePct, 2) + " % per trade   " + (InpTrailR > 0 ? "1:1 lock and trailing stop at " + DoubleToString(InpTrailR, 2) + "R" : "no trailing stop")
              + "   " + (InpStrategy == AFB_STRATEGY_QML ? "QML model" : "SBT models");
   colors[n++] = AFB_MUTED;
   if(g_halted)
     {
      lines[n] = "TRADING HALTED: the account reached the drawdown limit. Press Resume to trade again.";
      colors[n++] = AFB_DOWN;
     }
   string newsLine;
   if(!InpNews)
      newsLine = "News filter off.";
   else if(AfbTester())
      newsLine = "News filter: not available in the Strategy Tester.";
   else if(g_newsError != "" && g_newsRead == 0)
      newsLine = "News calendar not read: " + g_newsError + ".";
   else
     {
      long now = AfbUtcMs();
      newsLine = "News: ";
      string held = "";
      for(int i = 0; i < ArraySize(g_markets); i++)
        {
         long until = AfbHeldUntil(g_news, g_markets[i].canon, g_newsRules, now);
         if(until > 0 && StringFind(held, g_markets[i].display) < 0)
            held += (held != "" ? ", " : "") + g_markets[i].display + " until " + AfbHhmm(until) + " UTC";
        }
      if(held != "")
         newsLine += "no new trades on " + held + ".";
      else
        {
         int next = -1;
         for(int i = 0; i < ArraySize(g_news) && next < 0; i++)
           {
            if(g_news[i].time + (long)g_newsRules.afterMinutes * 60000 < now)
               continue;
            for(int m = 0; m < ArraySize(g_markets); m++)
               if(AfbConcerns(g_news[i], g_markets[m].canon, g_newsRules))
                 {
                  next = i;
                  break;
                 }
           }
         newsLine += next >= 0 ? "next " + AfbNewsText(g_news[next]) + "." : "no release ahead on these markets this week.";
        }
     }
   lines[n] = newsLine;
   colors[n++] = g_newsError != "" ? AFB_WARN : AFB_MUTED;
   lines[n] = "";
   colors[n++] = AFB_MUTED;
   for(int i = 0; i < ArraySize(g_markets) && n < 50; i++)
     {
      lines[n] = g_markets[i].name + "   " + g_markets[i].status;
      colors[n++] = AFB_TEXT;
     }
   if(ArraySize(g_log) > 0)
     {
      lines[n] = "";
      colors[n++] = AFB_MUTED;
      for(int i = 0; i < ArraySize(g_log); i++)
        {
         lines[n] = g_log[i];
         colors[n++] = AFB_MUTED;
        }
     }
   int h = 34 + n * line + 30;
   string bg = "AFB_P_bg";
   if(ObjectFind(0, bg) < 0)
     {
      ObjectCreate(0, bg, OBJ_RECTANGLE_LABEL, 0, 0, 0);
      ObjectSetInteger(0, bg, OBJPROP_CORNER, CORNER_LEFT_UPPER);
      ObjectSetInteger(0, bg, OBJPROP_SELECTABLE, false);
      ObjectSetInteger(0, bg, OBJPROP_HIDDEN, true);
      ObjectSetInteger(0, bg, OBJPROP_BORDER_TYPE, BORDER_FLAT);
     }
   ObjectSetInteger(0, bg, OBJPROP_XDISTANCE, x - 8);
   ObjectSetInteger(0, bg, OBJPROP_YDISTANCE, y - 8);
   ObjectSetInteger(0, bg, OBJPROP_XSIZE, w);
   ObjectSetInteger(0, bg, OBJPROP_YSIZE, h);
   ObjectSetInteger(0, bg, OBJPROP_BGCOLOR, AFB_PANEL);
   ObjectSetInteger(0, bg, OBJPROP_COLOR, AFB_GOLD);
   AfbLabel("AFB_P_title", x, y, "APEX FOREX BOT", AFB_GOLD, 11, "Segoe UI Black");
   AfbButton("AFB_B_auto", x + 170, y - 1, 130, g_autoTrade ? "AUTO TRADE: ON" : "AUTO TRADE: OFF", g_autoTrade ? AFB_GOLD : AFB_NAVY, g_autoTrade ? AFB_NAVY : AFB_GOLD);
   if(g_halted)
      AfbButton("AFB_B_resume", x + 310, y - 1, 120, "RESUME TRADING", AFB_DOWN, AFB_NAVY);
   else
      ObjectDelete(0, "AFB_B_resume");
   for(int i = 0; i < 64; i++)
     {
      string id = "AFB_P_" + IntegerToString(i);
      if(i < n)
         AfbLabel(id, x, y + 30 + i * line, AfbFit(lines[i], 118), colors[i], 8, "Segoe UI");
      else
         ObjectDelete(0, id);
     }
   ChartRedraw(0);
  }

// ---- the chart's setup -----------------------------------------------------------

int g_drawn = 0;

void AfbRect(const long t1, const double p1, const long t2, const double p2, const color clr)
  {
   string name = "AFB_D_" + IntegerToString(g_drawn++);
   ObjectCreate(0, name, OBJ_RECTANGLE, 0, (datetime)(t1 / 1000), p1, (datetime)(t2 / 1000), p2);
   ObjectSetInteger(0, name, OBJPROP_COLOR, clr);
   ObjectSetInteger(0, name, OBJPROP_FILL, true);
   ObjectSetInteger(0, name, OBJPROP_BACK, true);
   ObjectSetInteger(0, name, OBJPROP_SELECTABLE, false);
   ObjectSetInteger(0, name, OBJPROP_HIDDEN, true);
  }

void AfbLine(const long t1, const double p1, const long t2, const double p2, const color clr, const ENUM_LINE_STYLE style, const int width)
  {
   string name = "AFB_D_" + IntegerToString(g_drawn++);
   ObjectCreate(0, name, OBJ_TREND, 0, (datetime)(t1 / 1000), p1, (datetime)(t2 / 1000), p2);
   ObjectSetInteger(0, name, OBJPROP_COLOR, clr);
   ObjectSetInteger(0, name, OBJPROP_STYLE, style);
   ObjectSetInteger(0, name, OBJPROP_WIDTH, width);
   ObjectSetInteger(0, name, OBJPROP_RAY_RIGHT, false);
   ObjectSetInteger(0, name, OBJPROP_RAY_LEFT, false);
   ObjectSetInteger(0, name, OBJPROP_SELECTABLE, false);
   ObjectSetInteger(0, name, OBJPROP_HIDDEN, true);
   ObjectSetInteger(0, name, OBJPROP_BACK, false);
  }

void AfbText(const long t, const double p, const string text, const color clr, const ENUM_ANCHOR_POINT anchor)
  {
   string name = "AFB_D_" + IntegerToString(g_drawn++);
   ObjectCreate(0, name, OBJ_TEXT, 0, (datetime)(t / 1000), p);
   ObjectSetString(0, name, OBJPROP_TEXT, text);
   ObjectSetString(0, name, OBJPROP_FONT, "Segoe UI");
   ObjectSetInteger(0, name, OBJPROP_FONTSIZE, 8);
   ObjectSetInteger(0, name, OBJPROP_COLOR, clr);
   ObjectSetInteger(0, name, OBJPROP_ANCHOR, anchor);
   ObjectSetInteger(0, name, OBJPROP_SELECTABLE, false);
   ObjectSetInteger(0, name, OBJPROP_HIDDEN, true);
  }

// The market drawn: the chart's symbol, on the chart's timeframe when the
// bot trades it there, else the first one it trades.
int AfbChartMarket()
  {
   int first = -1;
   for(int i = 0; i < ArraySize(g_markets); i++)
     {
      if(g_markets[i].symbol != _Symbol)
         continue;
      if(g_markets[i].tf == (ENUM_TIMEFRAMES)_Period)
         return i;
      if(first < 0)
         first = i;
     }
   return first;
  }

void AfbDraw()
  {
   if(!InpDraw)
      return;
   int at = AfbChartMarket();
   if(at < 0 || !g_markets[at].ready)
      return;
   CAfbMarket *m = g_markets[at];
   long now = AfbNowMs();
   long right = now + 8 * m.step;
   int digits = (int)SymbolInfoInteger(m.symbol, SYMBOL_DIGITS);
   // What is drawn now; drawn again only when it changed.
   string sig = "";
   int setupAt = -1;
   if(InpStrategy == AFB_STRATEGY_QML)
      sig = m.hasQmlDraw ? m.qmlDraw.id + "|" + IntegerToString(m.qmlDraw.status) + "|" + DoubleToString(m.qmlDraw.goldenTop, digits) + DoubleToString(m.qmlDraw.goldenBottom, digits) : "none";
   else
     {
      double price = SymbolInfoDouble(m.symbol, SYMBOL_BID);
      setupAt = AfbCurrentSetup(m.scratch, price);
      sig = setupAt >= 0 ? m.scratch.setups[setupAt].id + "|" + SbtStatusName(m.scratch.setups[setupAt].status) + "|"
            + DoubleToString(m.scratch.setups[setupAt].zoneTop, digits) + "|" + DoubleToString(m.scratch.setups[setupAt].zoneBottom, digits) + "|"
            + IntegerToString(m.scratch.setups[setupAt].level3.time) : "none";
      sig += "|" + IntegerToString(ArraySize(m.scratch.arrays));
     }
   // The trailing stop's next move of the chart market's position.
   bool isLong = false;
   ulong ticket = AfbPositionOn(m.symbol, m.tf, isLong);
   AfbTrail trail;
   bool hasTrail = ticket != 0 && AfbLoadTrail(ticket, trail);
   double tAt = 0;
   bool tActive = false, tBeyond = false;
   double tp = 0, entry = 0;
   long openedAt = 0;
   if(hasTrail && PositionSelectByTicket(ticket))
     {
      tp = PositionGetDouble(POSITION_TP);
      entry = PositionGetDouble(POSITION_PRICE_OPEN);
      openedAt = (long)PositionGetInteger(POSITION_TIME) * 1000;
      hasTrail = AfbTrailLine(isLong, entry, tp, trail, InpTrailR, tAt, tActive, tBeyond);
     }
   if(hasTrail)
      sig += "|trail" + DoubleToString(tAt, digits) + (tActive ? "a" : "") + (tBeyond ? "b" : "");
   sig += "|" + IntegerToString(now / m.step);
   if(sig == m.draw)
      return;
   m.draw = sig;
   ObjectsDeleteAll(0, "AFB_D_");
   g_drawn = 0;
   if(InpStrategy == AFB_STRATEGY_QML)
     {
      if(m.hasQmlDraw)
        {
         AfbQmlSetup q;
         q = m.qmlDraw;
         AfbRect(q.breakerTime, q.breakerTop, right, q.breakerBottom, C'60,52,30');
         AfbText(q.breakerTime, q.bullish ? q.breakerBottom : q.breakerTop, "Breaker", AFB_GOLD, q.bullish ? ANCHOR_LEFT_UPPER : ANCHOR_LEFT_LOWER);
         if(q.hasGolden)
           {
            AfbRect(q.shiftTime, q.goldenTop, right, q.goldenBottom, C'20,34,80');
            AfbText(right, q.goldenTop, "Fib 50 - 61.8 %", AFB_ROYAL, ANCHOR_RIGHT_LOWER);
           }
         AfbLine(q.headTime, q.head, right, q.head, AFB_DOWN, STYLE_DOT, 1);
         AfbText(q.headTime, q.head, q.bullish ? "Lowest low" : "Highest high", AFB_DOWN, q.bullish ? ANCHOR_LEFT_UPPER : ANCHOR_LEFT_LOWER);
         AfbLine(q.shiftLevelTime, q.shiftLevel, q.shiftTime, q.shiftLevel, AFB_GOLD2, STYLE_DASH, 1);
         AfbText(q.shiftTime, q.shiftLevel, "MSS", AFB_GOLD2, ANCHOR_LEFT_LOWER);
         AfbLine(q.shoulderTime, q.qml, right, q.qml, C'210,156,255', STYLE_DOT, 1);
         AfbText(q.shoulderTime, q.qml, "QML", C'210,156,255', ANCHOR_LEFT_LOWER);
         if(q.target > 0)
           {
            AfbLine(q.shiftTime, q.target, right, q.target, AFB_UP, STYLE_DASH, 1);
            AfbText(right, q.target, "Target", AFB_UP, ANCHOR_RIGHT_LOWER);
           }
         if(q.stop > 0)
           {
            AfbLine(q.shiftTime, q.stop, right, q.stop, AFB_DOWN, STYLE_DASH, 1);
            AfbText(right, q.stop, "Stop", AFB_DOWN, ANCHOR_RIGHT_LOWER);
           }
        }
     }
   else
     {
      // The PD arrays in play: unbroken, and for a gap not yet filled.
      int shown = 0;
      for(int i = ArraySize(m.scratch.arrays) - 1; i >= 0 && shown < 12; i--)
        {
         if(m.scratch.arrays[i].broken || (m.scratch.arrays[i].kind == SBT_PD_GAP && m.scratch.arrays[i].filled))
            continue;
         shown++;
         AfbRect(m.scratch.arrays[i].time, m.scratch.arrays[i].top, right, m.scratch.arrays[i].bottom,
                 m.scratch.arrays[i].bullish ? C'14,48,44' : C'56,22,36');
        }
      if(setupAt >= 0)
        {
         AfbSignal plan;
         AfbSignalFor(m.scratch, m.scratch.setups[setupAt], plan);
         bool bull = m.scratch.setups[setupAt].direction == SBT_BULLISH;
         long from = m.scratch.setups[setupAt].zoneTime;
         // The zone, the previous PD array (the stop's), the levels and the BOS.
         AfbRect(from, m.scratch.setups[setupAt].zoneTop, right, m.scratch.setups[setupAt].zoneBottom, C'72,58,24');
         AfbText(from, bull ? m.scratch.setups[setupAt].zoneBottom : m.scratch.setups[setupAt].zoneTop,
                 AfbModelName(m.scratch.setups[setupAt].model) + ": " + SbtZoneName(m.scratch.setups[setupAt]) + " (" + SbtStatusName(m.scratch.setups[setupAt].status) + ")",
                 AFB_GOLD, bull ? ANCHOR_LEFT_UPPER : ANCHOR_LEFT_LOWER);
         if(m.scratch.setups[setupAt].previousTop > m.scratch.setups[setupAt].previousBottom)
            AfbRect(m.scratch.setups[setupAt].previousTime, m.scratch.setups[setupAt].previousTop, right, m.scratch.setups[setupAt].previousBottom, C'30,30,60');
         if(m.scratch.setups[setupAt].level1.time > 0)
           {
            AfbText(m.scratch.setups[setupAt].level1.time, m.scratch.setups[setupAt].level1.price, "1", AFB_GOLD2, bull ? ANCHOR_LOWER : ANCHOR_UPPER);
            AfbLine(m.scratch.setups[setupAt].level1.time, m.scratch.setups[setupAt].level1.price, m.scratch.setups[setupAt].bos.time,
                    m.scratch.setups[setupAt].level1.price, AFB_GOLD2, STYLE_DASH, 1);
            AfbText(m.scratch.setups[setupAt].bos.time, m.scratch.setups[setupAt].level1.price, "BOS", AFB_GOLD2, bull ? ANCHOR_LEFT_LOWER : ANCHOR_LEFT_UPPER);
           }
         if(m.scratch.setups[setupAt].level2.time > 0)
            AfbText(m.scratch.setups[setupAt].level2.time, m.scratch.setups[setupAt].level2.price, "2", AFB_GOLD2, bull ? ANCHOR_UPPER : ANCHOR_LOWER);
         if(m.scratch.setups[setupAt].level3.time > 0)
            AfbText(m.scratch.setups[setupAt].level3.time, m.scratch.setups[setupAt].level3.price, "3", AFB_GOLD2, bull ? ANCHOR_LOWER : ANCHOR_UPPER);
         // The plan: entry, stop and target (after the entry: the trade's).
         long planFrom = m.scratch.setups[setupAt].retest.index >= 0 ? m.scratch.setups[setupAt].retest.time : from;
         if(plan.takeProfit > 0)
           {
            AfbLine(planFrom, plan.takeProfit, right, plan.takeProfit, AFB_UP, STYLE_DASH, 1);
            AfbText(right, plan.takeProfit, "Target " + DoubleToString(plan.takeProfit, digits), AFB_UP, ANCHOR_RIGHT_LOWER);
           }
         if(plan.entry > 0)
           {
            AfbLine(planFrom, plan.entry, right, plan.entry, AFB_ROYAL, STYLE_DASH, 1);
            AfbText(right, plan.entry, "Entry " + DoubleToString(plan.entry, digits), AFB_ROYAL, ANCHOR_RIGHT_LOWER);
           }
         if(plan.stop > 0)
           {
            AfbLine(planFrom, plan.stop, right, plan.stop, AFB_DOWN, STYLE_DASH, 1);
            AfbText(right, plan.stop, "Stop " + DoubleToString(plan.stop, digits), AFB_DOWN, ANCHOR_RIGHT_UPPER);
           }
        }
     }
   if(hasTrail)
     {
      string r = DoubleToString(InpTrailR, 2);
      string side = isLong ? "highs" : "lows";
      string label = tActive ? "Trail: SL follows new " + side + " (" + r + "R behind)"
                     : (tBeyond ? "Trail at +" + r + "R (after the TP, won't apply)" : "Trail at +" + r + "R: SL moves here");
      color clr = tBeyond ? C'138,122,82' : AFB_WARN;
      AfbLine(openedAt, tAt, right, tAt, clr, STYLE_DOT, 1);
      AfbText(right, tAt, label, clr, ANCHOR_RIGHT_LOWER);
     }
   ChartRedraw(0);
  }

//+------------------------------------------------------------------+
//| The bot's run                                                     |
//+------------------------------------------------------------------+
void AfbRun()
  {
   AfbMark();
   AfbManagePositions();
   AfbReadNews();
   long now = AfbNowMs();
   for(int i = 0; i < ArraySize(g_markets); i++)
      g_markets[i].Look(now);
   AfbPanel();
   AfbDraw();
  }

int OnInit()
  {
   g_gv = "AFB" + IntegerToString(InpMagic) + "|";
   g_trade.SetExpertMagicNumber((ulong)InpMagic);
   g_trade.SetDeviationInPoints((ulong)(InpSlippage > 0 ? InpSlippage : 0));
   g_trade.LogLevel(LOG_LEVEL_ERRORS);
   g_risk.riskPerTradePct = InpRiskPct;
   g_risk.maxDailyLossPct = InpMaxDailyLossPct;
   g_risk.maxDrawdownPct = InpMaxDrawdownPct;
   g_risk.maxOpenPositions = InpMaxOpenPositions;
   g_newsRules.enabled = InpNews;
   g_newsRules.beforeMinutes = InpNewsBefore < 0 ? 0 : (InpNewsBefore > 720 ? 720 : InpNewsBefore);
   g_newsRules.afterMinutes = InpNewsAfter < 0 ? 0 : (InpNewsAfter > 720 ? 720 : InpNewsAfter);
   g_newsRules.highOnly = InpNewsImpact == AFB_IMPACT_HIGH;
   if(!(InpRiskPct > 0) || InpRiskPct > 100 || InpMaxOpenPositions < 1)
     {
      Alert("Apex Forex Bot: the risk per trade must be above 0 and at most 100 %, and at least one open position allowed.");
      return INIT_PARAMETERS_INCORRECT;
     }
   // The account's state, kept between restarts.
   g_autoTrade = AfbGv("auto", InpAutoTrade ? 1 : 0) > 0.5;
   if(GlobalVariableCheck(g_gv + "inputAuto") && (AfbGv("inputAuto", 0) > 0.5) != InpAutoTrade)
      g_autoTrade = InpAutoTrade; // the input was changed: it wins over the button
   AfbGvSet("inputAuto", InpAutoTrade ? 1 : 0);
   g_halted = AfbGv("halted", 0) > 0.5;
   g_peak = AfbGv("peak", 0);
   g_dayStart = AfbGv("dayStart", 0);
   g_day = (long)AfbGv("day", -1);
   // The markets: the list, or this chart's; on every timeframe chosen.
   string list[];
   string text = InpSymbols;
   StringTrimLeft(text);
   StringTrimRight(text);
   if(text == "")
     {
      ArrayResize(list, 1);
      list[0] = _Symbol;
     }
   else
      StringSplit(text, ',', list);
   ENUM_TIMEFRAMES tfs[];
   if(InpM3) { ArrayResize(tfs, ArraySize(tfs) + 1); tfs[ArraySize(tfs) - 1] = PERIOD_M3; }
   if(InpM5) { ArrayResize(tfs, ArraySize(tfs) + 1); tfs[ArraySize(tfs) - 1] = PERIOD_M5; }
   if(InpM15) { ArrayResize(tfs, ArraySize(tfs) + 1); tfs[ArraySize(tfs) - 1] = PERIOD_M15; }
   if(ArraySize(tfs) == 0)
     {
      Alert("Apex Forex Bot: choose at least one timeframe (3m, 5m or 15m).");
      return INIT_PARAMETERS_INCORRECT;
     }
   for(int i = 0; i < ArraySize(list); i++)
     {
      string wanted = list[i];
      StringTrimLeft(wanted);
      StringTrimRight(wanted);
      if(wanted == "")
         continue;
      // The broker's own name for it ("XAUUSD.m", "USTEC"); one not offered is left out, and said.
      string sym = AfbBrokerSymbol(wanted);
      if(sym == "")
        {
         Alert("Apex Forex Bot: the market ", wanted, " is not offered by this broker (left out); check its name in the Market Watch.");
         continue;
        }
      for(int t = 0; t < ArraySize(tfs); t++)
        {
         int n = ArraySize(g_markets);
         ArrayResize(g_markets, n + 1);
         g_markets[n] = new CAfbMarket();
         g_markets[n].Setup(sym, tfs[t]);
        }
     }
   if(ArraySize(g_markets) == 0)
     {
      Alert("Apex Forex Bot: no market to trade.");
      return INIT_PARAMETERS_INCORRECT;
     }
   // Handled setups older than a week are forgotten.
   for(int i = GlobalVariablesTotal() - 1; i >= 0; i--)
     {
      string name = GlobalVariableName(i);
      if(StringFind(name, g_gv + "x") == 0 && TimeCurrent() - GlobalVariableTime(name) > 7 * 86400)
         GlobalVariableDel(name);
     }
   AfbCleanTrails();
   AfbLog("info", "Apex Forex Bot started on " + IntegerToString(ArraySize(g_markets)) + " market timeframes, " + (InpStrategy == AFB_STRATEGY_QML ? "QML model" : "SBT models")
          + ", auto trade " + (g_autoTrade ? "on" : "off") + ", risk " + DoubleToString(InpRiskPct, 2) + " % per trade.");
   EventSetTimer(1);
   AfbRun();
   return INIT_SUCCEEDED;
  }

void OnDeinit(const int reason)
  {
   EventKillTimer();
   for(int i = 0; i < ArraySize(g_markets); i++)
      if(CheckPointer(g_markets[i]) == POINTER_DYNAMIC)
         delete g_markets[i];
   ArrayResize(g_markets, 0);
   ObjectsDeleteAll(0, "AFB_D_");
   ObjectsDeleteAll(0, "AFB_P_");
   ObjectsDeleteAll(0, "AFB_B_");
   ChartRedraw(0);
  }

// At most once a second (in the Strategy Tester: a simulated second); the
// stops and the trail at every tick.
datetime g_lastRunTime = 0;

void AfbMaybeRun()
  {
   if(AfbTester())
     {
      if(TimeCurrent() == g_lastRunTime)
        {
         AfbManagePositions();
         return;
        }
      g_lastRunTime = TimeCurrent();
      AfbRun();
      return;
     }
   ulong ms = GetTickCount64();
   if(g_lastRun > 0 && ms - g_lastRun < 1000)
     {
      AfbManagePositions();
      return;
     }
   g_lastRun = ms;
   AfbRun();
  }

void OnTick() { AfbMaybeRun(); }
void OnTimer() { AfbMaybeRun(); }

void OnChartEvent(const int id, const long &lparam, const double &dparam, const string &sparam)
  {
   if(id != CHARTEVENT_OBJECT_CLICK)
      return;
   if(sparam == "AFB_B_auto")
     {
      g_autoTrade = !g_autoTrade;
      AfbSaveAccount();
      AfbLog("info", g_autoTrade ? "Auto trade turned on: the strategy's entries are placed on this account." : "Auto trade turned off: entries are only recorded.");
      ObjectSetInteger(0, sparam, OBJPROP_STATE, false);
      AfbPanel();
     }
   else if(sparam == "AFB_B_resume")
     {
      g_halted = false;
      g_peak = AccountInfoDouble(ACCOUNT_EQUITY);
      AfbSaveAccount();
      AfbLog("risk", "Trading resumed by you. Drawdown is measured from the current equity.");
      ObjectSetInteger(0, sparam, OBJPROP_STATE, false);
      AfbPanel();
     }
  }

// A closed trade in the log, with the website's reason.
void OnTradeTransaction(const MqlTradeTransaction &trans, const MqlTradeRequest &request, const MqlTradeResult &result)
  {
   if(trans.type != TRADE_TRANSACTION_DEAL_ADD || trans.deal == 0)
      return;
   if(!HistoryDealSelect(trans.deal))
      return;
   if(!AfbIsBotMagic(HistoryDealGetInteger(trans.deal, DEAL_MAGIC)))
      return;
   ENUM_DEAL_ENTRY entry = (ENUM_DEAL_ENTRY)HistoryDealGetInteger(trans.deal, DEAL_ENTRY);
   if(entry != DEAL_ENTRY_OUT && entry != DEAL_ENTRY_OUT_BY)
      return;
   ulong position = (ulong)HistoryDealGetInteger(trans.deal, DEAL_POSITION_ID);
   ENUM_DEAL_REASON why = (ENUM_DEAL_REASON)HistoryDealGetInteger(trans.deal, DEAL_REASON);
   AfbTrail t;
   bool moved = AfbLoadTrail(position, t) && t.locked >= 0;
   string reason = why == DEAL_REASON_TP ? "target reached"
                   : why == DEAL_REASON_SL ? (moved ? (t.locked > 0 ? "trailing stop reached" : "stopped at break-even") : "stopped out")
                   : why == DEAL_REASON_EXPERT ? "closed by the bot"
                   : why == DEAL_REASON_SO ? "stop out (margin)" : "closed by you";
   string sym = HistoryDealGetString(trans.deal, DEAL_SYMBOL);
   AfbNoteClose(sym, HistoryDealGetInteger(trans.deal, DEAL_MAGIC), why == DEAL_REASON_SL);
   double pnl = HistoryDealGetDouble(trans.deal, DEAL_PROFIT) + HistoryDealGetDouble(trans.deal, DEAL_SWAP) + HistoryDealGetDouble(trans.deal, DEAL_COMMISSION);
   bool wasLong = HistoryDealGetInteger(trans.deal, DEAL_TYPE) == DEAL_TYPE_SELL; // a sell deal closes a long
   int digits = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
   AfbLog("trade", (wasLong ? "Closed long " : "Closed short ") + sym + " at " + DoubleToString(HistoryDealGetDouble(trans.deal, DEAL_PRICE), digits) + " (" + reason + "): "
          + (pnl >= 0 ? "+" : "") + DoubleToString(pnl, 2) + " " + AccountInfoString(ACCOUNT_CURRENCY));
   if(!PositionSelectByTicket(position))
      AfbForgetTrail(position);
   AfbMark();
  }
//+------------------------------------------------------------------+
