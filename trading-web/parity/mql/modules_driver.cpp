// SPDX-License-Identifier: GPL-3.0-or-later
//
// The C++ side of the module parity test (run-modules-mql.ts): the bot's
// MQL5 modules (mt5/ApexForexBot/Qml.mqh, Trail.mqh, News.mqh, Risk.mqh,
// converted by mql2cpp.ts) on commands read from stdin, one JSON line out per
// command. run-modules-mql.ts runs the website's TypeScript (lib/qml.ts,
// lib/qmlmodel.ts, lib/trail.ts, lib/news.ts, lib/core/risk.ts) on the same
// commands and compares the two.
//
// Commands:
//   candles <n>, then n lines "<time> <o> <h> <l> <c> <closed 0|1>"
//   qmls <k> <upTo>                                   AfbFindQmls
//   block <k> <bull 0|1> <zoneTop> <zoneBottom> <entryTime>   AfbBlockingQml
//   setups <k> <depthAtr> <bufferAtr> <maxWait> <step>        AfbFindQmlSetups
//   trail <long 0|1> <entry> <stop> <r> <m>, then m lines "<high> <low>"
//   news <file>                                       AfbParseCalendar
//   near <symbol> <enabled> <before> <after> <highOnly> <now>  AfbNewsNear, AfbHeldUntil
//   hours <symbol> <enabled> <currencies> <all> <until> <nowMs>   AfbHoursHoldAt
//   risk <buy> <entry> <stop> <tp> <equity> <dayStart> <peak> <open> <onSymbol> <halted> <maxOpen> <daily> <dd>
#include "modules_prelude.h"
#include "Qml.gen.h"
#include "News.gen.h"
#include "Risk.gen.h"
#include "Hours.gen.h"

#include <fstream>
#include <iostream>
#include <sstream>

static void num(std::string &o, double x)
{
    if (std::isnan(x)) { o += "\"nan\""; return; }
    if (std::isinf(x)) { o += x > 0 ? "\"inf\"" : "\"-inf\""; return; }
    char b[40];
    std::snprintf(b, sizeof b, "%.17g", x);
    o += b;
}

static void str(std::string &o, const std::string &s)
{
    o += '"';
    for (char ch : s) {
        const unsigned char u = static_cast<unsigned char>(ch);
        if (ch == '"' || ch == '\\') { o += '\\'; o += ch; }
        else if (u < 0x20) { char b[8]; std::snprintf(b, sizeof b, "\\u%04x", u); o += b; }
        else o += ch;
    }
    o += '"';
}

static void key(std::string &o, const char *k, bool first = false)
{
    if (!first) o += ',';
    o += '"';
    o += k;
    o += "\":";
}

int main()
{
    std::ios::sync_with_stdio(false);
    MqlArray<SbtCandle> candles;
    MqlArray<AfbNewsEvent> news;
    std::string line;
    while (std::getline(std::cin, line)) {
        std::istringstream in(line);
        std::string cmd;
        in >> cmd;
        std::string o;
        if (cmd.empty() || cmd[0] == '#') continue;
        if (cmd == "candles") {
            int n = 0;
            in >> n;
            ArrayResize(candles, n);
            for (int i = 0; i < n; i++) {
                std::getline(std::cin, line);
                std::istringstream c(line);
                int closed = 1;
                c >> candles[i].openTime >> candles[i].open >> candles[i].high >> candles[i].low >> candles[i].close >> closed;
                candles[i].volume = 0;
                candles[i].closed = closed != 0;
            }
            continue;
        }
        if (cmd == "qmls") {
            int k, upTo;
            in >> k >> upTo;
            MqlArray<AfbQml> out;
            AfbFindQmls(candles, k, upTo, out);
            o = "[";
            for (int i = 0; i < ArraySize(out); i++) {
                if (i) o += ',';
                o += '{';
                key(o, "bullish", true); o += out[i].bullish ? "true" : "false";
                key(o, "level"); num(o, out[i].level);
                key(o, "time"); o += std::to_string(out[i].time);
                key(o, "head"); num(o, out[i].head);
                key(o, "headTime"); o += std::to_string(out[i].headTime);
                key(o, "known"); o += std::to_string(out[i].known);
                key(o, "ended"); o += std::to_string(out[i].ended);
                o += '}';
            }
            o += ']';
        } else if (cmd == "block") {
            int k, bull;
            double top, bottom;
            long long entry;
            in >> k >> bull >> top >> bottom >> entry;
            AfbQml q;
            bool found = AfbBlockingQml(candles, k, bull != 0, top, bottom, entry, q);
            if (!found) o = "null";
            else {
                o = "{";
                key(o, "bullish", true); o += q.bullish ? "true" : "false";
                key(o, "level"); num(o, q.level);
                key(o, "time"); o += std::to_string(q.time);
                key(o, "head"); num(o, q.head);
                key(o, "known"); o += std::to_string(q.known);
                key(o, "ended"); o += std::to_string(q.ended);
                o += '}';
            }
        } else if (cmd == "setups") {
            AfbQmlOptions opt;
            in >> opt.k >> opt.depthAtr >> opt.bufferAtr >> opt.maxWait >> opt.step;
            MqlArray<AfbQmlSetup> out;
            AfbFindQmlSetups(candles, opt, out);
            o = "[";
            for (int i = 0; i < ArraySize(out); i++) {
                const AfbQmlSetup &q = out[i];
                if (i) o += ',';
                o += '{';
                key(o, "id", true); str(o, q.id);
                key(o, "bullish"); o += q.bullish ? "true" : "false";
                key(o, "head"); num(o, q.head);
                key(o, "headTime"); o += std::to_string(q.headTime);
                key(o, "shiftLevel"); num(o, q.shiftLevel);
                key(o, "shiftLevelTime"); o += std::to_string(q.shiftLevelTime);
                key(o, "shiftTime"); o += std::to_string(q.shiftTime);
                key(o, "qml"); num(o, q.qml);
                key(o, "breaker"); o += "["; num(o, q.breakerTop); o += ','; num(o, q.breakerBottom); o += ',' + std::to_string(q.breakerTime) + "]";
                key(o, "shoulder"); o += "["; num(o, q.shoulderTop); o += ','; num(o, q.shoulderBottom); o += ',' + std::to_string(q.shoulderTime) + "]";
                key(o, "status"); o += std::to_string(q.status);
                key(o, "touched"); o += q.touched ? "true" : "false";
                key(o, "extreme"); num(o, q.extreme);
                key(o, "golden");
                if (q.hasGolden) { o += "["; num(o, q.goldenTop); o += ','; num(o, q.goldenBottom); o += "]"; } else o += "null";
                key(o, "aligned");
                if (q.hasAligned) { o += "["; num(o, q.alignedTop); o += ','; num(o, q.alignedBottom); o += "]"; } else o += "null";
                key(o, "triggerTime"); o += std::to_string(q.triggerTime);
                key(o, "entryTime"); o += std::to_string(q.entryTime);
                key(o, "entry"); num(o, q.entry);
                key(o, "stop"); num(o, q.stop);
                key(o, "target"); num(o, q.target);
                key(o, "note"); str(o, q.note);
                o += '}';
            }
            o += ']';
        } else if (cmd == "trail") {
            int isLong, m;
            double entry, stop, r;
            in >> isLong >> entry >> stop >> r >> m;
            AfbTrail t;
            bool ok = AfbStartTrail(entry, stop, t);
            o = "{";
            key(o, "ok", true); o += ok ? "true" : "false";
            key(o, "steps"); o += '[';
            for (int i = 0; i < m; i++) {
                std::getline(std::cin, line);
                std::istringstream s(line);
                double high, low;
                s >> high >> low;
                if (!ok) continue;
                int event = 0;
                stop = AfbTrailStop(isLong != 0, entry, stop, t, high, low, r, event);
                if (i) o += ',';
                o += '[';
                num(o, stop); o += ',' + std::to_string(event) + ','; num(o, t.best); o += ',' + std::to_string(t.locked);
                double at = 0;
                bool active = false, beyond = false;
                bool line_ = AfbTrailLine(isLong != 0, entry, isLong ? entry + 3 * (entry - t.first) : entry - 3 * (t.first - entry), t, r, at, active, beyond);
                o += ',';
                if (line_) { o += '['; num(o, at); o += std::string(",") + (active ? "true" : "false") + "," + (beyond ? "true" : "false") + "]"; } else o += "null";
                o += ']';
            }
            o += "]}";
        } else if (cmd == "news") {
            std::string file;
            in >> file;
            std::ifstream f(file, std::ios::binary);
            std::stringstream buf;
            buf << f.rdbuf();
            string body = buf.str();
            bool ok = AfbParseCalendar(body, news);
            if (!ok) o = "null";
            else {
                o = "[";
                for (int i = 0; i < ArraySize(news); i++) {
                    if (i) o += ',';
                    o += '{';
                    key(o, "time", true); o += std::to_string(news[i].time);
                    key(o, "currency"); str(o, news[i].currency);
                    key(o, "impact"); str(o, news[i].high ? "high" : "medium");
                    key(o, "title"); str(o, news[i].title);
                    o += '}';
                }
                o += ']';
            }
        } else if (cmd == "near") {
            std::string symbol;
            AfbNewsRules rules;
            int enabled, highOnly;
            long long now;
            in >> symbol >> enabled >> rules.beforeMinutes >> rules.afterMinutes >> highOnly >> now;
            rules.enabled = enabled != 0;
            rules.highOnly = highOnly != 0;
            int at = AfbNewsNear(news, symbol, rules, now);
            long long until = AfbHeldUntil(news, symbol, rules, now);
            o = "[" + std::to_string(at) + "," + std::to_string(until) + "]";
            if (at >= 0) {
                o.pop_back();
                o += ',';
                str(o, AfbHeldText(news[at], symbol, rules));
                o += ']';
            }
        } else if (cmd == "hours") {
            std::string symbol, currencies, all, until;
            int enabled;
            long long now;
            in >> symbol >> enabled >> currencies >> all >> until >> now;
            str(o, AfbHoursHoldAt(symbol, enabled != 0, currencies, all, until, now));
        } else if (cmd == "risk") {
            int buy, open, onSymbol, halted;
            double entry, stop, tp;
            AfbAccountView view;
            AfbRiskSettings settings;
            in >> buy >> entry >> stop >> tp >> view.equity >> view.dayStartEquity >> view.peakEquity >> open >> onSymbol >> halted
               >> settings.maxOpenPositions >> settings.maxDailyLossPct >> settings.maxDrawdownPct;
            view.openPositions = open;
            view.positionOnSymbol = onSymbol != 0;
            view.halted = halted != 0;
            view.freeMargin = view.equity;
            AfbLotInfo info;
            info.lossPerLot = 100;
            info.marginPerLot = 1000;
            info.volumeMin = 0.01;
            info.volumeMax = 100;
            info.volumeStep = 0.01;
            AfbRiskDecision d;
            AfbEvaluate(true, buy != 0, "", entry, stop, tp, view, settings, info, d);
            o = "{";
            key(o, "checks", true); str(o, d.checks);
            key(o, "rewardRisk"); num(o, d.rewardRisk);
            o += '}';
        } else {
            std::cerr << "unknown command: " << cmd << "\n";
            return 2;
        }
        std::cout << o << "\n";
    }
    return 0;
}
