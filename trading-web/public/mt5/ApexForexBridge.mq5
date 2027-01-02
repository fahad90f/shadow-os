//+------------------------------------------------------------------+
//|                                              ApexForexBridge.mq5 |
//|  Copies the trades of an Apex Forex Trading account to MetaTrader 5 |
//+------------------------------------------------------------------+
// SPDX-License-Identifier: GPL-3.0-or-later
//
// What it does, every few seconds:
//  1. reads the account's alerts from the website (SiteUrl/api/mt5, with the
//     bridge key made on the website's Alerts page);
//  2. an OPEN alert: places the same trade (buy or sell, the pair, the stop
//     loss and the take profit) on this MT5 account, sized by THIS account's
//     own risk per trade (see "The size" below);
//  3. a CLOSE alert: closes that trade (CloseWithSite);
//  4. every trade it placed: moves the stop by the website's rule
//     (ManageBreakEven): when the price has gone R (R = the distance from the
//     entry to the first stop, times the website's setting, 1 by default) the
//     trade's way, the stop goes straight to +R (the full 1:1), not to the
//     entry; from then on it follows the best price R behind and never moves
//     back. The target stays. A stop the broker cannot take yet (too near the
//     price) is kept by the EA, which closes the trade when the price reaches it;
//  5. a STOP alert (a trade's stop set by hand on the website's admin
//     dashboard): this trade's stop goes back to its first stop, to its entry,
//     or follows the price at the distance chosen there, and it stays so until
//     the website changes it again (FollowSiteStops).
//  6. break-even, when it is on for the account on the website: once the price
//     has gone that share of the way to the target, the stop goes to the entry
//     (ManageBreakEven too; the 1:1 lock takes over where it locks more).
//
// On the Windows VPS (the website's admin dashboard, MT5) nothing of the setup
// below is done by hand: the website makes this program for each account, with
// the account's own values built in (APX_HOSTED), and the VPS compiles and
// starts it in a MetaTrader 5 of its own. There the alerts come from a file the
// VPS keeps up to date, not over the web, and a second file tells the website
// how the account stands (lib/mt5host.ts, public/mt5/vps.ps1).
//
// Setup (also on the website's Alerts page):
//  - Tools -> Options -> Expert Advisors: tick "Allow algorithmic trading"
//    and "Allow WebRequest for listed URL", and add the website's address:
//    https://trading.apexacademypk.com
//  - put this file in MQL5\Experts, compile it in MetaEditor (F7), drag it
//    onto one chart (one chart is enough for every pair), paste the bridge
//    key into AlertKey, and turn on Algo Trading.
// A new EA starts from the newest alert: it never places old trades, and an
// alert older than MaxAlertAgeSec is not traded late.
// The website decides every trade: the account's charts and timeframes, the
// trading hours (Pakistan time), the news pause and the SBT rules. This EA
// only copies what the website opens and closes.
//
// The size (SizeBy). The risk per trade is this MT5 account's own, not the
// website's: RiskPercent of this account's equity is what a trade loses when
// its stop loss is hit, whatever the website's paper account risks and
// whatever its balance is. The lots are worked out from the distance between
// this broker's price and the stop, in this account's currency (the broker's
// own calculation, so gold, the indexes and pairs priced in another currency
// are sized right too). The size is never more than the free margin covers:
// then the trade is smaller, as on the website. A trade whose risk is less
// than the broker's smallest lot would lose is not placed, and an alert
// without a stop loss cannot be sized by risk. The Experts tab says, for
// every trade, what it risks. The risk can also be a fixed amount, RiskMoney
// in this account's currency (on a cent account: cents), never more than 10 %
// of its equity. The two other choices: the same size as the
// website (its units over the broker's contract size, times LotMultiplier),
// or fixed lots.
// Try it on a demo account first.
#property copyright "Apex Forex Trading"
#property version   "1.08"
#property description "Places the trades of an Apex Forex Trading account on MT5, sized by this MT5 account's own risk per trade, with the 1:1 lock and the trailing stop."

#include <Trade\Trade.mqh>

#define APX_VERSION "1.08"
//@APX-HOSTED@ (the website writes the account's own values here for the Windows VPS)

enum ENUM_APX_LOTS
  {
   APX_LOTS_SITE = 0,    // Same size as the website (units / contract size)
   APX_LOTS_RISK = 1,    // Risk per trade of this MT5 account (RiskPercent, from the stop loss)
   APX_LOTS_FIXED = 2,   // Fixed lots
   APX_LOTS_MONEY = 3    // Fixed amount at risk (RiskMoney, from the stop loss)
  };

// The share of the free margin a trade sized by risk may use.
#define APX_MARGIN_SHARE 0.95
// The most of the equity a fixed amount at risk may be, in percent.
#define APX_RISK_MOST 10.0

enum ENUM_APX_STOPS
  {
   APX_STOPS_PRICES = 0,   // The website's SL and TP prices
   APX_STOPS_DISTANCE = 1  // The same distances from this fill
  };

input string         SiteUrl              = "https://trading.apexacademypk.com/trading"; // Website address (with /trading)
input string         AlertKey             = "";        // Bridge key (website: Alerts -> Make a bridge key)
input int            PollSeconds          = 3;         // Read the alerts every N seconds
// (Was LotMode, same size as the website by default: under its new name an EA
// already on a chart takes the new default too, instead of keeping the old one.)
input ENUM_APX_LOTS  SizeBy               = APX_LOTS_RISK; // Position size
input double         RiskPercent          = 1.0;       // Risk per trade: % of this MT5 account's equity
input double         RiskMoney            = 10.0;      // Risk per trade in the account's currency (only: fixed amount)
input double         LotMultiplier        = 1.0;       // Multiplier (only: same size as the website)
input double         FixedLots            = 0.01;      // Lots (only: fixed lots)
input ENUM_APX_STOPS StopsMode            = APX_STOPS_PRICES; // Stop loss and take profit
input bool           CloseWithSite        = true;      // Close when the website closes the trade
input bool           ManageBreakEven      = true;      // Lock 1:1 at 1R, then trailing stop, like the website
input bool           FollowSiteStops      = true;      // Follow a stop changed by hand on the website
input double         TrailROverride       = 0;         // R for the lock and the trailing (0: the website's setting)
input int            MaxAlertAgeSec       = 120;       // Do not trade an alert older than this
input int            MaxSlippagePoints    = 50;        // Slippage allowed, in points
input string         SymbolSuffix         = "";        // Broker's suffix, e.g. .m or .r
input string         SymbolMap            = "";        // Own names, e.g. NAS100=USTEC,US30=DJ30
input long           MagicNumber          = 26121400;  // Magic number of the EA's trades

CTrade   trade;
long     g_last = -1;          // the newest alert handled
string   g_lastKey = "";       // where it is kept (a terminal global variable)
string   g_mapFrom[];          // SymbolMap
string   g_mapTo[];
string   g_cacheSite[];        // website name -> broker name, found once
string   g_cacheBroker[];
datetime g_lastError = 0;
datetime g_lastCleanup = 0;
datetime g_since = 0;          // connected to the broker since (this computer's time; 0: not connected)
#ifdef APX_HOSTED
#define APX_ALERTS "apex\\alerts.txt"   // in MQL5\Files: written by the VPS
#define APX_STATUS "apex\\status.txt"   // written here, read by the VPS
#define APX_STOP   "apex\\stop.txt"     // the VPS asks the terminal to close
#define APX_SAID   30                   // messages kept for the website
#define APX_DEALS  100                  // deals of the account's history told at a time
#define APX_KEPT   10000                // of the history: only the newest ones
#define APX_BARS   6000                 // candles told at a time
string   g_said[];             // the last messages, for the website
bool     g_trading = false;    // new trades: switched on or off on the website
long     g_heard = -1;         // how old the alerts file is, in seconds (-1: none yet)
double   g_me = 0;             // this EA, among the charts of this terminal
bool     g_mine = false;       // this EA is the one that acts
uint     g_reported = 0;
uint     g_flushed = 0;
string   g_ready[];            // the account's markets, looked up already
string   g_chart = "";         // a market this broker has (the VPS opens the EA's chart on it)
bool     g_signedIn = false;
long     g_toldTime = -1;      // the newest deal the website has: its time (-1: it has not asked yet)
long     g_toldDeal = 0;       // and its ticket
int      g_most = 0;           // open trades allowed on this account (0: not told)
double   g_dayFloor = 0;       // no new trade with the equity at or under this: the daily loss limit
double   g_belowFloor = 0;     // the same: the drawdown limit
bool     g_halted = false;     // past the drawdown limit, until resumed on the website
string   g_ask = "";           // the candles the website asks for (see Candles)
#endif

//+------------------------------------------------------------------+
int OnInit()
  {
#ifndef APX_HOSTED
   if(StringLen(AlertKey) < 20)
     {
      Alert("Apex bridge: paste your bridge key into AlertKey (website: Alerts -> Make a bridge key).");
      return(INIT_PARAMETERS_INCORRECT);
     }
#endif
   trade.SetExpertMagicNumber((ulong)MagicNumber);
   trade.SetDeviationInPoints((ulong)(MaxSlippagePoints > 0 ? MaxSlippagePoints : 0));
   trade.SetAsyncMode(false);
#ifdef APX_HOSTED
   // The account it was made for (at the start the terminal may not be signed in yet).
   g_lastKey = "APX_LAST_" + IntegerToString((long)APX_LOGIN) + "_VPS";
   MathSrand(GetTickCount());
   g_me = 1.0 + MathRand() + 32768.0 * MathRand();
   FolderCreate("apex");
   FileDelete(APX_STOP);
#else
   g_lastKey = "APX_LAST_" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + "_" + StringSubstr(AlertKey, StringLen(AlertKey) - 6);
#endif
   g_last = GlobalVariableCheck(g_lastKey) ? (long)GlobalVariableGet(g_lastKey) : -1;
   ParseMap();
   int every = PollSeconds > 0 ? PollSeconds : 1;
   EventSetTimer(every);
#ifdef APX_HOSTED
   Say("started on the Windows VPS (" + APX_VERSION + "); last alert handled: " + IntegerToString(g_last) + ".");
#else
   Say("started, reading " + SiteUrl + " every " + IntegerToString(every) + " s; last alert handled: " + IntegerToString(g_last));
#endif
#ifndef APX_HOSTED
   Say("position size: " + SizeText() + ".");
#endif
   if(SizeBy == APX_LOTS_RISK && RiskPercent <= 0)
      Say("RiskPercent is 0: no trade can be sized. Set the risk per trade (for example 1 for 1 %).");
   if(SizeBy == APX_LOTS_MONEY && RiskMoney <= 0)
      Say("RiskMoney is 0: no trade can be sized. Set the amount a trade may lose.");
   if(!TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) || !MQLInfoInteger(MQL_TRADE_ALLOWED))
      Say("algorithmic trading is off: turn on Algo Trading (and allow it in the EA's settings).");
   return(INIT_SUCCEEDED);
  }

void OnDeinit(const int reason)
  {
   EventKillTimer();
#ifdef APX_HOSTED
   if(g_mine)
      GlobalVariableSet("APX_OWNER", 0);
   GlobalVariablesFlush();
#endif
  }

void OnTimer()
  {
#ifdef APX_HOSTED
   if(!Mine())
      return;
   if(FileIsExist(APX_STOP))
     {
      // The VPS wants this terminal closed (new values, an update, the account removed).
      FileDelete(APX_STOP);
      GlobalVariablesFlush();
      Print("Apex bridge: closing the terminal, asked by the VPS.");
      TerminalClose(0);
      return;
     }
   if(AccountInfoInteger(ACCOUNT_LOGIN) != (long)APX_LOGIN)
     {
      Report(); // another account, or not signed in yet: nothing is placed or changed
      return;
     }
   if(!g_signedIn && TerminalInfoInteger(TERMINAL_CONNECTED))
     {
      g_signedIn = true;
      Say("signed in to " + IntegerToString((long)APX_LOGIN) + " at " + AccountInfoString(ACCOUNT_SERVER) + ". Position size: " + SizeText() + ".");
     }
#endif
   // A terminal that has only just connected may not have its open trades yet: an
   // alert to close one would find nothing, and what is kept about them (their first
   // stops) would be taken for leftovers.
   if(!TerminalInfoInteger(TERMINAL_CONNECTED))
      g_since = 0;
   else
      if(g_since == 0)
         g_since = TimeLocal();
   long steady = g_since > 0 ? (long)(TimeLocal() - g_since) : -1;
   if(steady < 0 || steady >= 5)
      Poll();
   ManagePositions();
   if(steady >= 60 && TimeLocal() - g_lastCleanup > 600)
     {
      Cleanup();
      g_lastCleanup = TimeLocal();
     }
#ifdef APX_HOSTED
   Report();
#endif
  }

void OnTick()
  {
#ifdef APX_HOSTED
   if(!g_mine || AccountInfoInteger(ACCOUNT_LOGIN) != (long)APX_LOGIN)
      return;
#endif
   ManagePositions();
  }

// What happened, in words: in the Experts tab and, from the VPS, on the
// website's admin dashboard.
void Say(const string text)
  {
   Print("Apex bridge: ", text);
#ifdef APX_HOSTED
   int n = ArraySize(g_said);
   if(n >= APX_SAID)
     {
      for(int i = 1; i < n; i++)
         g_said[i - 1] = g_said[i];
      n--;
     }
   ArrayResize(g_said, n + 1);
   g_said[n] = "L|" + IntegerToString((long)TimeGMT()) + "|" + Plain(text);
   g_reported = 0; // tell the website at once
#endif
  }

#ifdef APX_HOSTED
//+------------------------------------------------------------------+
//| On the Windows VPS                                               |
//+------------------------------------------------------------------+
string Plain(const string text)
  {
   string t = text;
   StringReplace(t, "|", "/");
   StringReplace(t, "\r", " ");
   StringReplace(t, "\n", " ");
   return(t);
  }

// Only one EA acts in a terminal, whatever charts it was started on: two would
// place every trade twice. The one that stops acting for 30 s (its chart was
// closed) is replaced by the next.
bool Mine()
  {
   double now = (double)TimeLocal();
   if(!GlobalVariableCheck("APX_OWNER"))
      GlobalVariableSet("APX_OWNER", 0);
   double who = GlobalVariableGet("APX_OWNER");
   if(who != g_me)
     {
      double silent = now - GV("APX_OWNER_AT", 0);
      if(who != 0 && silent >= 0 && silent < 30)
        {
         g_mine = false;
         return(false);
        }
      if(!GlobalVariableSetOnCondition("APX_OWNER", g_me, who))
         return(false);
     }
   GlobalVariableSet("APX_OWNER_AT", now);
   g_mine = true;
   return(true);
  }

// The account's markets, found (and shown in the Market Watch) before the first
// trade needs them: a market just added has no price for a moment. One this
// broker does not have is said now, not when its trade is missed.
void Prepare(const string markets)
  {
   string names[];
   int n = StringSplit(markets, ',', names);
   for(int i = 0; i < n; i++)
     {
      bool done = (names[i] == "");
      for(int j = 0; j < ArraySize(g_ready) && !done; j++)
         done = (g_ready[j] == names[i]);
      if(done)
         continue;
      int k = ArraySize(g_ready);
      ArrayResize(g_ready, k + 1);
      g_ready[k] = names[i];
      string found = BrokerSymbol(names[i]);
      if(found == "")
         Say(names[i] + " was not found at this broker: its trades will not be placed. Set its name on the dashboard (Own names).");
      else
        {
         if(g_chart == "")
            g_chart = found;
         if(found != names[i])
            Say(names[i] + " is " + found + " at this broker.");
        }
     }
  }

// The account's own history, for the website: the deals after the newest one it
// has, oldest first, some at a time (it says in the alerts file how far it is).
// T|<deals in all>|<still to come after these>|<seconds the broker's clock is ahead of GMT>|<older ones left out>|<time>|<ticket>
// (the deal these come after) and a line D|... for each. A terminal that has just
// connected may not have its whole history yet.
string Deals()
  {
   if(g_toldTime < 0 || g_since == 0 || TimeLocal() - g_since < 20 || !HistorySelect(0, TimeCurrent() + 604800))
      return("");
   int n = HistoryDealsTotal();
   int from = n > APX_KEPT ? n - APX_KEPT : 0;
   int have = n - 1;
   for(; have >= from; have--)
     {
      ulong ticket = HistoryDealGetTicket(have);
      if((long)ticket == g_toldDeal || HistoryDealGetInteger(ticket, DEAL_TIME_MSC) < g_toldTime)
         break;
     }
   int end = have + APX_DEALS < n - 1 ? have + APX_DEALS : n - 1;
   long ahead = (long)MathRound((double)(TimeTradeServer() - TimeGMT()) / 900.0) * 900;
   string text = "T|" + IntegerToString(n - from) + "|" + IntegerToString(n - 1 - end) + "|" + IntegerToString(ahead) + "|" + IntegerToString(from) + "|"
                 + IntegerToString(g_toldTime) + "|" + IntegerToString(g_toldDeal) + "\n";
   for(int i = have + 1; i <= end; i++)
     {
      ulong ticket = HistoryDealGetTicket(i);
      if(ticket == 0)
         continue;
      text += "D|" + IntegerToString((long)ticket) + "|" + IntegerToString(HistoryDealGetInteger(ticket, DEAL_TIME_MSC)) + "|"
              + IntegerToString(HistoryDealGetInteger(ticket, DEAL_TYPE)) + "|" + IntegerToString(HistoryDealGetInteger(ticket, DEAL_ENTRY)) + "|"
              + IntegerToString(HistoryDealGetInteger(ticket, DEAL_POSITION_ID)) + "|" + Plain(HistoryDealGetString(ticket, DEAL_SYMBOL)) + "|"
              + DoubleToString(HistoryDealGetDouble(ticket, DEAL_VOLUME), 4) + "|" + DoubleToString(HistoryDealGetDouble(ticket, DEAL_PRICE), 8) + "|"
              + DoubleToString(HistoryDealGetDouble(ticket, DEAL_PROFIT), 2) + "|" + DoubleToString(HistoryDealGetDouble(ticket, DEAL_COMMISSION), 2) + "|"
              + DoubleToString(HistoryDealGetDouble(ticket, DEAL_SWAP), 2) + "|" + DoubleToString(HistoryDealGetDouble(ticket, DEAL_FEE), 2) + "|"
              + DoubleToString(HistoryDealGetDouble(ticket, DEAL_SL), 8) + "|" + DoubleToString(HistoryDealGetDouble(ticket, DEAL_TP), 8) + "|"
              + IntegerToString(HistoryDealGetInteger(ticket, DEAL_REASON)) + "|" + (HistoryDealGetInteger(ticket, DEAL_MAGIC) == MagicNumber ? "1" : "0") + "|"
              + Plain(HistoryDealGetString(ticket, DEAL_COMMENT)) + "\n";
     }
   return(text);
  }

// The broker's own candles, for the website's chart. It asks (in the alerts file):
// C|<market>:<minutes>:<from>:<before>:<count>,...   times by the broker's clock
//   from: the candles from that one on (0: the newest <count>); before: also the <count> ones before that one (0: none)
// and is told, behind everything else in the status file:
// F|<the broker's time>|<seconds its clock is ahead of GMT>|<seconds connected>
// B|<market>|<minutes>|<digits>|<n, o or x>|<before>|<the first one's time>|<the candles>
//   n: the newest ones, the forming one last; o: the older ones asked for; x: this broker has no such market
// Trading goes first: history the terminal has to fetch from the broker can take a
// moment, so after one slow answer the rest waits for the next time.
string Candles()
  {
   if(g_ask == "" || g_since == 0 || TimeLocal() - g_since < 10)
      return("");
   string asks[];
   int n = StringSplit(g_ask, ',', asks);
   long ahead = (long)MathRound((double)(TimeTradeServer() - TimeGMT()) / 900.0) * 900;
   string text = "F|" + IntegerToString((long)TimeTradeServer()) + "|" + IntegerToString(ahead) + "|" + IntegerToString((long)(TimeLocal() - g_since)) + "\n";
   int left = APX_BARS;
   uint start = GetTickCount();
   for(int k = 0; k < 2 * n && left > 0 && GetTickCount() - start < 700; k++) // first everybody's newest ones, then the older ones
     {
      string f[];
      if(StringSplit(asks[k % n], ':', f) < 5)
         continue;
      bool older = (k >= n);
      datetime from = (datetime)StringToInteger(f[2]), before = (datetime)StringToInteger(f[3]);
      int count = (int)MathMin(StringToInteger(f[4]), left);
      if(older && (before == 0 || count <= 0))
         continue;
      string symbol = BrokerSymbol(f[0]);
      if(symbol == "")
        {
         if(!older)
            text += "B|" + f[0] + "|" + f[1] + "|0|x|0|0|\n";
         continue;
        }
      int minutes = (int)StringToInteger(f[1]);
      ENUM_TIMEFRAMES frame = Frame(minutes);
      if(frame == PERIOD_CURRENT)
         continue;
      MqlRates r[];
      int got;
      if(older)
         got = CopyRates(symbol, frame, (datetime)(before - 1), count, r);
      else
         if(from == 0)
            got = CopyRates(symbol, frame, 0, count, r);
         else
           {
            got = CopyRates(symbol, frame, from, (datetime)(TimeTradeServer() + 86400), r);
            if(got > left)
               got = CopyRates(symbol, frame, 0, left, r); // too many at once: the newest ones
           }
      if(got <= 0 && !older)
         continue; // not there yet
      text += "B|" + f[0] + "|" + f[1] + "|" + IntegerToString(SymbolInfoInteger(symbol, SYMBOL_DIGITS)) + "|" + (older ? "o" : "n") + "|"
              + IntegerToString((long)before) + "|" + IntegerToString(got > 0 ? (long)r[0].time : 0) + "|" + BarText(r, got, minutes * 60, (int)SymbolInfoInteger(symbol, SYMBOL_DIGITS)) + "\n";
      if(got > 0)
         left -= got;
     }
   return(text);
  }

// <candles since the one before>,<open>,<high>,<low>,<close>,<volume>;... in points: the
// open from the close before it (the first one's as it is), the others from the open.
string BarText(MqlRates &r[], const int n, const int step, const int digits)
  {
   string text = "";
   double scale = MathPow(10, digits);
   long was = 0;
   for(int i = 0; i < n; i++)
     {
      long open = (long)MathRound(r[i].open * scale), close = (long)MathRound(r[i].close * scale);
      text += (i > 0 ? ";" : "") + IntegerToString(i > 0 ? (long)(r[i].time - r[i - 1].time) / step : 0) + "," + IntegerToString(open - was) + ","
              + IntegerToString((long)MathRound(r[i].high * scale) - open) + "," + IntegerToString(open - (long)MathRound(r[i].low * scale)) + ","
              + IntegerToString(close - open) + "," + IntegerToString(r[i].tick_volume);
      was = close;
     }
   return(text);
  }

ENUM_TIMEFRAMES Frame(const int minutes)
  {
   switch(minutes)
     {
      case 1:    return(PERIOD_M1);
      case 3:    return(PERIOD_M3);
      case 5:    return(PERIOD_M5);
      case 15:   return(PERIOD_M15);
      case 30:   return(PERIOD_M30);
      case 60:   return(PERIOD_H1);
      case 120:  return(PERIOD_H2);
      case 240:  return(PERIOD_H4);
      case 1440: return(PERIOD_D1);
     }
   return(PERIOD_CURRENT);
  }

// How the account stands, for the website: one line of figures, the open
// trades, the last messages, what is new in its history and the candles asked for.
void Report()
  {
   uint tick = GetTickCount();
   if(g_reported != 0 && tick - g_reported < 2000)
      return;
   g_reported = tick == 0 ? 1 : tick;
   string stop = "";
   if(!TerminalInfoInteger(TERMINAL_CONNECTED))
      stop = "offline";
   else
      if(AccountInfoInteger(ACCOUNT_LOGIN) != (long)APX_LOGIN)
         stop = "login";
      else
         if(!AccountInfoInteger(ACCOUNT_TRADE_ALLOWED))
            stop = "readonly"; // the investor password, or an account the broker has shut
         else
            if(!AccountInfoInteger(ACCOUNT_TRADE_EXPERT))
               stop = "broker"; // the broker does not let Expert Advisors trade
            else
               if(!TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) || !MQLInfoInteger(MQL_TRADE_ALLOWED))
                  stop = "algo";
   string kind = "real";
   if(AccountInfoInteger(ACCOUNT_TRADE_MODE) == ACCOUNT_TRADE_MODE_DEMO)
      kind = "demo";
   if(AccountInfoInteger(ACCOUNT_TRADE_MODE) == ACCOUNT_TRADE_MODE_CONTEST)
      kind = "contest";
   string text = "S|" + APX_REV + "|" + APX_VERSION + "|" + IntegerToString((long)TimeGMT()) + "|" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + "|"
                 + Plain(AccountInfoString(ACCOUNT_SERVER)) + "|" + Plain(AccountInfoString(ACCOUNT_COMPANY)) + "|" + kind + "|" + AccountInfoString(ACCOUNT_CURRENCY) + "|"
                 + DoubleToString(AccountInfoDouble(ACCOUNT_BALANCE), 2) + "|" + DoubleToString(AccountInfoDouble(ACCOUNT_EQUITY), 2) + "|"
                 + DoubleToString(AccountInfoDouble(ACCOUNT_MARGIN_FREE), 2) + "|" + stop + "|" + (g_trading ? "1" : "0") + "|" + IntegerToString(g_last) + "|"
                 + IntegerToString(g_heard) + "|" + (AccountInfoInteger(ACCOUNT_MARGIN_MODE) == ACCOUNT_MARGIN_MODE_RETAIL_HEDGING ? "1" : "0") + "|" + Plain(g_chart) + "|"
                 + IntegerToString(TerminalInfoInteger(TERMINAL_PING_LAST)) + "|" + IntegerToString(TerminalInfoInteger(TERMINAL_BUILD)) + "\n";
   // Every open trade of the account: first the ones of this EA, then the others.
   int shown = 0, total = PositionsTotal();
   for(int k = 0; k < 2 * total && shown < 50; k++)
     {
      ulong ticket = PositionGetTicket(k % total);
      if(ticket == 0)
         continue;
      bool mine = PositionGetInteger(POSITION_MAGIC) == MagicNumber;
      if(mine != (k < total))
         continue;
      string sym = PositionGetString(POSITION_SYMBOL);
      int digits = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
      // What it makes if its stop is hit, in the account's money.
      double sl = PositionGetDouble(POSITION_SL), made = 0;
      bool known = sl > 0 && OrderCalcProfit(PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY ? ORDER_TYPE_BUY : ORDER_TYPE_SELL, sym,
                                             PositionGetDouble(POSITION_VOLUME), PositionGetDouble(POSITION_PRICE_OPEN), sl, made);
      text += "P|" + IntegerToString((long)ticket) + "|" + IntegerToString(RefIn(PositionGetString(POSITION_COMMENT))) + "|" + Plain(sym) + "|"
              + (PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY ? "buy" : "sell") + "|" + DoubleToString(PositionGetDouble(POSITION_VOLUME), 2) + "|"
              + DoubleToString(PositionGetDouble(POSITION_PRICE_OPEN), digits) + "|" + DoubleToString(PositionGetDouble(POSITION_SL), digits) + "|"
              + DoubleToString(PositionGetDouble(POSITION_TP), digits) + "|" + DoubleToString(PositionGetDouble(POSITION_PRICE_CURRENT), digits) + "|"
              + DoubleToString(PositionGetDouble(POSITION_PROFIT) + PositionGetDouble(POSITION_SWAP), 2) + "|" + (mine ? "1" : "0") + "|"
              + (known ? DoubleToString(made, 2) : "") + "\n";
      shown++;
     }
   for(int i = 0; i < ArraySize(g_said); i++)
      text += g_said[i] + "\n";
   if(stop != "offline" && stop != "login")
      text += Deals() + Candles();
   uchar raw[];
   int n = StringToCharArray(text, raw, 0, WHOLE_ARRAY, CP_UTF8) - 1; // without the 0 at its end
   // Written beside it and moved over it, so that the VPS never reads half a file.
   int h = FileOpen(APX_STATUS + ".new", FILE_WRITE | FILE_BIN);
   if(h == INVALID_HANDLE)
      return;
   if(n > 0)
      FileWriteArray(h, raw, 0, n);
   FileClose(h);
   FileMove(APX_STATUS + ".new", 0, APX_STATUS, FILE_REWRITE);
   // Which trade is whose, and their first stops, survive a VPS that stops suddenly.
   if(tick - g_flushed > 15000)
     {
      GlobalVariablesFlush();
      g_flushed = tick;
     }
  }

// The alerts the VPS last put down for this account.
bool Fetch(string &text)
  {
   int h = FileOpen(APX_ALERTS, FILE_READ | FILE_BIN | FILE_SHARE_READ | FILE_SHARE_WRITE);
   if(h == INVALID_HANDLE)
      return(false);
   uchar raw[];
   uint n = FileReadArray(h, raw, 0, WHOLE_ARRAY);
   FileClose(h);
   if(n == 0)
      return(false);
   text = CharArrayToString(raw, 0, (int)n, CP_UTF8);
   return(true);
  }
#endif

//+------------------------------------------------------------------+
//| Reading the alerts                                               |
//+------------------------------------------------------------------+
#ifndef APX_HOSTED
string UrlEncode(const string s)
  {
   string out = "";
   int n = StringLen(s);
   for(int i = 0; i < n; i++)
     {
      ushort c = StringGetCharacter(s, i);
      bool plain = (c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c == '-' || c == '_' || c == '.' || c == '~';
      if(plain)
         out += ShortToString(c);
      else
         if(c < 128)
            out += StringFormat("%%%02X", c);
         else
            out += "_";
     }
   return(out);
  }

string BaseUrl()
  {
   string u = SiteUrl;
   while(StringLen(u) > 0 && StringSubstr(u, StringLen(u) - 1) == "/")
      u = StringSubstr(u, 0, StringLen(u) - 1);
   return(u);
  }

// The website's answer; false (and why, in the Experts tab) when there is none.
bool Fetch(string &text)
  {
   string url = BaseUrl() + "/api/mt5?key=" + UrlEncode(AlertKey) + "&after=" + IntegerToString(g_last)
                + "&acct=" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + "&server=" + UrlEncode(AccountInfoString(ACCOUNT_SERVER)) + "&ver=" + APX_VERSION;
   char   data[];
   char   result[];
   string headers = "";
   ArrayResize(data, 0);
   ResetLastError();
   int code = WebRequest("GET", url, "", 10000, data, result, headers);
   if(code == -1)
     {
      int err = GetLastError();
      if(TimeCurrent() - g_lastError > 60)
        {
         if(err == 4014)
            Say("MT5 does not allow this address. Tools -> Options -> Expert Advisors -> Allow WebRequest for listed URL: add the website's address.");
         else
            Say("the website could not be reached (error " + IntegerToString(err) + "). Trying again.");
         g_lastError = TimeCurrent();
        }
      return(false);
     }
   text = CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8);
   return(true);
  }
#endif

void SaveLast(const long id)
  {
   g_last = id;
   GlobalVariableSet(g_lastKey, (double)id);
  }

void Poll()
  {
   string text = "";
   if(!Fetch(text))
      return;
   string lines[];
   int n = StringSplit(text, '\n', lines);
   if(n <= 0)
      return;
   string head[];
   string first = lines[0];
   StringTrimRight(first);
   int h = StringSplit(first, '|', head);
   if(h < 3 || head[0] != "OK")
     {
      if(TimeCurrent() - g_lastError > 60)
        {
         Say("the website answered: " + StringSubstr(first, 0, 200));
         g_lastError = TimeCurrent();
        }
      return;
     }
   long last = StringToInteger(head[1]);
   long serverNow = StringToInteger(head[2]);
   long waited = 0; // seconds since the website's answer
#ifdef APX_HOSTED
   // OK|<last id>|<website time>|<new trades: 1 or 0>|<the account's markets>|<when the VPS wrote it>
   if(h < 6)
      return;
   g_trading = (head[3] == "1");
   waited = (long)TimeGMT() - StringToInteger(head[5]) / 1000;
   if(waited < 0)
      waited = 0;
   g_heard = waited;
   if(TerminalInfoInteger(TERMINAL_CONNECTED))
      Prepare(head[4]);
   // H|<time>|<ticket>: the newest deal of the account's history the website has.
   // M|<open trades allowed>|<equity: daily loss limit>|<equity: drawdown limit>|<halted: 1 or 0>
   // C|...: the candles it wants (see Candles)
   g_ask = "";
   for(int i = n - 1; i > 0; i--)
     {
      string at[];
      string told = lines[i];
      StringTrimRight(told);
      if(StringFind(told, "C|") == 0)
         g_ask = StringSubstr(told, 2);
      if(StringFind(told, "H|") == 0 && StringSplit(told, '|', at) >= 3)
        {
         g_toldTime = StringToInteger(at[1]);
         g_toldDeal = StringToInteger(at[2]);
        }
      if(StringFind(told, "M|") == 0 && StringSplit(told, '|', at) >= 5)
        {
         g_most = (int)StringToInteger(at[1]);
         g_dayFloor = StringToDouble(at[2]);
         g_belowFloor = StringToDouble(at[3]);
         g_halted = (at[4] == "1");
        }
     }
#endif
   // The first call, or the website's alerts started again: from the newest one on.
   if(g_last < 0 || last < g_last)
     {
      SaveLast(last);
      Say("connected. Waiting for new alerts (newest: " + IntegerToString(last) + ").");
      return;
     }
   if(!TerminalInfoInteger(TERMINAL_CONNECTED))
      return; // no broker at the moment: the alerts wait, and are taken after it (if still fresh)
   if(!TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) || !MQLInfoInteger(MQL_TRADE_ALLOWED))
     {
      if(TimeCurrent() - g_lastError > 60 && n > 1 && StringFind(lines[1], "A|") == 0)
        {
         Say("new alerts wait: algorithmic trading is off.");
         g_lastError = TimeCurrent();
        }
      return; // not handled: they are taken when trading is on again (if still fresh)
     }
   for(int i = 1; i < n; i++)
     {
      string line = lines[i];
      StringTrimRight(line);
      if(StringLen(line) < 3)
         continue;
      string f[];
      int k = StringSplit(line, '|', f);
      if(k < 19 || f[0] != "A")
         continue;
      long id = StringToInteger(f[1]);
      if(id <= g_last)
         continue;
      long at = StringToInteger(f[2]);
      long age = (serverNow - at) / 1000 + waited;
      // Handled before it is carried out: a terminal that stops in the middle never places it twice.
      SaveLast(id);
      if(f[3] == "open")
        {
         if(age > MaxAlertAgeSec)
            Say("alert " + IntegerToString(id) + " (" + f[6] + " " + f[5] + ") is " + IntegerToString(age) + " s old: not traded late.");
         else
            if(!NewTrades())
               Say("alert " + IntegerToString(id) + " (" + f[6] + " " + f[5] + "): not traded, new trades are switched off for this account on the dashboard.");
            else
               OpenTrade(f, k > 19 ? StringToDouble(f[19]) : 0);
        }
      else
         if(f[3] == "close")
            CloseRef(StringToInteger(f[4]), f[18]);
         else
            if(f[3] == "stop")
               StopRef(StringToInteger(f[4]), f[18], StringToDouble(f[14]), k > 19 ? StringToDouble(f[19]) : 0);
     }
  }

// New trades are placed: always, but for the switch on the website's dashboard (the VPS only).
bool NewTrades()
  {
#ifdef APX_HOSTED
   return(g_trading);
#else
   return(true);
#endif
  }

//+------------------------------------------------------------------+
//| The broker's name of a market                                    |
//+------------------------------------------------------------------+
void ParseMap()
  {
   ArrayResize(g_mapFrom, 0);
   ArrayResize(g_mapTo, 0);
   string m = SymbolMap;
   StringReplace(m, ";", ",");
   string pairs[];
   int n = StringSplit(m, ',', pairs);
   for(int i = 0; i < n; i++)
     {
      string kv[];
      if(StringSplit(pairs[i], '=', kv) != 2)
         continue;
      string a = kv[0], b = kv[1];
      StringTrimLeft(a);
      StringTrimRight(a);
      StringTrimLeft(b);
      StringTrimRight(b);
      if(a == "" || b == "")
         continue;
      int s = ArraySize(g_mapFrom);
      ArrayResize(g_mapFrom, s + 1);
      ArrayResize(g_mapTo, s + 1);
      g_mapFrom[s] = a;
      g_mapTo[s] = b;
     }
  }

string Aliases(const string site)
  {
   if(site == "NAS100")
      return("NAS100,USTEC,US100,NDX100,USTECH,NAS100.cash,NQ100,NSDQ100,US100.cash");
   if(site == "US30")
      return("US30,DJ30,WS30,US30.cash,DJI30,DOW30,USA30");
   if(site == "XAUUSD")
      return("XAUUSD,GOLD");
   if(site == "XAGUSD")
      return("XAGUSD,SILVER");
   if(site == "USOIL")
      return("USOIL,WTI,XTIUSD,USOUSD,USOIL.cash");
   return(site);
  }

bool Usable(const string name)
  {
   if(name == "")
      return(false);
   return(SymbolSelect(name, true) && SymbolInfoInteger(name, SYMBOL_TRADE_MODE) != SYMBOL_TRADE_MODE_DISABLED);
  }

// The broker's own ending after one of the names (EURUSDm, XAUUSD.r, US30.cash):
// at most 5 letters, starting with a sign or a small letter, so that another
// market (US300, EURUSDT) is never taken for it. The shortest one.
string WithEnding(string &names[], const int n)
  {
   string found = "";
   int total = SymbolsTotal(false);
   for(int j = 0; j < total; j++)
     {
      string s = SymbolName(j, false);
      for(int i = 0; i < n; i++)
        {
         int len = StringLen(names[i]);
         if(len == 0 || StringLen(s) <= len || StringLen(s) > len + 5 || StringFind(s, names[i]) != 0)
            continue;
         ushort c = StringGetCharacter(s, len);
         if((c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z'))
            continue;
         if((found == "" || StringLen(s) < StringLen(found)) && SymbolInfoInteger(s, SYMBOL_TRADE_MODE) == SYMBOL_TRADE_MODE_FULL)
            found = s;
        }
     }
   return(Usable(found) ? found : "");
  }

string BrokerSymbol(const string site)
  {
   for(int i = 0; i < ArraySize(g_cacheSite); i++)
      if(g_cacheSite[i] == site)
         return(g_cacheBroker[i]);
   string found = "";
   for(int i = 0; i < ArraySize(g_mapFrom) && found == ""; i++)
      if(g_mapFrom[i] == site && Usable(g_mapTo[i]))
         found = g_mapTo[i];
   if(found == "")
     {
      string names[];
      int n = StringSplit(Aliases(site), ',', names);
      for(int i = 0; i < n && found == ""; i++)
        {
         if(SymbolSuffix != "" && Usable(names[i] + SymbolSuffix))
            found = names[i] + SymbolSuffix;
         else
            if(Usable(names[i]))
               found = names[i];
        }
      if(found == "")
         found = WithEnding(names, n);
     }
   if(found != "")
     {
      int s = ArraySize(g_cacheSite);
      ArrayResize(g_cacheSite, s + 1);
      ArrayResize(g_cacheBroker, s + 1);
      g_cacheSite[s] = site;
      g_cacheBroker[s] = found;
     }
   return(found);
  }

//+------------------------------------------------------------------+
//| Opening and closing                                              |
//+------------------------------------------------------------------+
double GV(const string name, const double fallback)
  {
   return(GlobalVariableCheck(name) ? GlobalVariableGet(name) : fallback);
  }

double RoundToTick(const string sym, const double p)
  {
   double ts = SymbolInfoDouble(sym, SYMBOL_TRADE_TICK_SIZE);
   int digits = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
   if(ts > 0)
      return(NormalizeDouble(MathRound(p / ts) * ts, digits));
   return(NormalizeDouble(p, digits));
  }

// How the EA sizes a trade, in words (the Experts tab, at the start).
string SizeText()
  {
   if(SizeBy == APX_LOTS_FIXED)
      return("fixed, " + DoubleToString(FixedLots, 2) + " lots a trade");
   if(SizeBy == APX_LOTS_SITE)
      return("the same size as the website" + (LotMultiplier != 1.0 ? ", times " + DoubleToString(LotMultiplier, 2) : ""));
   if(SizeBy == APX_LOTS_MONEY)
      return("a fixed risk per trade, " + DoubleToString(RiskMoney, 2) + " " + AccountInfoString(ACCOUNT_CURRENCY)
             + " (at most " + DoubleToString(APX_RISK_MOST, 0) + " % of the equity), lost when the stop loss is hit");
   return("this MT5 account's own risk per trade, " + DoubleToString(RiskPercent, 2) + " % of its equity (now "
          + DoubleToString(AccountInfoDouble(ACCOUNT_EQUITY), 2) + " " + AccountInfoString(ACCOUNT_CURRENCY) + "), lost when the stop loss is hit");
  }

// The broker's lot steps: down to a whole step, at most its largest lot;
// 0 when that is below its smallest lot.
double StepLots(const string sym, const double wanted)
  {
   double step = SymbolInfoDouble(sym, SYMBOL_VOLUME_STEP);
   double mn = SymbolInfoDouble(sym, SYMBOL_VOLUME_MIN);
   double mx = SymbolInfoDouble(sym, SYMBOL_VOLUME_MAX);
   if(step <= 0)
      step = 0.01;
   double lots = MathFloor(wanted / step + 1e-9) * step;
   if(lots < mn - 1e-12)
      return(0);
   if(mx > 0 && lots > mx)
      lots = mx;
   int d = (int)MathCeil(-MathLog10(step) - 1e-9);
   if(d < 0)
      d = 0;
   return(NormalizeDouble(lots, d));
  }

// What one lot loses when the stop is hit, in this account's currency (0: not
// known). The broker's own calculation first: it is right for every market
// (gold, the indexes, a pair priced in another currency); else the tick's value.
double LossPerLot(const string sym, const bool buy, const double price, const double sl)
  {
   double profit = 0;
   if(OrderCalcProfit(buy ? ORDER_TYPE_BUY : ORDER_TYPE_SELL, sym, 1.0, price, sl, profit) && profit < 0)
      return(-profit);
   double tv = SymbolInfoDouble(sym, SYMBOL_TRADE_TICK_VALUE_LOSS);
   if(tv <= 0)
      tv = SymbolInfoDouble(sym, SYMBOL_TRADE_TICK_VALUE);
   double ts = SymbolInfoDouble(sym, SYMBOL_TRADE_TICK_SIZE);
   double dist = MathAbs(price - sl);
   if(tv <= 0 || ts <= 0 || dist <= 0)
      return(0);
   return(dist / ts * tv);
  }

// The lots of a trade (0: it cannot be placed). 'note': why not, or, sized by
// risk, what the trade risks (for the Experts tab).
double Lots(const string sym, const bool buy, const double units, const double siteLots, const double price, const double sl, string &note)
  {
   note = "";
   string smallest = "the size is below the broker's smallest lot (" + DoubleToString(SymbolInfoDouble(sym, SYMBOL_VOLUME_MIN), 2) + ")";
   if(SizeBy == APX_LOTS_FIXED)
     {
      double fixedSize = StepLots(sym, FixedLots);
      if(fixedSize <= 0)
         note = smallest;
      return(fixedSize);
     }
   if(SizeBy == APX_LOTS_SITE)
     {
      double cs = SymbolInfoDouble(sym, SYMBOL_TRADE_CONTRACT_SIZE);
      double siteSize = StepLots(sym, (units > 0 && cs > 0 ? units / cs : siteLots) * LotMultiplier);
      if(siteSize <= 0)
         note = smallest;
      return(siteSize);
     }
   // The risk per trade of THIS MT5 account, not the website's: RiskPercent of
   // its equity is what the trade loses at its stop, whatever the website's
   // paper account risks and whatever its balance is.
   string ccy = AccountInfoString(ACCOUNT_CURRENCY);
   double equity = AccountInfoDouble(ACCOUNT_EQUITY);
   if(sl <= 0)
     {
      note = "the alert has no stop loss, so the risk per trade cannot size it";
      return(0);
     }
   bool fixedRisk = (SizeBy == APX_LOTS_MONEY);
   if((fixedRisk ? RiskMoney : RiskPercent) <= 0 || equity <= 0)
     {
      note = (fixedRisk ? "RiskMoney is 0 or the account has no equity" : "RiskPercent is 0 or the account has no equity");
      return(0);
     }
   double perLot = LossPerLot(sym, buy, price, sl);
   if(perLot <= 0)
     {
      note = "the broker gives no value for a price move of " + sym + ", so the risk per trade cannot size it";
      return(0);
     }
   double money = fixedRisk ? MathMin(RiskMoney, equity * APX_RISK_MOST / 100.0) : equity * RiskPercent / 100.0;
   double lots = StepLots(sym, money / perLot);
   if(lots <= 0)
     {
      double mn = SymbolInfoDouble(sym, SYMBOL_VOLUME_MIN);
      note = "the risk per trade (" + DoubleToString(money, 2) + " " + ccy + ": " + DoubleToString(money / equity * 100.0, 2) + " % of " + DoubleToString(equity, 2)
             + ") is less than the broker's smallest lot loses at this stop (" + DoubleToString(mn, 2) + " lot: " + DoubleToString(mn * perLot, 2) + " " + ccy + ")";
      return(0);
     }
   // Never more than the free margin covers (the website's own rule): a
   // smaller trade, not one the broker refuses.
   bool cut = false;
   double margin = 0;
   double freeMargin = AccountInfoDouble(ACCOUNT_MARGIN_FREE);
   if(OrderCalcMargin(buy ? ORDER_TYPE_BUY : ORDER_TYPE_SELL, sym, lots, price, margin) && margin > 0 && margin > freeMargin * APX_MARGIN_SHARE)
     {
      lots = freeMargin > 0 ? StepLots(sym, lots * freeMargin * APX_MARGIN_SHARE / margin) : 0;
      cut = true;
      if(lots <= 0)
        {
         note = "the free margin (" + DoubleToString(freeMargin, 2) + " " + ccy + ") does not cover the broker's smallest lot";
         return(0);
        }
     }
   note = "risk " + DoubleToString(lots * perLot, 2) + " " + ccy + " at the stop: " + DoubleToString(lots * perLot / equity * 100.0, 2)
          + " % of this account's equity (" + DoubleToString(equity, 2) + ")" + (cut ? ", the size limited by the free margin" : "");
   return(lots);
  }

// Valid stops for a trade at the price now (0: none): a buy's stop below
// the bid and its target above it; a sell the other way round.
bool StopsValid(const string sym, const bool buy, const double sl, const double tp)
  {
   double point = SymbolInfoDouble(sym, SYMBOL_POINT);
   double gap = (double)SymbolInfoInteger(sym, SYMBOL_TRADE_STOPS_LEVEL) * point;
   double bid = SymbolInfoDouble(sym, SYMBOL_BID), ask = SymbolInfoDouble(sym, SYMBOL_ASK);
   if(buy)
      return((sl <= 0 || sl < bid - gap) && (tp <= 0 || tp > bid + gap));
   return((sl <= 0 || sl > ask + gap) && (tp <= 0 || tp < ask - gap));
  }

ulong PositionOf(const long ref)
  {
   string key = "APX_T_" + IntegerToString(ref);
   if(GlobalVariableCheck(key))
     {
      ulong ticket = (ulong)GlobalVariableGet(key);
      if(PositionSelectByTicket(ticket) && PositionGetInteger(POSITION_MAGIC) == MagicNumber)
         return(ticket);
     }
#ifdef APX_HOSTED
   // Opened before this terminal was made (another computer, a new VPS): known by its comment.
   ulong held = Held(ref);
   if(held > 0)
     {
      GlobalVariableSet(key, (double)held);
      return(held);
     }
#endif
   return(0);
  }

// An open position with the website's trade number in its comment; 0: none.
ulong Held(const long ref)
  {
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong ticket = PositionGetTicket(i);
      if(ticket > 0 && PositionGetInteger(POSITION_MAGIC) == MagicNumber && ref > 0 && RefIn(PositionGetString(POSITION_COMMENT)) == ref)
         return(ticket);
     }
   return(0);
  }

// The website's trade number in a position's comment ("Apex #12 M7A"); 0: none.
long RefIn(const string comment)
  {
   if(StringFind(comment, "Apex #") != 0)
      return(0);
   int end = StringFind(comment, " ", 6);
   return(StringToInteger(StringSubstr(comment, 6, end < 0 ? -1 : end - 6)));
  }

// Why the account's own limits (the website's Risk page) allow no new trade now, by the
// equity and the open trades of this moment, those placed by hand too; "" when they do.
string Limit()
  {
#ifdef APX_HOSTED
   double equity = AccountInfoDouble(ACCOUNT_EQUITY);
   if(g_halted || (g_belowFloor > 0 && equity <= g_belowFloor))
      return("this account is past its drawdown limit (resume it on the website's Risk page)");
   if(g_dayFloor > 0 && equity <= g_dayFloor)
      return("this account has reached its daily loss limit");
   if(g_most > 0 && PositionsTotal() >= g_most)
      return(IntegerToString(PositionsTotal()) + " trades are open on this account and " + IntegerToString(g_most) + " are allowed at once");
#endif
   return("");
  }

void OpenTrade(string &f[], const double bePct)
  {
   long   ref = StringToInteger(f[4]);
   string site = f[5];
   bool   buy = (f[6] == "buy");
   double siteLots = StringToDouble(f[7]);
   double units = StringToDouble(f[8]);
   double entry = StringToDouble(f[9]);
   double sl = StringToDouble(f[10]);
   double tp = StringToDouble(f[11]);
   double trailR = StringToDouble(f[14]);
   string model = f[15];
   ulong open = PositionOf(ref);
   if(open > 0)
     {
      // Placed already. Its rule is kept if it is not known here (opened on another computer).
      string o = IntegerToString((long)open);
      if(!GlobalVariableCheck("APX_R_" + o))
        {
         GlobalVariableSet("APX_FS_" + o, sl);
         GlobalVariableSet("APX_R_" + o, trailR);
         GlobalVariableSet("APX_P_" + o, bePct);
        }
      return;
     }
   string limit = Limit();
   if(limit != "")
     {
      Say(site + " " + (buy ? "buy" : "sell") + " (" + model + ", website #" + IntegerToString(ref) + "): not traded, " + limit + ".");
      return;
     }
   string sym = BrokerSymbol(site);
   if(sym == "")
     {
      Say(site + " is not on this broker: add it to SymbolMap (e.g. " + site + "=YourName) or set SymbolSuffix.");
      return;
     }
   double price = buy ? SymbolInfoDouble(sym, SYMBOL_ASK) : SymbolInfoDouble(sym, SYMBOL_BID);
   for(int i = 0; i < 25 && price <= 0; i++)
     {
      Sleep(200); // a market just added to the Market Watch gets its first price in a moment
      price = buy ? SymbolInfoDouble(sym, SYMBOL_ASK) : SymbolInfoDouble(sym, SYMBOL_BID);
     }
   if(price <= 0)
     {
      Say("no price for " + sym + ": not traded.");
      return;
     }
   double slP = sl, tpP = tp;
   if(StopsMode == APX_STOPS_DISTANCE || !StopsValid(sym, buy, sl, tp))
     {
      // The same distances from this fill (broker prices differ a little from the website's).
      slP = sl > 0 ? (buy ? price - (entry - sl) : price + (sl - entry)) : 0;
      tpP = tp > 0 ? (buy ? price + (tp - entry) : price - (entry - tp)) : 0;
     }
   if(slP > 0)
      slP = RoundToTick(sym, slP);
   if(tpP > 0)
      tpP = RoundToTick(sym, tpP);
   if(!StopsValid(sym, buy, slP, tpP))
     {
      Say(sym + " " + (buy ? "buy" : "sell") + ": the stop loss " + DoubleToString(slP, 5) + " or take profit " + DoubleToString(tpP, 5)
          + " is on the wrong side of the price now (" + DoubleToString(price, 5) + "): not traded.");
      return;
     }
   string sized = "";
   double lots = Lots(sym, buy, units, siteLots, price, slP, sized);
   if(lots <= 0)
     {
      Say(sym + " " + (buy ? "buy" : "sell") + " (" + model + ", website #" + IntegerToString(ref) + "): " + sized + ": not traded.");
      return;
     }
   string label = model;
   StringReplace(label, "SBT Model ", "M");
   string comment = StringSubstr("Apex #" + IntegerToString(ref) + " " + label, 0, 31);
   trade.SetTypeFillingBySymbol(sym);
   bool ok = false;
   int before = PositionsTotal();
   for(int attempt = 0; attempt < 3 && !ok; attempt++)
     {
      ok = buy ? trade.Buy(lots, sym, 0.0, slP, tpP, comment) : trade.Sell(lots, sym, 0.0, slP, tpP, comment);
      uint rc = trade.ResultRetcode();
      if(ok && (rc == TRADE_RETCODE_DONE || rc == TRADE_RETCODE_PLACED || rc == TRADE_RETCODE_DONE_PARTIAL))
         break;
      ok = false;
      if(rc != TRADE_RETCODE_REQUOTE && rc != TRADE_RETCODE_PRICE_CHANGED && rc != TRADE_RETCODE_PRICE_OFF && rc != TRADE_RETCODE_TIMEOUT && rc != TRADE_RETCODE_CONNECTION)
         break;
      Sleep(300);
      // No answer is not a no: the broker may have placed it all the same.
      ok = (Held(ref) > 0);
     }
   if(!ok)
     {
      Say(sym + " " + (buy ? "buy " : "sell ") + DoubleToString(lots, 2) + " failed: " + trade.ResultRetcodeDescription() + " (" + IntegerToString((long)trade.ResultRetcode()) + ").");
      return;
     }
   // The terminal lists it a moment after the broker's yes; the next trade of this second is counted after it.
   for(int i = 0; i < 20 && PositionsTotal() <= before; i++)
      Sleep(50);
   ulong ticket = trade.ResultOrder();
   if(ticket == 0 || !PositionSelectByTicket(ticket))
      ticket = Held(ref);
   if(ticket == 0)
      ticket = NewestPosition(sym);
   if(ticket > 0)
     {
      string t = IntegerToString((long)ticket);
      GlobalVariableSet("APX_T_" + IntegerToString(ref), (double)ticket);
      GlobalVariableSet("APX_FS_" + t, slP);
      GlobalVariableSet("APX_R_" + t, trailR);
      GlobalVariableSet("APX_P_" + t, bePct);
      if(PositionSelectByTicket(ticket))
         GlobalVariableSet("APX_B_" + t, PositionGetDouble(POSITION_PRICE_OPEN));
      GlobalVariablesFlush();
     }
   int digits = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
   Say("opened " + (buy ? "BUY " : "SELL ") + DoubleToString(lots, 2) + " " + sym + " (" + model + ", website #" + IntegerToString(ref) + ") SL " + DoubleToString(slP, digits)
       + " TP " + DoubleToString(tpP, digits) + (sized != "" ? "; " + sized : "") + ".");
  }

ulong NewestPosition(const string sym)
  {
   ulong best = 0;
   long bestTime = 0;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong t = PositionGetTicket(i);
      if(t == 0 || PositionGetInteger(POSITION_MAGIC) != MagicNumber || PositionGetString(POSITION_SYMBOL) != sym)
         continue;
      long when = PositionGetInteger(POSITION_TIME_MSC);
      if(when > bestTime)
        {
         bestTime = when;
         best = t;
        }
     }
   return(best);
  }

void Forget(const long ref, const ulong ticket)
  {
   string t = IntegerToString((long)ticket);
   GlobalVariableDel("APX_T_" + IntegerToString(ref));
   GlobalVariableDel("APX_FS_" + t);
   GlobalVariableDel("APX_R_" + t);
   GlobalVariableDel("APX_P_" + t);
   GlobalVariableDel("APX_B_" + t);
   GlobalVariableDel("APX_V_" + t);
   GlobalVariableDel("APX_M_" + t);
   GlobalVariableDel("APX_X_" + t);
  }

void CloseRef(const long ref, const string reason)
  {
   ulong ticket = PositionOf(ref);
   if(ticket == 0)
      return; // never placed, or closed already (its own stop or target)
   if(!CloseWithSite)
      return;
   if(trade.PositionClose(ticket))
     {
      Say("closed website #" + IntegerToString(ref) + " (" + reason + ").");
      Forget(ref, ticket);
     }
   else
     {
      GlobalVariableSet("APX_X_" + IntegerToString((long)ticket), (double)TimeLocal());
      Say("closing website #" + IntegerToString(ref) + " failed: " + trade.ResultRetcodeDescription() + ". Trying again every few seconds.");
     }
  }

//+------------------------------------------------------------------+
//| A stop set by hand on the website                                |
//+------------------------------------------------------------------+
// APX_M_<ticket>: 0 (or missing) the website's rule (ManagePositions), 1 the
// stop stays where it was put, 2 a trailing stop APX_R_ R behind the price.
void StopRef(const long ref, const string mode, const double r, const double bePct)
  {
   ulong ticket = PositionOf(ref);
   if(ticket == 0)
      return; // never placed, or closed already
   if(!FollowSiteStops)
      return;
   string t = IntegerToString((long)ticket);
   string sym = PositionGetString(POSITION_SYMBOL);
   bool   buy = ((ENUM_POSITION_TYPE)PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY);
   double open = PositionGetDouble(POSITION_PRICE_OPEN);
   double sl = PositionGetDouble(POSITION_SL);
   double first = GV("APX_FS_" + t, sl);
   double risk = MathAbs(open - first);
   double now = buy ? SymbolInfoDouble(sym, SYMBOL_BID) : SymbolInfoDouble(sym, SYMBOL_ASK);
   if(first <= 0 || risk <= 0 || now <= 0)
     {
      Say("the stop of website #" + IntegerToString(ref) + " could not be changed: no first stop or no price.");
      return;
     }
   if(mode == "auto")
     {
      GlobalVariableSet("APX_M_" + t, 0);
      GlobalVariableSet("APX_R_" + t, r);
      GlobalVariableSet("APX_P_" + t, bePct);
      GlobalVariableSet("APX_B_" + t, now); // from the price now
      Say(sym + " (website #" + IntegerToString(ref) + ") follows the website's rule for stops again.");
      return;
     }
   double next = 0;
   string what = "";
   if(mode == "sl")
     {
      next = first;
      what = "back to its first stop";
     }
   if(mode == "be")
     {
      next = open;
      what = "at break-even";
     }
   if(mode == "trail" && r > 0)
     {
      next = buy ? MathMax(sl, now - r * risk) : (sl > 0 ? MathMin(sl, now + r * risk) : now + r * risk);
      what = "trailing " + DoubleToString(r, 2) + "R behind the price";
     }
   if(next <= 0)
      return;
   if(buy ? next >= now : next <= now)
     {
      // This broker's price or fill differs from the website's: a stop there would close the trade at once.
      Say(sym + " (website #" + IntegerToString(ref) + "): the stop stays where it is, the price here is not past " + DoubleToString(next, (int)SymbolInfoInteger(sym, SYMBOL_DIGITS))
          + " yet (" + what + "). It still closes when the website closes it.");
      return;
     }
   GlobalVariableSet("APX_M_" + t, mode == "trail" ? 2 : 1);
   if(mode == "trail")
     {
      GlobalVariableSet("APX_R_" + t, r);
      GlobalVariableSet("APX_B_" + t, now);
     }
   GlobalVariableDel("APX_V_" + t);
   MoveStop(ticket, sym, buy, RoundToTick(sym, next), what);
  }

// The stop of a trade to 'next': at the broker, or (too near the price for the
// broker) kept by the EA, which closes the trade when the price reaches it.
void MoveStop(const ulong ticket, const string sym, const bool buy, const double next, const string what)
  {
   if(!PositionSelectByTicket(ticket))
      return;
   string t = IntegerToString((long)ticket);
   int    digits = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
   double point = SymbolInfoDouble(sym, SYMBOL_POINT);
   double sl = PositionGetDouble(POSITION_SL);
   double tp = PositionGetDouble(POSITION_TP);
   if(sl > 0 && MathAbs(next - sl) < point * 0.5)
      return; // there already
   long   stopsLevel = SymbolInfoInteger(sym, SYMBOL_TRADE_STOPS_LEVEL);
   long   freezeLevel = SymbolInfoInteger(sym, SYMBOL_TRADE_FREEZE_LEVEL);
   double gap = (double)(stopsLevel > freezeLevel ? stopsLevel : freezeLevel) * point;
   double bid = SymbolInfoDouble(sym, SYMBOL_BID), ask = SymbolInfoDouble(sym, SYMBOL_ASK);
   if(buy ? next > bid - gap : next < ask + gap)
     {
      GlobalVariableSet("APX_V_" + t, next);
      Say(sym + " stop " + DoubleToString(next, digits) + " (" + what + ") kept by the EA (too near the price for the broker).");
      return;
     }
   if(trade.PositionModify(ticket, next, tp))
     {
      GlobalVariableDel("APX_V_" + t);
      Say(sym + " stop moved to " + DoubleToString(next, digits) + " (" + what + ").");
     }
   else
      Say(sym + " stop to " + DoubleToString(next, digits) + " (" + what + ") failed: " + trade.ResultRetcodeDescription() + ".");
  }

//+------------------------------------------------------------------+
//| Break-even, the 1:1 lock and the trailing stop (the website's)   |
//+------------------------------------------------------------------+
void ManagePositions()
  {
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0 || PositionGetInteger(POSITION_MAGIC) != MagicNumber)
         continue;
      string sym = PositionGetString(POSITION_SYMBOL);
      bool   buy = ((ENUM_POSITION_TYPE)PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY);
      double open = PositionGetDouble(POSITION_PRICE_OPEN);
      double sl = PositionGetDouble(POSITION_SL);
      double tp = PositionGetDouble(POSITION_TP);
      string t = IntegerToString((long)ticket);
      // The website closed it and the broker did not take the close (a requote, the market shut): again.
      double tried = GV("APX_X_" + t, 0);
      if(tried > 0)
        {
         double since = (double)TimeLocal() - tried;
         if(since >= 0 && since < 5)
            continue;
         GlobalVariableSet("APX_X_" + t, (double)TimeLocal());
         if(trade.PositionClose(ticket))
           {
            GlobalVariableDel("APX_X_" + t);
            Say(sym + ": closed, as on the website.");
           }
         continue;
        }
      double first = GV("APX_FS_" + t, 0);
      if(first <= 0)
        {
         if(sl <= 0)
            continue;
         first = sl;
         GlobalVariableSet("APX_FS_" + t, first);
        }
      int    mode = (int)GV("APX_M_" + t, 0); // set by hand on the website (StopRef)
      if(mode == 0 && !ManageBreakEven)
         continue;
      double r = (mode == 0 && TrailROverride > 0) ? TrailROverride : GV("APX_R_" + t, 1.0);
      double part = (mode == 0) ? GV("APX_P_" + t, 0) : 0; // break-even: this % of the way to the target
      double risk = MathAbs(open - first);
      if(risk <= 0 || (r <= 0 && part <= 0 && mode != 1))
         continue;
      double bid = SymbolInfoDouble(sym, SYMBOL_BID), ask = SymbolInfoDouble(sym, SYMBOL_ASK);
      if(bid <= 0 || ask <= 0)
         continue;
      double point = SymbolInfoDouble(sym, SYMBOL_POINT);
      double best = GV("APX_B_" + t, open);
      double nb = buy ? MathMax(best, bid) : MathMin(best, ask);
      if(nb != best)
         GlobalVariableSet("APX_B_" + t, nb);
      best = nb;
      // A stop kept by the EA (the broker could not take it yet) that the price has reached: close now.
      double virt = GV("APX_V_" + t, 0);
      if(virt > 0 && (buy ? bid <= virt : ask >= virt))
        {
         if(trade.PositionClose(ticket))
           {
            Say(sym + " closed at its stop " + DoubleToString(virt, (int)SymbolInfoInteger(sym, SYMBOL_DIGITS)) + " (kept by the EA).");
            GlobalVariableDel("APX_V_" + t);
           }
         continue;
        }
      if(mode == 1)
         continue; // it stays where the website put it
      if(mode == 2)
        {
         double follow = RoundToTick(sym, buy ? best - r * risk : best + r * risk);
         if(virt > 0 ? (buy ? follow > virt : follow < virt) : (buy ? (sl <= 0 || follow > sl + point * 0.5) : (sl <= 0 || follow < sl - point * 0.5)))
            MoveStop(ticket, sym, buy, follow, "trailing " + DoubleToString(r, 2) + "R behind the price");
         continue;
        }
      double next = 0;
      string what = "";
      // Break-even: the price now is that share of the way to the target (or further).
      double way = buy ? tp - open : open - tp;
      if(part > 0 && tp > 0 && way > 0 && (buy ? bid - open : open - ask) >= part / 100.0 * way - point * 0.5)
        {
         next = open;
         what = "to the entry, break-even at " + DoubleToString(part, 0) + " % of the way to the target";
        }
      double gain = buy ? best - open : open - best;
      if(r > 0 && gain >= r * risk - point * 0.5)
        {
         // At r R: the stop to +r R (the full 1:1 at r = 1), then r R behind the best price, never back.
         double lock = buy ? open + r * risk : open - r * risk;
         double behind = buy ? best - r * risk : best + r * risk;
         next = buy ? MathMax(lock, behind) : MathMin(lock, behind);
         what = "";
        }
      if(next <= 0)
         continue;
      next = RoundToTick(sym, next);
      if(virt > 0)
         next = buy ? MathMax(next, virt) : MathMin(next, virt);
      bool better = buy ? (sl <= 0 || next > sl + point * 0.5) : (sl <= 0 || next < sl - point * 0.5);
      if(!better)
         continue;
      long stopsLevel = SymbolInfoInteger(sym, SYMBOL_TRADE_STOPS_LEVEL);
      long freezeLevel = SymbolInfoInteger(sym, SYMBOL_TRADE_FREEZE_LEVEL);
      double gap = (double)(stopsLevel > freezeLevel ? stopsLevel : freezeLevel) * point;
      if(buy ? next > bid - gap : next < ask + gap)
        {
         // Too near the price for the broker: the EA keeps it and closes the trade there.
         if(virt <= 0 || (buy ? next > virt : next < virt))
           {
            GlobalVariableSet("APX_V_" + t, next);
            Say(sym + " stop " + DoubleToString(next, (int)SymbolInfoInteger(sym, SYMBOL_DIGITS)) + " kept by the EA (too near the price for the broker).");
           }
         continue;
        }
      if(trade.PositionModify(ticket, next, tp))
        {
         GlobalVariableDel("APX_V_" + t);
         if(what == "")
            what = "+" + DoubleToString((buy ? next - open : open - next) / risk, 2) + "R locked";
         Say(sym + " stop moved to " + DoubleToString(next, (int)SymbolInfoInteger(sym, SYMBOL_DIGITS)) + " (" + what + ").");
        }
     }
  }

// Global variables of trades that are no longer open.
void Cleanup()
  {
   for(int i = GlobalVariablesTotal() - 1; i >= 0; i--)
     {
      string name = GlobalVariableName(i);
      if(StringFind(name, "APX_FS_") == 0)
        {
         ulong ticket = (ulong)StringToInteger(StringSubstr(name, 7));
         if(!PositionSelectByTicket(ticket))
           {
            string t = StringSubstr(name, 7);
            GlobalVariableDel("APX_FS_" + t);
            GlobalVariableDel("APX_R_" + t);
            GlobalVariableDel("APX_P_" + t);
            GlobalVariableDel("APX_B_" + t);
            GlobalVariableDel("APX_V_" + t);
            GlobalVariableDel("APX_M_" + t);
            GlobalVariableDel("APX_X_" + t);
           }
        }
      else
         if(StringFind(name, "APX_T_") == 0)
           {
            ulong ticket = (ulong)GlobalVariableGet(name);
            if(!PositionSelectByTicket(ticket))
               GlobalVariableDel(name);
           }
     }
  }
//+------------------------------------------------------------------+
