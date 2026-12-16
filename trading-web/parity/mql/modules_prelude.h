// SPDX-License-Identifier: GPL-3.0-or-later
//
// The MQL5 builtins that the bot's other modules (mt5/ApexForexBot/Trail.mqh,
// Risk.mqh, Qml.mqh and News.mqh) use beyond those of Sbt.mqh
// (mql_prelude.h), in C++ with MQL5's semantics, for the module parity test
// (run-modules-mql.ts). Strings are bytes here (MQL5's are UTF-16): the test
// data is ASCII, where the two are the same.
#pragma once

#include "mql_prelude.h"

#include <algorithm>
#include <cfloat>
#include <cmath>
#include <cstdarg>
#include <cstdio>
#include <string>

typedef unsigned short ushort;
typedef unsigned char uchar;
typedef unsigned int uint;

inline bool MathIsValidNumber(double x) { return std::isfinite(x); }
inline double MathFloor(double x) { return std::floor(x); }
inline double MathCeil(double x) { return std::ceil(x); }
inline double MathRound(double x) { return std::round(x); }
inline double MathSqrt(double x) { return std::sqrt(x); }

inline double NormalizeDouble(double value, int digits)
{
    const double p = std::pow(10.0, digits);
    return std::round(value * p) / p;
}

inline string DoubleToString(double value, int digits = 8)
{
    char b[64];
    std::snprintf(b, sizeof b, "%.*f", digits, value);
    return b;
}

inline ushort StringGetCharacter(const string &s, int pos)
{
    if (pos < 0 || size_t(pos) >= s.size())
        return 0;
    return static_cast<unsigned char>(s[size_t(pos)]);
}

// A UTF-16 code unit as text (UTF-8 here).
inline string ShortToString(ushort ch)
{
    string out;
    if (ch < 0x80) {
        out += char(ch);
    } else if (ch < 0x800) {
        out += char(0xC0 | (ch >> 6));
        out += char(0x80 | (ch & 0x3F));
    } else {
        out += char(0xE0 | (ch >> 12));
        out += char(0x80 | ((ch >> 6) & 0x3F));
        out += char(0x80 | (ch & 0x3F));
    }
    return out;
}

inline bool StringToLower(string &s)
{
    for (char &c : s)
        if (c >= 'A' && c <= 'Z')
            c = char(c - 'A' + 'a');
    return true;
}

inline bool StringToUpper(string &s)
{
    for (char &c : s)
        if (c >= 'a' && c <= 'z')
            c = char(c - 'a' + 'A');
    return true;
}

inline string StringFormat(const char *format, ...)
{
    char b[512];
    va_list args;
    va_start(args, format);
    std::vsnprintf(b, sizeof b, format, args);
    va_end(args);
    return b;
}
