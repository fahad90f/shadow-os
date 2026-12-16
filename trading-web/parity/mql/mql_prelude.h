// SPDX-License-Identifier: GPL-3.0-or-later
//
// The MQL5 builtins that mt5/ApexForexBot/Sbt.mqh uses, in C++ with MQL5's
// semantics, so the very same engine (converted by mql2cpp.ts, which only
// rewrites the array syntax) compiles and runs in the parity test:
// - MqlArray<T>: an MQL5 dynamic array (T name[]). An index out of range
//   stops the program, as MQL5's "array out of range" critical error does.
//   It cannot be copied or assigned (MQL5 arrays cannot be either): a struct
//   holding one needs its own copy, as in MQL5.
// - ArrayResize, ArraySize, ArrayFree, IntegerToString, StringFind,
//   StringLen, StringSubstr, MathAbs.
// - string is std::string (concatenation with +, comparison with ==).
#pragma once

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <vector>

typedef std::string string;

template <typename T>
class MqlArray
{
public:
    MqlArray() {}
    MqlArray(const MqlArray &) = delete;
    MqlArray &operator=(const MqlArray &) = delete;

    T &operator[](int i)
    {
        check(i);
        return m_items[size_t(i)];
    }
    const T &operator[](int i) const
    {
        check(i);
        return m_items[size_t(i)];
    }

    std::vector<T> m_items;

private:
    void check(int i) const
    {
        if (i < 0 || i >= int(m_items.size())) {
            std::fprintf(stderr, "MQL5 critical error: array out of range (index %d, size %d)\n", i, int(m_items.size()));
            std::abort();
        }
    }
};

template <typename T>
int ArraySize(const MqlArray<T> &a)
{
    return int(a.m_items.size());
}

// New elements are default-constructed (their struct constructor runs), as
// in MQL5; 'reserve' is a hint for the memory only.
template <typename T>
int ArrayResize(MqlArray<T> &a, int size, int reserve = 0)
{
    (void)reserve;
    if (size < 0)
        return -1;
    a.m_items.resize(size_t(size));
    return size;
}

template <typename T>
void ArrayFree(MqlArray<T> &a)
{
    a.m_items.clear();
    a.m_items.shrink_to_fit();
}

inline string IntegerToString(long long number)
{
    return std::to_string(number);
}

inline int StringLen(const string &s)
{
    return int(s.size());
}

// The position of 'match' in 's' from 'start'; -1 when it is not there.
inline int StringFind(const string &s, const string &match, int start = 0)
{
    if (start < 0 || size_t(start) > s.size())
        return -1;
    const size_t p = s.find(match, size_t(start));
    return p == string::npos ? -1 : int(p);
}

// 'length' -1: to the end.
inline string StringSubstr(const string &s, int start, int length = -1)
{
    if (start < 0 || size_t(start) >= s.size())
        return string();
    return length < 0 ? s.substr(size_t(start)) : s.substr(size_t(start), size_t(length));
}

inline double MathAbs(double x)
{
    return std::fabs(x);
}
