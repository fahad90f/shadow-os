// SPDX-License-Identifier: GPL-3.0-or-later
//
// Declarations of the MetaTrader 5 API that mt5/ApexForexBot/ApexForexBot.mq5
// uses, with MQL5's signatures, so that check-ea.ts can compile the whole EA
// as C++ (syntax only: nothing here has a body, nothing runs). Each property
// group is its own enum type, as in MQL5, so a property passed to the wrong
// function (a SYMBOL_ integer to SymbolInfoDouble) fails to compile here as it
// does in MetaEditor. This is a check of the EA's own code (syntax, types,
// argument counts); MetaEditor compiles the original.
#pragma once

#include "modules_prelude.h"

#include <climits>

typedef long long datetime;
typedef unsigned int color;
// ulong: glibc already has it (unsigned long, 64 bits)
#define AFB_RGB(r, g, b) (color((r) | ((g) << 8) | ((b) << 16)))
#define WHOLE_ARRAY (-1)
#define CP_ACP 0
#define CP_UTF8 65001
#define INIT_SUCCEEDED 0
#define INIT_PARAMETERS_INCORRECT 32767
#define TIME_DATE 1
#define TIME_MINUTES 2
#define CHARTEVENT_OBJECT_CLICK 1

enum ENUM_TIMEFRAMES { PERIOD_CURRENT = 0, PERIOD_M3 = 3, PERIOD_M5 = 5, PERIOD_M15 = 15 };
enum ENUM_SYMBOL_INFO_DOUBLE { SYMBOL_BID, SYMBOL_ASK, SYMBOL_POINT, SYMBOL_TRADE_TICK_SIZE, SYMBOL_VOLUME_MIN, SYMBOL_VOLUME_MAX, SYMBOL_VOLUME_STEP };
enum ENUM_SYMBOL_INFO_INTEGER { SYMBOL_DIGITS, SYMBOL_TRADE_STOPS_LEVEL, SYMBOL_TRADE_FREEZE_LEVEL };
enum ENUM_SYMBOL_INFO_STRING { SYMBOL_CURRENCY_BASE, SYMBOL_CURRENCY_PROFIT };
enum ENUM_ACCOUNT_INFO_DOUBLE { ACCOUNT_EQUITY, ACCOUNT_MARGIN_FREE };
enum ENUM_ACCOUNT_INFO_STRING { ACCOUNT_CURRENCY };
enum ENUM_ACCOUNT_INFO_INTEGER { ACCOUNT_MARGIN_MODE };
enum ENUM_ACCOUNT_MARGIN_MODE { ACCOUNT_MARGIN_MODE_RETAIL_NETTING, ACCOUNT_MARGIN_MODE_EXCHANGE, ACCOUNT_MARGIN_MODE_RETAIL_HEDGING };
enum ENUM_POSITION_PROPERTY_DOUBLE { POSITION_PRICE_OPEN, POSITION_SL, POSITION_TP };
enum ENUM_POSITION_PROPERTY_INTEGER { POSITION_MAGIC, POSITION_TYPE, POSITION_TIME };
enum ENUM_POSITION_PROPERTY_STRING { POSITION_SYMBOL };
enum ENUM_POSITION_TYPE { POSITION_TYPE_BUY, POSITION_TYPE_SELL };
enum ENUM_DEAL_PROPERTY_INTEGER { DEAL_MAGIC, DEAL_ENTRY, DEAL_POSITION_ID, DEAL_REASON, DEAL_TYPE };
enum ENUM_DEAL_PROPERTY_DOUBLE { DEAL_PROFIT, DEAL_SWAP, DEAL_COMMISSION, DEAL_PRICE };
enum ENUM_DEAL_PROPERTY_STRING { DEAL_SYMBOL };
enum ENUM_DEAL_ENTRY { DEAL_ENTRY_IN, DEAL_ENTRY_OUT, DEAL_ENTRY_INOUT, DEAL_ENTRY_OUT_BY };
enum ENUM_DEAL_REASON { DEAL_REASON_CLIENT, DEAL_REASON_EXPERT, DEAL_REASON_SL, DEAL_REASON_TP, DEAL_REASON_SO };
enum ENUM_DEAL_TYPE { DEAL_TYPE_BUY, DEAL_TYPE_SELL };
enum ENUM_ORDER_TYPE { ORDER_TYPE_BUY, ORDER_TYPE_SELL };
enum ENUM_TRADE_TRANSACTION_TYPE { TRADE_TRANSACTION_DEAL_ADD };
enum ENUM_OBJECT { OBJ_LABEL, OBJ_BUTTON, OBJ_RECTANGLE, OBJ_RECTANGLE_LABEL, OBJ_TREND, OBJ_TEXT };
enum ENUM_OBJECT_PROPERTY_INTEGER {
    OBJPROP_COLOR, OBJPROP_STYLE, OBJPROP_WIDTH, OBJPROP_BACK, OBJPROP_FILL, OBJPROP_SELECTABLE, OBJPROP_HIDDEN, OBJPROP_RAY_LEFT,
    OBJPROP_RAY_RIGHT, OBJPROP_ANCHOR, OBJPROP_CORNER, OBJPROP_XDISTANCE, OBJPROP_YDISTANCE, OBJPROP_XSIZE, OBJPROP_YSIZE,
    OBJPROP_BGCOLOR, OBJPROP_BORDER_COLOR, OBJPROP_BORDER_TYPE, OBJPROP_FONTSIZE, OBJPROP_STATE
};
enum ENUM_OBJECT_PROPERTY_STRING { OBJPROP_TEXT, OBJPROP_FONT };
enum ENUM_ANCHOR_POINT { ANCHOR_LEFT_UPPER, ANCHOR_LEFT, ANCHOR_LEFT_LOWER, ANCHOR_LOWER, ANCHOR_RIGHT_LOWER, ANCHOR_RIGHT, ANCHOR_RIGHT_UPPER, ANCHOR_UPPER, ANCHOR_CENTER };
enum ENUM_BASE_CORNER { CORNER_LEFT_UPPER };
enum ENUM_BORDER_TYPE { BORDER_FLAT };
enum ENUM_LINE_STYLE { STYLE_SOLID, STYLE_DASH, STYLE_DOT };
enum ENUM_SERIES_INFO_INTEGER { SERIES_SYNCHRONIZED };
enum ENUM_MQL_INFO_INTEGER { MQL_TESTER };
enum ENUM_CALENDAR_EVENT_IMPORTANCE { CALENDAR_IMPORTANCE_NONE, CALENDAR_IMPORTANCE_LOW, CALENDAR_IMPORTANCE_MODERATE, CALENDAR_IMPORTANCE_HIGH };
enum ENUM_LOG_LEVELS { LOG_LEVEL_NO, LOG_LEVEL_ERRORS, LOG_LEVEL_ALL };
enum ENUM_POINTER_TYPE { POINTER_INVALID, POINTER_DYNAMIC, POINTER_AUTOMATIC };
enum ENUM_TRADE_RETCODE : unsigned { TRADE_RETCODE_PLACED = 10008, TRADE_RETCODE_DONE = 10009, TRADE_RETCODE_DONE_PARTIAL = 10010 };

struct MqlRates { datetime time; double open; double high; double low; double close; long long tick_volume; int spread; long long real_volume; };
struct MqlTradeTransaction { ulong deal; ENUM_TRADE_TRANSACTION_TYPE type; };
struct MqlTradeRequest { };
struct MqlTradeResult { };
struct MqlCalendarValue { ulong event_id; datetime time; };
struct MqlCalendarEvent { ulong country_id; ENUM_CALENDAR_EVENT_IMPORTANCE importance; string name; };
struct MqlCalendarCountry { string currency; };

extern string _Symbol;
extern int _Period;

template <typename... A> void Print(const A &...);
template <typename... A> void Alert(const A &...);
template <typename E> string EnumToString(E);
bool SendNotification(const string text);
int GetLastError();
void ResetLastError();
bool EventSetTimer(int seconds);
void EventKillTimer();
ulong GetTickCount64();
int MQLInfoInteger(ENUM_MQL_INFO_INTEGER property_id);
ENUM_POINTER_TYPE CheckPointer(const void *object);

datetime TimeCurrent();
datetime TimeGMT();
datetime TimeTradeServer();
string TimeToString(datetime value, int mode = TIME_DATE | TIME_MINUTES);

double MathMax(double a, double b);
long long StringToInteger(const string text);
int StringSplit(const string text, const ushort separator, MqlArray<string> &result);
int StringTrimLeft(string &text);
int StringTrimRight(string &text);
string CharArrayToString(const MqlArray<uchar> &array, int start = 0, int count = -1, uint codepage = CP_ACP);

bool GlobalVariableCheck(const string name);
double GlobalVariableGet(const string name);
datetime GlobalVariableSet(const string name, double value);
bool GlobalVariableDel(const string name);
string GlobalVariableName(int index);
datetime GlobalVariableTime(const string name);
int GlobalVariablesTotal();

double SymbolInfoDouble(const string name, ENUM_SYMBOL_INFO_DOUBLE prop_id);
long long SymbolInfoInteger(const string name, ENUM_SYMBOL_INFO_INTEGER prop_id);
string SymbolInfoString(const string name, ENUM_SYMBOL_INFO_STRING prop_id);
bool SymbolSelect(const string name, bool select);
int SymbolsTotal(bool selected);
string SymbolName(int pos, bool selected);
double AccountInfoDouble(ENUM_ACCOUNT_INFO_DOUBLE property_id);
string AccountInfoString(ENUM_ACCOUNT_INFO_STRING property_id);
long long AccountInfoInteger(ENUM_ACCOUNT_INFO_INTEGER property_id);

int PositionsTotal();
ulong PositionGetTicket(int index);
bool PositionSelectByTicket(ulong ticket);
double PositionGetDouble(ENUM_POSITION_PROPERTY_DOUBLE property_id);
long long PositionGetInteger(ENUM_POSITION_PROPERTY_INTEGER property_id);
string PositionGetString(ENUM_POSITION_PROPERTY_STRING property_id);
bool HistoryDealSelect(ulong ticket);
long long HistoryDealGetInteger(ulong ticket_number, ENUM_DEAL_PROPERTY_INTEGER property_id);
double HistoryDealGetDouble(ulong ticket_number, ENUM_DEAL_PROPERTY_DOUBLE property_id);
string HistoryDealGetString(ulong ticket_number, ENUM_DEAL_PROPERTY_STRING property_id);
bool OrderCalcProfit(ENUM_ORDER_TYPE action, const string symbol, double volume, double price_open, double price_close, double &profit);
bool OrderCalcMargin(ENUM_ORDER_TYPE action, const string symbol, double volume, double price, double &margin);

int Bars(const string symbol_name, ENUM_TIMEFRAMES timeframe);
int iBarShift(const string symbol, ENUM_TIMEFRAMES timeframe, datetime time, bool exact = false);
int CopyRates(const string symbol_name, ENUM_TIMEFRAMES timeframe, int start_pos, int count, MqlArray<MqlRates> &rates_array);
int PeriodSeconds(ENUM_TIMEFRAMES period = PERIOD_CURRENT);
long long SeriesInfoInteger(const string symbol_name, ENUM_TIMEFRAMES timeframe, ENUM_SERIES_INFO_INTEGER prop_id);

bool CalendarValueHistory(MqlArray<MqlCalendarValue> &values, datetime datetime_from, datetime datetime_to = 0, const string country_code = string(),
                          const string currency = string());
bool CalendarEventById(ulong event_id, MqlCalendarEvent &event);
bool CalendarCountryById(const long long country_id, MqlCalendarCountry &country);
int WebRequest(const string method, const string url, const string headers, int timeout, const MqlArray<char> &data, MqlArray<char> &result,
               string &result_headers);

bool ObjectCreate(long long chart_id, const string name, ENUM_OBJECT type, int sub_window, datetime time1, double price1, datetime time2 = 0, double price2 = 0);
bool ObjectSetInteger(long long chart_id, const string name, ENUM_OBJECT_PROPERTY_INTEGER prop_id, long long prop_value);
bool ObjectSetString(long long chart_id, const string name, ENUM_OBJECT_PROPERTY_STRING prop_id, const string prop_value);
int ObjectFind(long long chart_id, const string name);
bool ObjectDelete(long long chart_id, const string name);
int ObjectsDeleteAll(long long chart_id, const string prefix, int sub_window = -1, int object_type = -1);
void ChartRedraw(long long chart_id = 0);

class CTrade
{
public:
    void SetExpertMagicNumber(const ulong magic);
    void SetDeviationInPoints(const ulong deviation);
    void LogLevel(const ENUM_LOG_LEVELS log_level);
    bool SetTypeFillingBySymbol(const string symbol);
    bool Buy(const double volume, const string symbol = string(), double price = 0.0, const double sl = 0.0, const double tp = 0.0, const string comment = string());
    bool Sell(const double volume, const string symbol = string(), double price = 0.0, const double sl = 0.0, const double tp = 0.0, const string comment = string());
    bool PositionClose(const ulong ticket, const ulong deviation = ULLONG_MAX);
    bool PositionModify(const ulong ticket, const double sl, const double tp);
    uint ResultRetcode() const;
    string ResultRetcodeDescription() const;
    double ResultPrice() const;
};
