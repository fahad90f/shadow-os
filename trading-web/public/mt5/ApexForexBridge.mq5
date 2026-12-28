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
// every trade, what it risks. The two other choices: the same size as the
// website (its units over the broker's contract size, times LotMultiplier),
// or fixed lots.
// Try it on a demo account first.
#property copyright "Apex Forex Trading"
#property version   "1.03"
#property description "Places the trades of an Apex Forex Trading account on MT5, sized by this MT5 account's own risk per trade, with the 1:1 lock and the trailing stop."

#include <Trade\Trade.mqh>

enum ENUM_APX_LOTS
  {
   APX_LOTS_SITE = 0,    // Same size as the website (units / contract size)
   APX_LOTS_RISK = 1,    // Risk per trade of this MT5 account (RiskPercent, from the stop loss)
   APX_LOTS_FIXED = 2    // Fixed lots
  };

// The share of the free margin a trade sized by risk may use.
#define APX_MARGIN_SHARE 0.95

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

//+------------------------------------------------------------------+
int OnInit()
  {
   if(StringLen(AlertKey) < 20)
     {
      Alert("Apex bridge: paste your bridge key into AlertKey (website: Alerts -> Make a bridge key).");
      return(INIT_PARAMETERS_INCORRECT);
     }
   trade.SetExpertMagicNumber((ulong)MagicNumber);
   trade.SetDeviationInPoints((ulong)(MaxSlippagePoints > 0 ? MaxSlippagePoints : 0));
   trade.SetAsyncMode(false);
   g_lastKey = "APX_LAST_" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + "_" + StringSubstr(AlertKey, StringLen(AlertKey) - 6);
   g_last = GlobalVariableCheck(g_lastKey) ? (long)GlobalVariableGet(g_lastKey) : -1;
   ParseMap();
   int every = PollSeconds > 0 ? PollSeconds : 1;
   EventSetTimer(every);
   Print("Apex bridge: started, reading ", SiteUrl, " every ", every, " s; last alert handled: ", g_last);
   Print("Apex bridge: position size: ", SizeText(), ".");
   if(SizeBy == APX_LOTS_RISK && RiskPercent <= 0)
      Print("Apex bridge: RiskPercent is 0: no trade can be sized. Set the risk per trade (for example 1 for 1 %).");
   if(!TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) || !MQLInfoInteger(MQL_TRADE_ALLOWED))
      Print("Apex bridge: algorithmic trading is off: turn on Algo Trading (and allow it in the EA's settings).");
   return(INIT_SUCCEEDED);
  }

void OnDeinit(const int reason)
  {
   EventKillTimer();
  }

void OnTimer()
  {
   Poll();
   ManagePositions();
   if(TimeCurrent() - g_lastCleanup > 600)
     {
      Cleanup();
      g_lastCleanup = TimeCurrent();
     }
  }

void OnTick()
  {
   ManagePositions();
  }

//+------------------------------------------------------------------+
//| Reading the alerts                                               |
//+------------------------------------------------------------------+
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

void SaveLast(const long id)
  {
   g_last = id;
   GlobalVariableSet(g_lastKey, (double)id);
  }

void Poll()
  {
   string url = BaseUrl() + "/api/mt5?key=" + UrlEncode(AlertKey) + "&after=" + IntegerToString(g_last)
                + "&acct=" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + "&server=" + UrlEncode(AccountInfoString(ACCOUNT_SERVER)) + "&ver=1.03";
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
            Print("Apex bridge: MT5 does not allow this address. Tools -> Options -> Expert Advisors -> Allow WebRequest for listed URL: add the website's address.");
         else
            Print("Apex bridge: the website could not be reached (error ", err, "). Trying again.");
         g_lastError = TimeCurrent();
        }
      return;
     }
   string text = CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8);
   string lines[];
   int n = StringSplit(text, '\n', lines);
   if(n <= 0)
      return;
   string head[];
   string first = lines[0];
   StringTrimRight(first);
   int h = StringSplit(first, '|', head);
   if(code != 200 || h < 3 || head[0] != "OK")
     {
      if(TimeCurrent() - g_lastError > 60)
        {
         Print("Apex bridge: the website answered ", code, ": ", first);
         g_lastError = TimeCurrent();
        }
      return;
     }
   long last = StringToInteger(head[1]);
   long serverNow = StringToInteger(head[2]);
   // The first call, or the website's alerts started again: from the newest one on.
   if(g_last < 0 || last < g_last)
     {
      SaveLast(last);
      Print("Apex bridge: connected. Waiting for new alerts (newest: ", last, ").");
      return;
     }
   if(!TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) || !MQLInfoInteger(MQL_TRADE_ALLOWED))
     {
      if(TimeCurrent() - g_lastError > 60 && n > 1 && StringLen(lines[1]) > 2)
        {
         Print("Apex bridge: new alerts wait: algorithmic trading is off.");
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
      long age = (serverNow - at) / 1000;
      if(f[3] == "open")
        {
         if(age > MaxAlertAgeSec)
            Print("Apex bridge: alert ", id, " (", f[6], " ", f[5], ") is ", age, " s old: not traded late.");
         else
            OpenTrade(f);
        }
      else
         if(f[3] == "close")
            CloseRef(StringToInteger(f[4]), f[18]);
         else
            if(f[3] == "stop")
               StopRef(StringToInteger(f[4]), f[18], StringToDouble(f[14]));
      SaveLast(id);
     }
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
   return(SymbolSelect(name, true));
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
   if(RiskPercent <= 0 || equity <= 0)
     {
      note = "RiskPercent is 0 or the account has no equity";
      return(0);
     }
   double perLot = LossPerLot(sym, buy, price, sl);
   if(perLot <= 0)
     {
      note = "the broker gives no value for a price move of " + sym + ", so the risk per trade cannot size it";
      return(0);
     }
   double money = equity * RiskPercent / 100.0;
   double lots = StepLots(sym, money / perLot);
   if(lots <= 0)
     {
      double mn = SymbolInfoDouble(sym, SYMBOL_VOLUME_MIN);
      note = "the risk per trade (" + DoubleToString(money, 2) + " " + ccy + ": " + DoubleToString(RiskPercent, 2) + " % of " + DoubleToString(equity, 2)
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
   if(!GlobalVariableCheck(key))
      return(0);
   ulong ticket = (ulong)GlobalVariableGet(key);
   if(PositionSelectByTicket(ticket) && PositionGetInteger(POSITION_MAGIC) == MagicNumber)
      return(ticket);
   return(0);
  }

void OpenTrade(string &f[])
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
   if(PositionOf(ref) > 0)
      return; // placed already
   string sym = BrokerSymbol(site);
   if(sym == "")
     {
      Print("Apex bridge: ", site, " is not on this broker: add it to SymbolMap (e.g. ", site, "=YourName) or set SymbolSuffix.");
      return;
     }
   double price = buy ? SymbolInfoDouble(sym, SYMBOL_ASK) : SymbolInfoDouble(sym, SYMBOL_BID);
   if(price <= 0)
     {
      Print("Apex bridge: no price for ", sym, ": not traded.");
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
      Print("Apex bridge: ", sym, " ", (buy ? "buy" : "sell"), ": the stop loss ", DoubleToString(slP, 5), " or take profit ", DoubleToString(tpP, 5),
            " is on the wrong side of the price now (", DoubleToString(price, 5), "): not traded.");
      return;
     }
   string sized = "";
   double lots = Lots(sym, buy, units, siteLots, price, slP, sized);
   if(lots <= 0)
     {
      Print("Apex bridge: ", sym, " ", (buy ? "buy" : "sell"), " (", model, ", website #", ref, "): ", sized, ": not traded.");
      return;
     }
   string label = model;
   StringReplace(label, "SBT Model ", "M");
   string comment = StringSubstr("Apex #" + IntegerToString(ref) + " " + label, 0, 31);
   trade.SetTypeFillingBySymbol(sym);
   bool ok = false;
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
     }
   if(!ok)
     {
      Print("Apex bridge: ", sym, " ", (buy ? "buy " : "sell "), DoubleToString(lots, 2), " failed: ", trade.ResultRetcodeDescription(), " (", trade.ResultRetcode(), ").");
      return;
     }
   ulong ticket = trade.ResultOrder();
   if(!PositionSelectByTicket(ticket))
      ticket = NewestPosition(sym);
   if(ticket > 0)
     {
      string t = IntegerToString((long)ticket);
      GlobalVariableSet("APX_T_" + IntegerToString(ref), (double)ticket);
      GlobalVariableSet("APX_FS_" + t, slP);
      GlobalVariableSet("APX_R_" + t, trailR);
      if(PositionSelectByTicket(ticket))
         GlobalVariableSet("APX_B_" + t, PositionGetDouble(POSITION_PRICE_OPEN));
     }
   Print("Apex bridge: opened ", (buy ? "BUY " : "SELL "), DoubleToString(lots, 2), " ", sym, " (", model, ", website #", ref, ") SL ", DoubleToString(slP, 5),
         " TP ", DoubleToString(tpP, 5), (sized != "" ? "; " + sized : ""), ".");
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
   GlobalVariableDel("APX_B_" + t);
   GlobalVariableDel("APX_V_" + t);
   GlobalVariableDel("APX_M_" + t);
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
      Print("Apex bridge: closed website #", ref, " (", reason, ").");
      Forget(ref, ticket);
     }
   else
      Print("Apex bridge: closing website #", ref, " failed: ", trade.ResultRetcodeDescription(), ".");
  }

//+------------------------------------------------------------------+
//| A stop set by hand on the website                                |
//+------------------------------------------------------------------+
// APX_M_<ticket>: 0 (or missing) the website's rule (ManagePositions), 1 the
// stop stays where it was put, 2 a trailing stop APX_R_ R behind the price.
void StopRef(const long ref, const string mode, const double r)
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
      Print("Apex bridge: the stop of website #", ref, " could not be changed: no first stop or no price.");
      return;
     }
   if(mode == "auto")
     {
      GlobalVariableSet("APX_M_" + t, 0);
      GlobalVariableSet("APX_R_" + t, r);
      GlobalVariableSet("APX_B_" + t, now); // from the price now
      Print("Apex bridge: ", sym, " (website #", ref, ") follows the website's rule for stops again.");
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
      Print("Apex bridge: ", sym, " (website #", ref, "): the stop stays where it is, the price here is not past ", DoubleToString(next, (int)SymbolInfoInteger(sym, SYMBOL_DIGITS)),
            " yet (", what, "). It still closes when the website closes it.");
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
      Print("Apex bridge: ", sym, " stop ", DoubleToString(next, digits), " (", what, ") kept by the EA (too near the price for the broker).");
      return;
     }
   if(trade.PositionModify(ticket, next, tp))
     {
      GlobalVariableDel("APX_V_" + t);
      Print("Apex bridge: ", sym, " stop moved to ", DoubleToString(next, digits), " (", what, ").");
     }
   else
      Print("Apex bridge: ", sym, " stop to ", DoubleToString(next, digits), " (", what, ") failed: ", trade.ResultRetcodeDescription(), ".");
  }

//+------------------------------------------------------------------+
//| The 1:1 lock and the trailing stop (the website's rule)          |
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
      double risk = MathAbs(open - first);
      if(risk <= 0 || (r <= 0 && mode != 1))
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
            Print("Apex bridge: ", sym, " closed at its stop ", DoubleToString(virt, (int)SymbolInfoInteger(sym, SYMBOL_DIGITS)), " (kept by the EA).");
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
      double gain = buy ? best - open : open - best;
      if(gain < r * risk - point * 0.5)
         continue;
      // At r R: the stop to +r R (the full 1:1 at r = 1), then r R behind the best price, never back.
      double lock = buy ? open + r * risk : open - r * risk;
      double behind = buy ? best - r * risk : best + r * risk;
      double next = RoundToTick(sym, buy ? MathMax(lock, behind) : MathMin(lock, behind));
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
            Print("Apex bridge: ", sym, " trailing stop ", DoubleToString(next, (int)SymbolInfoInteger(sym, SYMBOL_DIGITS)), " kept by the EA (too near the price for the broker).");
           }
         continue;
        }
      if(trade.PositionModify(ticket, next, tp))
        {
         GlobalVariableDel("APX_V_" + t);
         Print("Apex bridge: ", sym, " stop moved to ", DoubleToString(next, (int)SymbolInfoInteger(sym, SYMBOL_DIGITS)),
               " (+", DoubleToString((buy ? next - open : open - next) / risk, 2), "R locked).");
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
            GlobalVariableDel("APX_B_" + t);
            GlobalVariableDel("APX_V_" + t);
            GlobalVariableDel("APX_M_" + t);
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
