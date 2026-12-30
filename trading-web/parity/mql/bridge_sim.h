// SPDX-License-Identifier: GPL-3.0-or-later
//
// A small MetaTrader 5 for running public/mt5/ApexForexBridge.mq5 as C++
// (run-bridge.ts): one broker with its markets, prices and open positions
// (stop loss and take profit filled by the broker), the terminal's global
// variables and files, and trade requests that can be made to fail. Only what
// the EA uses, with MQL5's signatures.
#pragma once

#include "modules_prelude.h"

#include <climits>
#include <deque>
#include <functional>
#include <map>

typedef long long datetime;
#define WHOLE_ARRAY (-1)
#define CP_UTF8 65001
#define INVALID_HANDLE (-1)
#define INIT_SUCCEEDED 0
#define INIT_PARAMETERS_INCORRECT 32767
enum { FILE_READ = 1, FILE_WRITE = 2, FILE_BIN = 4, FILE_SHARE_READ = 128, FILE_SHARE_WRITE = 256, FILE_REWRITE = 512 };

enum ENUM_TIMEFRAMES { PERIOD_CURRENT = 0, PERIOD_M1 = 1, PERIOD_M3 = 3, PERIOD_M5 = 5, PERIOD_M15 = 15, PERIOD_M30 = 30, PERIOD_H1 = 16385, PERIOD_H2 = 16386, PERIOD_H4 = 16388, PERIOD_D1 = 16408 };
enum ENUM_SYMBOL_INFO_DOUBLE { SYMBOL_BID, SYMBOL_ASK, SYMBOL_POINT, SYMBOL_TRADE_TICK_SIZE, SYMBOL_TRADE_TICK_VALUE, SYMBOL_TRADE_TICK_VALUE_LOSS, SYMBOL_TRADE_CONTRACT_SIZE, SYMBOL_VOLUME_MIN, SYMBOL_VOLUME_MAX, SYMBOL_VOLUME_STEP };
enum ENUM_SYMBOL_INFO_INTEGER { SYMBOL_DIGITS, SYMBOL_TRADE_STOPS_LEVEL, SYMBOL_TRADE_FREEZE_LEVEL, SYMBOL_TRADE_MODE };
enum { SYMBOL_TRADE_MODE_DISABLED = 0, SYMBOL_TRADE_MODE_FULL = 4 };
enum ENUM_ACCOUNT_INFO_DOUBLE { ACCOUNT_BALANCE, ACCOUNT_EQUITY, ACCOUNT_MARGIN_FREE };
enum ENUM_ACCOUNT_INFO_STRING { ACCOUNT_CURRENCY, ACCOUNT_SERVER, ACCOUNT_COMPANY };
enum ENUM_ACCOUNT_INFO_INTEGER { ACCOUNT_LOGIN, ACCOUNT_MARGIN_MODE, ACCOUNT_TRADE_ALLOWED, ACCOUNT_TRADE_EXPERT, ACCOUNT_TRADE_MODE };
enum { ACCOUNT_TRADE_MODE_DEMO = 0, ACCOUNT_TRADE_MODE_CONTEST = 1, ACCOUNT_TRADE_MODE_REAL = 2, ACCOUNT_MARGIN_MODE_RETAIL_HEDGING = 2 };
enum ENUM_TERMINAL_INFO_INTEGER { TERMINAL_CONNECTED, TERMINAL_TRADE_ALLOWED, TERMINAL_PING_LAST, TERMINAL_BUILD };
enum ENUM_MQL_INFO_INTEGER { MQL_TRADE_ALLOWED };
enum ENUM_POSITION_PROPERTY_DOUBLE { POSITION_VOLUME, POSITION_PRICE_OPEN, POSITION_SL, POSITION_TP, POSITION_PRICE_CURRENT, POSITION_PROFIT, POSITION_SWAP };
enum ENUM_POSITION_PROPERTY_INTEGER { POSITION_MAGIC, POSITION_TYPE, POSITION_TIME_MSC };
enum ENUM_POSITION_PROPERTY_STRING { POSITION_SYMBOL, POSITION_COMMENT };
enum ENUM_DEAL_PROPERTY_DOUBLE { DEAL_VOLUME, DEAL_PRICE, DEAL_PROFIT, DEAL_COMMISSION, DEAL_SWAP, DEAL_FEE, DEAL_SL, DEAL_TP };
enum ENUM_DEAL_PROPERTY_INTEGER { DEAL_TIME_MSC, DEAL_TYPE, DEAL_ENTRY, DEAL_POSITION_ID, DEAL_REASON, DEAL_MAGIC };
enum ENUM_DEAL_PROPERTY_STRING { DEAL_SYMBOL, DEAL_COMMENT };
enum ENUM_POSITION_TYPE { POSITION_TYPE_BUY, POSITION_TYPE_SELL };
enum ENUM_ORDER_TYPE { ORDER_TYPE_BUY, ORDER_TYPE_SELL };
enum { TRADE_RETCODE_REQUOTE = 10004, TRADE_RETCODE_REJECT = 10006, TRADE_RETCODE_PLACED = 10008, TRADE_RETCODE_DONE = 10009, TRADE_RETCODE_DONE_PARTIAL = 10010, TRADE_RETCODE_TIMEOUT = 10012,
       TRADE_RETCODE_MARKET_CLOSED = 10018, TRADE_RETCODE_PRICE_CHANGED = 10020, TRADE_RETCODE_PRICE_OFF = 10021, TRADE_RETCODE_CONNECTION = 10031 };

struct Market { double bid, ask, point, tick, value, contract, vmin, vmax, vstep; int digits; long long stops, mode; };
struct Position { ulong ticket; long long magic; string sym; bool buy; double lots, open, sl, tp; string comment; long long ms; };
struct Closed { Position p; double price; string why; };
struct Deal { ulong ticket; long long ms, type, entry, position; string sym; double lots, price, profit, commission, swap, fee, sl, tp; long long reason, magic; string comment; };

struct World {
    double now = 1767000000; // seconds
    bool connected = true, allowed = true;
    long long login = 5012345;
    double equity = 10000, freeMargin = 10000;
    std::map<string, Market> markets;
    std::vector<Position> open;      // at the broker
    bool synced = true;              // the terminal has the open positions
    std::vector<Closed> closed;
    std::vector<Deal> deals;         // the account's history
    int history = -1;                // how much of it the terminal has loaded (-1: all)
    std::map<string, double> vars;   // global variables
    std::map<string, string> files;
    std::deque<unsigned> answers;    // the next trade requests' answers (empty: done)
    bool placesAnyway = false;       // a request that got no answer was carried out all the same
    std::vector<string> said;
    int requests = 0;                // openings asked for
    bool shut = false;               // TerminalClose
    ulong nextTicket = 900001;
    string web;                      // the website's answer (home version)
    int selected = -1;
    int lateMs = 0;                  // the terminal lists a new position this much after the broker's yes
    std::vector<Position> view() const
    {
        std::vector<Position> v;
        if (synced) for (const Position &p : open) if (!lateMs || now * 1000 - double(p.ms) >= lateMs) v.push_back(p);
        return v;
    }
};
inline World w;
inline Position g_sel;

template <typename T> inline string shown(const T &v) { return string(v); }
inline string shown(bool v) { return v ? "true" : "false"; }
template <typename... A> void Print(const A &...a) { string t; ((t += shown(a)), ...); w.said.push_back(t); }
template <typename... A> void Alert(const A &...a) { Print(a...); }
inline int GetLastError() { return 0; }
inline void ResetLastError() {}
inline bool EventSetTimer(int) { return true; }
inline void EventKillTimer() {}
inline bool TerminalClose(int) { w.shut = true; return true; }
inline uint GetTickCount() { return uint((unsigned long long)(w.now * 1000)); }
inline void Sleep(int ms) { w.now += ms / 1000.0; }
inline datetime TimeCurrent() { return datetime(w.now); }
inline datetime TimeLocal() { return datetime(w.now); }
inline datetime TimeGMT() { return datetime(w.now); }
inline datetime TimeTradeServer() { return datetime(w.now) + 7201; } // a broker two hours ahead, its clock a second off
inline void MathSrand(uint) {}
inline int MathRand() { static unsigned x = 7; x = x * 1103515245u + 12345u; return int((x >> 16) & 32767); }
inline double MathMax(double a, double b) { return a > b ? a : b; }
inline double MathPow(double a, double b) { return std::pow(a, b); }
inline double MathMin(double a, double b) { return a < b ? a : b; }
inline double MathLog10(double x) { return std::log10(x); }

inline long long StringToInteger(const string s) { return std::strtoll(s.c_str(), nullptr, 10); }
inline double StringToDouble(const string s) { return std::strtod(s.c_str(), nullptr); }
inline int StringReplace(string &s, const string a, const string b) { int n = 0; for (size_t p = 0; (p = s.find(a, p)) != string::npos; p += b.size(), n++) s.replace(p, a.size(), b); return n; }
inline int StringTrimLeft(string &s) { size_t p = s.find_first_not_of(" \t\r\n"); s = p == string::npos ? string() : s.substr(p); return 0; }
inline int StringTrimRight(string &s) { size_t p = s.find_last_not_of(" \t\r\n"); s = p == string::npos ? string() : s.substr(0, p + 1); return 0; }
inline int StringSplit(const string s, const ushort sep, MqlArray<string> &out)
{
    out.m_items.clear();
    if (s.empty()) return 0;
    size_t at = 0;
    for (;;) { size_t p = s.find(char(sep), at); out.m_items.push_back(s.substr(at, p == string::npos ? p : p - at)); if (p == string::npos) break; at = p + 1; }
    return int(out.m_items.size());
}
template <typename C> string CharArrayToString(const MqlArray<C> &a, int start = 0, int count = -1, uint = 0)
{
    string s;
    for (int i = start; i < int(a.m_items.size()) && (count < 0 || i < start + count) && a.m_items[size_t(i)] != 0; i++) s += char(a.m_items[size_t(i)]);
    return s;
}
inline int StringToCharArray(const string s, MqlArray<uchar> &a, int = 0, int = -1, uint = 0) { a.m_items.assign(s.begin(), s.end()); a.m_items.push_back(0); return int(a.m_items.size()); }

inline bool GlobalVariableCheck(const string n) { return w.vars.count(n) > 0; }
inline double GlobalVariableGet(const string n) { auto i = w.vars.find(n); return i == w.vars.end() ? 0 : i->second; }
inline datetime GlobalVariableSet(const string n, double v) { w.vars[n] = v; return datetime(w.now); }
inline bool GlobalVariableSetOnCondition(const string n, double v, double was) { auto i = w.vars.find(n); if (i == w.vars.end() || i->second != was) return false; i->second = v; return true; }
inline bool GlobalVariableDel(const string n) { return w.vars.erase(n) > 0; }
inline int GlobalVariablesTotal() { return int(w.vars.size()); }
inline string GlobalVariableName(int i) { auto p = w.vars.begin(); std::advance(p, i); return p->first; }
inline void GlobalVariablesFlush() {}

struct OpenFile { string name; bool write; };
inline std::vector<OpenFile> g_handles;
inline bool FolderCreate(const string, int = 0) { return true; }
inline bool FileIsExist(const string n, int = 0) { return w.files.count(n) > 0; }
inline bool FileDelete(const string n, int = 0) { return w.files.erase(n) > 0; }
inline int FileOpen(const string n, int flags) { bool write = flags & FILE_WRITE && !(flags & FILE_READ); if (!write && !w.files.count(n)) return INVALID_HANDLE; if (write) w.files[n] = ""; g_handles.push_back({n, write}); return int(g_handles.size()) - 1; }
inline void FileClose(int) {}
inline bool FileMove(const string a, int, const string b, int) { if (!w.files.count(a)) return false; w.files[b] = w.files[a]; w.files.erase(a); return true; }
inline uint FileWriteArray(int h, const MqlArray<uchar> &a, int start, int n) { w.files[g_handles[size_t(h)].name].assign(a.m_items.begin() + start, a.m_items.begin() + start + n); return uint(n); }
inline uint FileReadArray(int h, MqlArray<uchar> &a, int = 0, int = -1) { const string &t = w.files[g_handles[size_t(h)].name]; a.m_items.assign(t.begin(), t.end()); return uint(t.size()); }
inline int WebRequest(const string, const string, const string, int, const MqlArray<char> &, MqlArray<char> &out, string &) { out.m_items.assign(w.web.begin(), w.web.end()); return 200; }

inline int TerminalInfoInteger(ENUM_TERMINAL_INFO_INTEGER p) { return p == TERMINAL_CONNECTED ? w.connected : p == TERMINAL_PING_LAST ? 1234 : p == TERMINAL_BUILD ? 5000 : w.allowed; }
inline int MQLInfoInteger(ENUM_MQL_INFO_INTEGER) { return 1; }
inline double AccountInfoDouble(ENUM_ACCOUNT_INFO_DOUBLE p) { return p == ACCOUNT_MARGIN_FREE ? w.freeMargin : w.equity; }
inline string AccountInfoString(ENUM_ACCOUNT_INFO_STRING p) { return p == ACCOUNT_CURRENCY ? "USD" : p == ACCOUNT_SERVER ? "Test-Demo" : "Test | Broker"; }
inline long long AccountInfoInteger(ENUM_ACCOUNT_INFO_INTEGER p) { return p == ACCOUNT_LOGIN ? w.login : p == ACCOUNT_MARGIN_MODE ? ACCOUNT_MARGIN_MODE_RETAIL_HEDGING : p == ACCOUNT_TRADE_MODE ? ACCOUNT_TRADE_MODE_DEMO : 1; }

inline bool SymbolSelect(const string n, bool) { return w.markets.count(n) > 0; }
inline int SymbolsTotal(bool) { return int(w.markets.size()); }
inline string SymbolName(int i, bool) { auto p = w.markets.begin(); std::advance(p, i); return p->first; }
inline double SymbolInfoDouble(const string n, ENUM_SYMBOL_INFO_DOUBLE p)
{
    auto i = w.markets.find(n);
    if (i == w.markets.end()) return 0;
    const Market &m = i->second;
    switch (p) {
    case SYMBOL_BID: return m.bid; case SYMBOL_ASK: return m.ask; case SYMBOL_POINT: return m.point; case SYMBOL_TRADE_TICK_SIZE: return m.tick;
    case SYMBOL_TRADE_TICK_VALUE: case SYMBOL_TRADE_TICK_VALUE_LOSS: return m.value; case SYMBOL_TRADE_CONTRACT_SIZE: return m.contract;
    case SYMBOL_VOLUME_MIN: return m.vmin; case SYMBOL_VOLUME_MAX: return m.vmax; case SYMBOL_VOLUME_STEP: return m.vstep;
    }
    return 0;
}
inline long long SymbolInfoInteger(const string n, ENUM_SYMBOL_INFO_INTEGER p)
{
    auto i = w.markets.find(n);
    if (i == w.markets.end()) return 0;
    return p == SYMBOL_DIGITS ? i->second.digits : p == SYMBOL_TRADE_MODE ? i->second.mode : p == SYMBOL_TRADE_STOPS_LEVEL ? i->second.stops : 0;
}
// The broker's candles: made up from their time alone (run-bridge.ts works out the same), none on Saturdays and Sundays, 60 days of them.
struct MqlRates { datetime time; double open, high, low, close; long long tick_volume; int spread; long long real_volume; };
inline long long pointsAt(long long t) { return 110000 + t / 60 * 7919 % 2003; }
inline int copyRates(const string &n, ENUM_TIMEFRAMES tf, long long from, long long to, int most, MqlArray<MqlRates> &out)
{
    out.m_items.clear();
    if (!w.markets.count(n)) return -1;
    const long long step = tf > 16384 ? (tf - 16384) * 3600 : tf * 60, now = (long long)TimeTradeServer(), scale = (long long)std::llround(std::pow(10, w.markets[n].digits));
    for (long long t = std::min(to, now) / step * step; t >= std::max(from, now - 60 * 86400) && int(out.m_items.size()) < most; t -= step) {
        if ((t / 86400 + 4) % 7 % 6 == 0) continue; // the weekend
        const long long a = pointsAt(t), b = pointsAt(t + step), h = std::max(a, b) + t / 60 % 13, l = std::min(a, b) - t / 60 % 11;
        out.m_items.push_back({datetime(t), double(a) / scale, double(h) / scale, double(l) / scale, double(b) / scale, t + step > now ? now - t : 1000 + t / 60 % 100, 0, 0});
    }
    std::reverse(out.m_items.begin(), out.m_items.end());
    return int(out.m_items.size());
}
inline int CopyRates(const string n, ENUM_TIMEFRAMES tf, int pos, int count, MqlArray<MqlRates> &out) { return pos ? -1 : copyRates(n, tf, 0, LLONG_MAX, count, out); }
inline int CopyRates(const string n, ENUM_TIMEFRAMES tf, datetime from, int count, MqlArray<MqlRates> &out) { return copyRates(n, tf, 0, (long long)from, count, out); }
inline int CopyRates(const string n, ENUM_TIMEFRAMES tf, datetime from, datetime to, MqlArray<MqlRates> &out) { return copyRates(n, tf, (long long)from, (long long)to, INT_MAX, out); }
inline bool OrderCalcProfit(ENUM_ORDER_TYPE t, const string n, double lots, double a, double b, double &out) { const Market &m = w.markets.at(n); out = (t == ORDER_TYPE_BUY ? b - a : a - b) / m.tick * m.value * lots; return true; }
inline bool OrderCalcMargin(ENUM_ORDER_TYPE, const string n, double lots, double price, double &out) { out = lots * w.markets.at(n).contract * price / 500; return true; }

inline int PositionsTotal() { return int(w.view().size()); }
inline ulong PositionGetTicket(int i) { auto v = w.view(); if (i < 0 || i >= int(v.size())) return 0; g_sel = v[size_t(i)]; return g_sel.ticket; }
inline bool PositionSelectByTicket(ulong t) { for (const Position &p : w.view()) if (p.ticket == t) { g_sel = p; return true; } return false; }
inline double PositionGetDouble(ENUM_POSITION_PROPERTY_DOUBLE p)
{
    const Market &m = w.markets.at(g_sel.sym);
    const double price = g_sel.buy ? m.bid : m.ask;
    switch (p) {
    case POSITION_VOLUME: return g_sel.lots; case POSITION_PRICE_OPEN: return g_sel.open; case POSITION_SL: return g_sel.sl; case POSITION_TP: return g_sel.tp;
    case POSITION_PRICE_CURRENT: return price; case POSITION_PROFIT: return (g_sel.buy ? price - g_sel.open : g_sel.open - price) / m.tick * m.value * g_sel.lots; default: return 0;
    }
}
inline long long PositionGetInteger(ENUM_POSITION_PROPERTY_INTEGER p) { return p == POSITION_MAGIC ? g_sel.magic : p == POSITION_TYPE ? (long long)(g_sel.buy ? POSITION_TYPE_BUY : POSITION_TYPE_SELL) : g_sel.ms; }
inline string PositionGetString(ENUM_POSITION_PROPERTY_STRING p) { return p == POSITION_SYMBOL ? g_sel.sym : g_sel.comment; }

inline bool HistorySelect(datetime, datetime) { return w.connected; }
inline int HistoryDealsTotal() { return w.history >= 0 && w.history < int(w.deals.size()) ? w.history : int(w.deals.size()); }
inline ulong HistoryDealGetTicket(int i) { return i >= 0 && i < HistoryDealsTotal() ? w.deals[size_t(i)].ticket : 0; }
inline const Deal &dealOf(ulong t) { static const Deal none{}; for (size_t i = w.deals.size(); i-- > 0;) if (w.deals[i].ticket == t) return w.deals[i]; return none; }
inline long long HistoryDealGetInteger(ulong t, ENUM_DEAL_PROPERTY_INTEGER p) { const Deal &d = dealOf(t); return p == DEAL_TIME_MSC ? d.ms : p == DEAL_TYPE ? d.type : p == DEAL_ENTRY ? d.entry : p == DEAL_POSITION_ID ? d.position : p == DEAL_REASON ? d.reason : d.magic; }
inline double HistoryDealGetDouble(ulong t, ENUM_DEAL_PROPERTY_DOUBLE p) { const Deal &d = dealOf(t); const double v[] = {d.lots, d.price, d.profit, d.commission, d.swap, d.fee, d.sl, d.tp}; return v[p]; }
inline string HistoryDealGetString(ulong t, ENUM_DEAL_PROPERTY_STRING p) { const Deal &d = dealOf(t); return p == DEAL_SYMBOL ? d.sym : d.comment; }

class CTrade
{
public:
    void SetExpertMagicNumber(const ulong m) { m_magic = (long long)m; }
    void SetDeviationInPoints(const ulong) {}
    void SetAsyncMode(bool) {}
    bool SetTypeFillingBySymbol(const string) { return true; }
    bool Buy(const double lots, const string sym, double = 0, const double sl = 0, const double tp = 0, const string c = string()) { return deal(true, lots, sym, sl, tp, c); }
    bool Sell(const double lots, const string sym, double = 0, const double sl = 0, const double tp = 0, const string c = string()) { return deal(false, lots, sym, sl, tp, c); }
    bool PositionClose(const ulong t, const ulong = ULLONG_MAX)
    {
        if (!answer()) return false;
        for (size_t i = 0; i < w.open.size(); i++)
            if (w.open[i].ticket == t) { const Market &m = w.markets.at(w.open[i].sym); w.closed.push_back({w.open[i], w.open[i].buy ? m.bid : m.ask, "ea"}); w.open.erase(w.open.begin() + long(i)); return true; }
        m_code = 10036;
        return false;
    }
    bool PositionModify(const ulong t, const double sl, const double tp)
    {
        if (!answer()) return false;
        for (Position &p : w.open)
            if (p.ticket == t) {
                // What a broker refuses: a stop on the wrong side of the price, or within its smallest distance.
                const Market &m = w.markets.at(p.sym);
                const double gap = double(m.stops) * m.point;
                if (sl > 0 && (p.buy ? sl > m.bid - gap + 1e-12 : sl < m.ask + gap - 1e-12)) { m_code = 10016; return false; }
                p.sl = sl; p.tp = tp;
                return true;
            }
        return false;
    }
    uint ResultRetcode() const { return m_code; }
    string ResultRetcodeDescription() const { return "code " + std::to_string(m_code); }
    ulong ResultOrder() const { return m_order; }

private:
    bool answer() { m_code = TRADE_RETCODE_DONE; if (w.answers.empty()) return true; m_code = w.answers.front(); w.answers.pop_front(); return m_code == TRADE_RETCODE_DONE || m_code == TRADE_RETCODE_PLACED; }
    bool deal(bool buy, double lots, const string &sym, double sl, double tp, const string &c)
    {
        w.requests++;
        m_order = 0;
        const bool ok = answer();
        if (!ok && !w.placesAnyway) return false;
        const Market &m = w.markets.at(sym);
        w.open.push_back({w.nextTicket++, m_magic, sym, buy, lots, buy ? m.ask : m.bid, sl, tp, c, (long long)(w.now * 1000)});
        if (ok) m_order = w.open.back().ticket;
        return ok;
    }
    long long m_magic = 0;
    uint m_code = 0;
    ulong m_order = 0;
};
