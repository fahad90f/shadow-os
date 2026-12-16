//+------------------------------------------------------------------+
//|                                                         News.mqh |
//|  No new trades around economic news                               |
//+------------------------------------------------------------------+
// SPDX-License-Identifier: GPL-3.0-or-later
//
// A port of the website's lib/news.ts. From an hour before a medium or high
// impact release to an hour after it (both times and the impact are
// settings), no trade is opened on a market the release concerns: a currency
// pair by its two currencies; gold, silver, the indexes and oil by the
// dollar; a release for "All" currencies (an OPEC meeting) concerns every
// market. An entry that comes in such a window is recorded as not traded and
// never bought later; positions already open are left alone.
//
// The releases come from the same public weekly calendar the website reads
// (Forex Factory's JSON, nfs.faireconomy.media), at most once an hour; when
// it cannot be read, the copy read before is used. Optionally the MT5
// terminal's own economic calendar is used instead (ApexForexBot.mq5).
#ifndef APEX_FOREX_NEWS_MQH
#define APEX_FOREX_NEWS_MQH

#include "Trail.mqh"

struct AfbNewsEvent
  {
   long              time;     // epoch ms, UTC
   string            currency; // "USD", "EUR" ... or "All"
   bool              high;     // high impact (else medium)
   string            title;
                     AfbNewsEvent() { time = 0; currency = ""; high = false; title = ""; }
   void              operator=(const AfbNewsEvent &o) { time = o.time; currency = o.currency; high = o.high; title = o.title; }
  };

struct AfbNewsRules
  {
   bool              enabled;
   int               beforeMinutes; // no new trade from this long before a release
   int               afterMinutes;  // until this long after it
   bool              highOnly;      // false: medium and high impact news; true: high impact only
                     AfbNewsRules() { enabled = true; beforeMinutes = 60; afterMinutes = 60; highOnly = false; }
  };

// ---- reading the calendar's JSON ---------------------------------------------------

bool AfbIsSpace(const int ch) { return ch == ' ' || ch == '\t' || ch == '\n' || ch == '\r' || ch == 0x0B || ch == 0x0C || ch == 0xA0 || ch == 0xFEFF || ch == 0x2028 || ch == 0x2029 || (ch >= 0x2000 && ch <= 0x200A) || ch == 0x3000 || ch == 0x1680 || ch == 0x202F || ch == 0x205F; }

void AfbJsonSkipSpace(const string &s, int &pos)
  {
   int n = StringLen(s);
   while(pos < n && AfbIsSpace(StringGetCharacter(s, pos)))
      pos++;
  }

int AfbHexDigit(const int ch)
  {
   if(ch >= '0' && ch <= '9') return ch - '0';
   if(ch >= 'a' && ch <= 'f') return ch - 'a' + 10;
   if(ch >= 'A' && ch <= 'F') return ch - 'A' + 10;
   return -1;
  }

// A JSON string at 'pos' (on its opening quote); false when it is not one.
bool AfbJsonString(const string &s, int &pos, string &out)
  {
   int n = StringLen(s);
   out = "";
   if(pos >= n || StringGetCharacter(s, pos) != '"')
      return false;
   pos++;
   int from = pos;
   while(pos < n)
     {
      int ch = StringGetCharacter(s, pos);
      if(ch == '"')
        {
         out += StringSubstr(s, from, pos - from);
         pos++;
         return true;
        }
      if(ch != '\\')
        {
         pos++;
         continue;
        }
      out += StringSubstr(s, from, pos - from);
      if(pos + 1 >= n)
         return false;
      int e = StringGetCharacter(s, pos + 1);
      pos += 2;
      if(e == 'u')
        {
         if(pos + 4 > n)
            return false;
         int code = 0;
         for(int i = 0; i < 4; i++)
           {
            int d = AfbHexDigit(StringGetCharacter(s, pos + i));
            if(d < 0)
               return false;
            code = code * 16 + d;
           }
         pos += 4;
         out += ShortToString((ushort)code);
        }
      else if(e == 'n') out += "\n";
      else if(e == 't') out += "\t";
      else if(e == 'r') out += "\r";
      else if(e == 'b') out += ShortToString(8);
      else if(e == 'f') out += ShortToString(12);
      else out += ShortToString((ushort)e); // \" \\ \/
      from = pos;
     }
   return false;
  }

// Any JSON value at 'pos'; 'text' is what JavaScript's String() of it gives
// for a string, number or true/false ("" for null, objects and arrays).
bool AfbJsonValue(const string &s, int &pos, string &text, int depth)
  {
   int n = StringLen(s);
   text = "";
   AfbJsonSkipSpace(s, pos);
   if(pos >= n || depth > 32)
      return false;
   int ch = StringGetCharacter(s, pos);
   if(ch == '"')
      return AfbJsonString(s, pos, text);
   if(ch == '{' || ch == '[')
     {
      int close = ch == '{' ? '}' : ']';
      pos++;
      AfbJsonSkipSpace(s, pos);
      if(pos < n && StringGetCharacter(s, pos) == close)
        {
         pos++;
         return true;
        }
      while(pos < n)
        {
         string ignored;
         if(ch == '{')
           {
            AfbJsonSkipSpace(s, pos);
            if(!AfbJsonString(s, pos, ignored))
               return false;
            AfbJsonSkipSpace(s, pos);
            if(pos >= n || StringGetCharacter(s, pos) != ':')
               return false;
            pos++;
           }
         if(!AfbJsonValue(s, pos, ignored, depth + 1))
            return false;
         AfbJsonSkipSpace(s, pos);
         if(pos >= n)
            return false;
         int sep = StringGetCharacter(s, pos);
         pos++;
         if(sep == close)
            return true;
         if(sep != ',')
            return false;
        }
      return false;
     }
   // A number, true, false or null.
   int from = pos;
   while(pos < n)
     {
      int c = StringGetCharacter(s, pos);
      if(c == ',' || c == '}' || c == ']' || AfbIsSpace(c))
         break;
      pos++;
     }
   string word = StringSubstr(s, from, pos - from);
   if(word == "")
      return false;
   text = word == "null" ? "" : word;
   return true;
  }

// The whitespace runs of 'text' as one space, trimmed (JavaScript's
// replace(/\s+/g, " ").trim()).
string AfbSquash(const string text)
  {
   string out = "";
   bool space = false;
   int n = StringLen(text);
   for(int i = 0; i < n; i++)
     {
      int ch = StringGetCharacter(text, i);
      if(AfbIsSpace(ch))
        {
         space = true;
         continue;
        }
      if(space && out != "")
         out += " ";
      space = false;
      out += ShortToString((ushort)ch);
     }
   return out;
  }

// Days since 1970-01-01 of a date of the proleptic Gregorian calendar.
long AfbDaysFromCivil(int y, const int m, const int d)
  {
   y -= m <= 2 ? 1 : 0;
   long era = (y >= 0 ? y : y - 399) / 400;
   long yoe = y - era * 400;
   long doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
   long doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
   return era * 146097 + doe - 719468;
  }

int AfbDigits(const string &s, const int from, const int count)
  {
   if(from + count > StringLen(s))
      return -1;
   int v = 0;
   for(int i = 0; i < count; i++)
     {
      int ch = StringGetCharacter(s, from + i);
      if(ch < '0' || ch > '9')
         return -1;
      v = v * 10 + (ch - '0');
     }
   return v;
  }

// An ISO 8601 time as the calendar writes it ("2025-12-15T08:30:00-05:00"),
// in epoch ms; -1 when it is not one. A time without an offset is UTC.
long AfbIsoToMs(const string text)
  {
   string s = AfbSquash(text);
   int n = StringLen(s);
   int y = AfbDigits(s, 0, 4), mo = AfbDigits(s, 5, 2), d = AfbDigits(s, 8, 2);
   if(y < 0 || mo < 1 || mo > 12 || d < 1 || d > 31 || StringGetCharacter(s, 4) != '-' || StringGetCharacter(s, 7) != '-')
      return -1;
   int hh = 0, mm = 0, ss = 0, ms = 0;
   int pos = 10;
   if(pos < n)
     {
      int t = StringGetCharacter(s, pos);
      if(t != 'T' && t != 't' && t != ' ')
         return -1;
      hh = AfbDigits(s, pos + 1, 2);
      mm = AfbDigits(s, pos + 4, 2);
      if(hh < 0 || mm < 0 || StringGetCharacter(s, pos + 3) != ':' || hh > 24 || mm > 59)
         return -1;
      pos += 6;
      if(pos < n && StringGetCharacter(s, pos) == ':')
        {
         ss = AfbDigits(s, pos + 1, 2);
         if(ss < 0 || ss > 59)
            return -1;
         pos += 3;
         if(pos < n && StringGetCharacter(s, pos) == '.')
           {
            pos++;
            int digits = 0;
            while(pos < n && StringGetCharacter(s, pos) >= '0' && StringGetCharacter(s, pos) <= '9')
              {
               if(digits < 3)
                  ms = ms * 10 + (StringGetCharacter(s, pos) - '0');
               digits++;
               pos++;
              }
            if(digits == 0)
               return -1;
            while(digits < 3)
              {
               ms *= 10;
               digits++;
              }
           }
        }
     }
   long offset = 0;
   if(pos < n)
     {
      int z = StringGetCharacter(s, pos);
      if(z == 'Z' || z == 'z')
         pos++;
      else if(z == '+' || z == '-')
        {
         int oh = AfbDigits(s, pos + 1, 2), om = AfbDigits(s, pos + 4, 2);
         if(oh < 0 || om < 0 || StringGetCharacter(s, pos + 3) != ':')
            return -1;
         offset = (long)(oh * 60 + om) * 60000;
         if(z == '-')
            offset = -offset;
         pos += 6;
        }
      if(pos != n)
         return -1;
     }
   long days = AfbDaysFromCivil(y, mo, d);
   return days * 86400000 + (long)hh * 3600000 + (long)mm * 60000 + (long)ss * 1000 + ms - offset;
  }

bool AfbIsLetters3(const string s)
  {
   if(StringLen(s) != 3)
      return false;
   for(int i = 0; i < 3; i++)
     {
      int ch = StringGetCharacter(s, i);
      if(!((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z')))
         return false;
     }
   return true;
  }

string AfbLower(const string s)
  {
   string out = s;
   StringToLower(out);
   return out;
  }

string AfbUpper(const string s)
  {
   string out = s;
   StringToUpper(out);
   return out;
  }

// The calendar's answer as the medium and high impact releases, in time
// order; false when it is not a calendar (an error page, another format).
bool AfbParseCalendar(const string &json, AfbNewsEvent &events[])
  {
   ArrayResize(events, 0);
   int pos = 0;
   int n = StringLen(json);
   AfbJsonSkipSpace(json, pos);
   if(pos >= n || StringGetCharacter(json, pos) != '[')
      return false;
   pos++;
   AfbJsonSkipSpace(json, pos);
   if(pos < n && StringGetCharacter(json, pos) == ']')
      return true;
   while(pos < n)
     {
      AfbJsonSkipSpace(json, pos);
      if(pos >= n || StringGetCharacter(json, pos) != '{')
         return false; // a row that is not an object: not a calendar
      pos++;
      string title = "", country = "", date = "", impact = "";
      AfbJsonSkipSpace(json, pos);
      if(pos < n && StringGetCharacter(json, pos) == '}')
         pos++;
      else
         while(true)
           {
            string key, value;
            AfbJsonSkipSpace(json, pos);
            if(!AfbJsonString(json, pos, key))
               return false;
            AfbJsonSkipSpace(json, pos);
            if(pos >= n || StringGetCharacter(json, pos) != ':')
               return false;
            pos++;
            if(!AfbJsonValue(json, pos, value, 1))
               return false;
            if(key == "title") title = value;
            else if(key == "country") country = value;
            else if(key == "date") date = value;
            else if(key == "impact") impact = value;
            AfbJsonSkipSpace(json, pos);
            if(pos >= n)
               return false;
            int sep = StringGetCharacter(json, pos);
            pos++;
            if(sep == '}')
               break;
            if(sep != ',')
               return false;
           }
      string level = AfbLower(impact);
      long time = AfbIsoToMs(date);
      string currency = AfbSquash(country);
      if((level == "high" || level == "medium") && time >= 0 && AfbIsLetters3(currency))
        {
         int m = ArraySize(events);
         ArrayResize(events, m + 1, 64);
         events[m].time = time;
         events[m].high = level == "high";
         events[m].currency = AfbLower(currency) == "all" ? "All" : AfbUpper(currency);
         string t = AfbSquash(title);
         if(StringLen(t) > 120)
            t = StringSubstr(t, 0, 120);
         events[m].title = t == "" ? "News" : t;
        }
      AfbJsonSkipSpace(json, pos);
      if(pos >= n)
         return false;
      int next = StringGetCharacter(json, pos);
      pos++;
      if(next == ']')
         break;
      if(next != ',')
         return false;
     }
   // In time order, stable (the website's Array.sort).
   int total = ArraySize(events);
   for(int i = 1; i < total; i++)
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
   return true;
  }

// ---- which releases hold a trade back ------------------------------------------------

// The currencies whose news concerns a market ('symbol': the website's name,
// such as "EURUSD", "XAUUSD", "NAS100").
void AfbCurrenciesOf(const string symbol, string &out[])
  {
   ArrayResize(out, 0);
   int n = StringLen(symbol);
   if(symbol == "NAS100" || symbol == "US30" || symbol == "USOIL")
     {
      ArrayResize(out, 1);
      out[0] = "USD";
      return;
     }
   // Gold and silver move with the dollar; priced in another currency (XAU/GBP), its news counts too.
   if(StringFind(symbol, "XAU") == 0 || StringFind(symbol, "XAG") == 0 || StringFind(symbol, "PAXG") == 0)
     {
      bool usd = n >= 3 && StringSubstr(symbol, n - 3) == "USD";
      ArrayResize(out, usd ? 1 : 2);
      out[0] = "USD";
      if(!usd)
         out[1] = StringSubstr(symbol, n - 3);
      return;
     }
   if(n == 6)
     {
      ArrayResize(out, 2);
      out[0] = StringSubstr(symbol, 0, 3);
      out[1] = StringSubstr(symbol, 3);
      return;
     }
   ArrayResize(out, 1);
   out[0] = "USD";
  }

bool AfbConcerns(const AfbNewsEvent &e, const string symbol, const AfbNewsRules &rules)
  {
   if(!(!rules.highOnly || e.high))
      return false;
   if(e.currency == "All")
      return true;
   string list[];
   AfbCurrenciesOf(symbol, list);
   for(int i = 0; i < ArraySize(list); i++)
      if(list[i] == e.currency)
         return true;
   return false;
  }

long AfbAbsLong(const long x) { return x < 0 ? -x : x; }

// The release that holds a trade on this market back now: the nearest one
// whose window (before it and after it) the time is in; -1: none.
int AfbNewsNear(const AfbNewsEvent &events[], const string symbol, const AfbNewsRules &rules, const long now)
  {
   if(!rules.enabled)
      return -1;
   int nearest = -1;
   for(int i = 0; i < ArraySize(events); i++)
     {
      if(!AfbConcerns(events[i], symbol, rules))
         continue;
      if(now < events[i].time - (long)rules.beforeMinutes * 60000 || now > events[i].time + (long)rules.afterMinutes * 60000)
         continue;
      if(nearest < 0 || AfbAbsLong(events[i].time - now) < AfbAbsLong(events[nearest].time - now))
         nearest = i;
     }
   return nearest;
  }

// When the hold on this market ends: windows that follow on one another count
// as one. 0: no trade is held back now.
long AfbHeldUntil(const AfbNewsEvent &events[], const string symbol, const AfbNewsRules &rules, const long now)
  {
   if(!rules.enabled)
      return 0;
   long until = 0;
   for(int i = 0; i < ArraySize(events); i++) // in time order
     {
      if(!AfbConcerns(events[i], symbol, rules))
         continue;
      long from = events[i].time - (long)rules.beforeMinutes * 60000;
      long to = events[i].time + (long)rules.afterMinutes * 60000;
      if(to < now || from > (now > until ? now : until))
         continue;
      if(to > until)
         until = to;
     }
   return until;
  }

// "HH:MM" of an epoch ms time, UTC.
string AfbHhmm(const long ms)
  {
   long day = ms - (ms >= 0 ? ms % 86400000 : 86400000 + ms % 86400000);
   long inDay = ms - day;
   int minutes = (int)(inDay / 60000);
   return StringFormat("%02d:%02d", minutes / 60, minutes % 60);
  }

// "high impact news (USD Non-Farm Employment Change, 13:30 UTC)".
string AfbNewsText(const AfbNewsEvent &e)
  {
   string who = e.currency == "All" ? "all currencies" : e.currency;
   string impact = e.high ? "high" : "medium";
   return impact + " impact news (" + who + " " + e.title + ", " + AfbHhmm(e.time) + " UTC)";
  }

// Why an entry on a market was not traded ('name': the market as shown).
string AfbHeldText(const AfbNewsEvent &e, const string name, const AfbNewsRules &rules)
  {
   return "Not traded: " + AfbNewsText(e) + ". No trade on " + name + " from " + IntegerToString(rules.beforeMinutes)
          + " min before a release to " + IntegerToString(rules.afterMinutes) + " min after it.";
  }

#endif
