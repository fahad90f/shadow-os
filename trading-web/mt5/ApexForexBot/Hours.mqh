//+------------------------------------------------------------------+
//| Hours.mqh - the trading hours, Pakistan time (UTC+5 all year), as |
//| the website's lib/hours.ts: no new trade on a currency pair from  |
//| one time, none on any market from another, until a third. An      |
//| entry in that time is recorded, not traded; positions already     |
//| open keep their stop and target.                                  |
//| SPDX-License-Identifier: GPL-3.0-or-later                         |
//+------------------------------------------------------------------+

#define AFB_PKT_OFFSET_MINUTES 300

// "22:00" -> 1320 minutes after midnight; -1 when it is not a time (one or
// two digits, a colon, two digits; spaces around it are allowed).
int AfbMinutesOf(const string hhmm)
  {
   int len = StringLen(hhmm);
   int a = 0, b = len;
   while(a < b && StringGetCharacter(hhmm, a) <= ' ')
      a++;
   while(b > a && StringGetCharacter(hhmm, b - 1) <= ' ')
      b--;
   int colon = -1;
   for(int i = a; i < b; i++)
      if(StringGetCharacter(hhmm, i) == ':')
        {
         colon = i;
         break;
        }
   if(colon < a + 1 || colon > a + 2 || b != colon + 3)
      return -1;
   int h = 0, m = 0;
   for(int i = a; i < b; i++)
     {
      if(i == colon)
         continue;
      int ch = StringGetCharacter(hhmm, i);
      if(ch < '0' || ch > '9')
         return -1;
      if(i < colon)
         h = h * 10 + (ch - '0');
      else
         m = m * 10 + (ch - '0');
     }
   return (h < 24 && m < 60) ? h * 60 + m : -1;
  }

// 300 -> "05:00".
string AfbHhmmOf(const int minutes)
  {
   int t = ((minutes % 1440) + 1440) % 1440;
   return StringFormat("%02d:%02d", t / 60, t % 60);
  }

// The same clock time in UTC: "22:00" Pakistan time -> "17:00".
string AfbUtcOf(const string hhmm)
  {
   int m = AfbMinutesOf(hhmm);
   return m < 0 ? hhmm : AfbHhmmOf(m - AFB_PKT_OFFSET_MINUTES);
  }

// From 'from' to 'until' (minutes), across midnight when 'until' is
// earlier; the same time twice: never.
bool AfbWithin(const int t, const int from, const int until)
  {
   if(from == until)
      return false;
   return from < until ? (t >= from && t < until) : (t >= from || t < until);
  }

// "EURUSD", "USDCHF": two currencies. Gold and silver, gold tokens, the
// indexes, oil and crypto are not currency pairs.
bool AfbIsCurrencyPair(const string canon)
  {
   if(StringLen(canon) != 6)
      return false;
   string list = "|USD|EUR|GBP|JPY|CHF|CAD|AUD|NZD|";
   return StringFind(list, "|" + StringSubstr(canon, 0, 3) + "|") >= 0 && StringFind(list, "|" + StringSubstr(canon, 3, 3) + "|") >= 0;
  }

// The time of day in Pakistan, minutes after midnight, at 'utcMs'.
int AfbPakistanMinutes(const long utcMs)
  {
   return (int)((utcMs / 60000 + AFB_PKT_OFFSET_MINUTES) % 1440);
  }

// What holds a new trade on market 'canon' back at 'utcMs' ("Not traded:
// ..."), or "" when it may trade. 'currencies', 'all', 'until': Pakistan
// times ("22:00", "00:00", "05:00").
string AfbHoursHoldAt(const string canon, const bool enabled, const string currencies, const string all,
                      const string until, const long utcMs)
  {
   if(!enabled)
      return "";
   int end = AfbMinutesOf(until);
   if(end < 0)
      return "";
   int t = AfbPakistanMinutes(utcMs);
   int pairs = AfbMinutesOf(currencies);
   if(pairs >= 0 && AfbIsCurrencyPair(canon) && AfbWithin(t, pairs, end))
      return "Not traded: no new trade on currency pairs from " + currencies + " to " + until + " Pakistan time ("
             + AfbUtcOf(currencies) + " – " + AfbUtcOf(until) + " UTC).";
   int every = AfbMinutesOf(all);
   if(every >= 0 && AfbWithin(t, every, end))
      return "Not traded: no new trade on any market from " + all + " to " + until + " Pakistan time ("
             + AfbUtcOf(all) + " – " + AfbUtcOf(until) + " UTC).";
   return "";
  }
//+------------------------------------------------------------------+
