// SPDX-License-Identifier: GPL-3.0-or-later
//
// The MQL5 side of the SBT parity test: the same commands as
// parity/sbt_driver.cpp and exactly the same JSON, from the MQL5 engine
// (mt5/ApexForexBot/Sbt.mqh, turned into C++ by parity/mql/mql2cpp.ts and
// built against parity/mql/mql_prelude.h), through the API the Expert
// Advisor uses (CSbtEngine, its public setups[] / arrays[] / swings[], the
// Sbt* free functions). parity/mql/run-parity-mql.ts compares the two.
//
// Built by run-parity-mql.ts (g++ -std=c++17 -O2 -ffp-contract=off, with
// -Iparity/mql -Iparity/build/mql) into parity/build/mql/sbt_mql_driver.
//
// The commands of sbt_driver.cpp (scenario, set, digest, start, close, form,
// live, prefix, reset, end, sort, ic), and:
//   copy                    the engine is replaced by a new CSbtEngine that
//                           was used for something else first, then filled by
//                           CopyFrom(old); no step and no digest (the output
//                           must not change)
//   set areaFullWick 0|1    the website's option (the area of 1 to the whole
//                           wick); printed in the settings only when on
//   set wickTest 0|1        the website's option (a wick into the zone is the
//                           test); printed in the settings only when on
//   set testAfterLeave 0|1  the website's option (the first test after the
//                           price left the zone); printed only when on
//   set nextAfterClose 0|1  the website's option (the next model at once after
//                           a close); printed only when on
//   set stopEndsStructure 0|1  the website's option (a stop ends the
//                           structure); printed only when on
//   set twoCandleShift 0|1  the website's option (two candles through
//                           Level 2 end the structure); printed only when on
//   set pdFirstTest 0|1     the website's option (a mitigated previous PD
//                           array is not traded again, Models 9 and 10);
//                           printed only when on, and a setup's "pdMitigated"
//                           only when true
//   set level3Follows 0|1   the website's option (Level 3 moves with a new
//                           extreme until the test, the target is the leg's
//                           furthest body); printed only when on
//   set fiveWaves 0|1       the website's option (five waves against the
//                           trend end it; the fifth wave's break is traded);
//                           printed only when on, a setup's "waves" only when
//                           true, and the final state then has "waves" (the
//                           count) and "waveShift" (the newest five-wave
//                           break, or null)
//   release                 every setup entered now is released
//                           (CSbtEngine::Release) at the newest closed
//                           candle's time, as the TypeScript harness does
//   releasestop             the same, closed at the account's stop
//                           (stopEndsStructure: that ends the structure)
//   set stopFarEdge 0|1     the website's option; "stopFarEdge" is printed in
//                           the settings only when it is on (the TypeScript
//                           harness prints it only when it was given)
//   set zoneAtTwo 0|1       the website's option (the area of 2 at Level 2);
//                           printed only when on
//   set blockExtreme 0|1    the website's option (the order block of Models 4 and
//                           5 at the extreme candle); printed only when on
//   set stopNearest 0|1     the website's option, with stopFarEdge (the stop
//                           beyond the nearest structure); printed only when
//                           on, a setup's "previousKind" only when set
// Every double is printed with %.17g, so it reads back exactly. A division
// by zero (also 0/0) stops the driver, as it stops an MQL5 program.
#include "mql_prelude.h"

#include "Sbt.gen.h"

#include <cfenv>
#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <memory>
#include <sstream>
#include <string>
#include <vector>

namespace {

void num(std::string &o, double x)
{
    if (std::isnan(x)) {
        o += "\"nan\"";
        return;
    }
    if (std::isinf(x)) {
        o += x > 0 ? "\"inf\"" : "\"-inf\"";
        return;
    }
    char b[40];
    std::snprintf(b, sizeof b, "%.17g", x);
    o += b;
}

void integer(std::string &o, long long x) { o += std::to_string(x); }
void boolean(std::string &o, bool x) { o += x ? "true" : "false"; }

void str(std::string &o, const std::string &s)
{
    o += '"';
    for (char ch : s) {
        const unsigned char u = static_cast<unsigned char>(ch);
        if (ch == '"' || ch == '\\') {
            o += '\\';
            o += ch;
        } else if (u < 0x20) {
            char b[8];
            std::snprintf(b, sizeof b, "\\u%04x", u);
            o += b;
        } else {
            o += ch;
        }
    }
    o += '"';
}

// "key": (with the comma before every key but the first)
struct Obj
{
    std::string &o;
    bool first = true;
    explicit Obj(std::string &out) : o(out) { o += '{'; }
    std::string &key(const char *k)
    {
        if (!first)
            o += ',';
        first = false;
        o += '"';
        o += k;
        o += "\":";
        return o;
    }
    void close() { o += '}'; }
};

void point(std::string &o, const SbtPoint &p)
{
    Obj j(o);
    integer(j.key("time"), p.time);
    num(j.key("price"), p.price);
    integer(j.key("index"), p.index);
    j.close();
}

const char *kindName(ENUM_SBT_PD k)
{
    switch (k) {
    case SBT_PD_GAP: return "fvg";
    case SBT_PD_OB: return "order_block";
    case SBT_PD_ZONE: return "zone";
    }
    return "?";
}

void pdArray(std::string &o, const SbtPdArray &a)
{
    Obj j(o);
    str(j.key("kind"), kindName(a.kind));
    boolean(j.key("bullish"), a.bullish);
    num(j.key("top"), a.top);
    num(j.key("bottom"), a.bottom);
    integer(j.key("time"), a.time);
    integer(j.key("index"), a.index);
    integer(j.key("formed"), a.formed);
    boolean(j.key("broken"), a.broken);
    boolean(j.key("filled"), a.filled);
    boolean(j.key("touched"), a.touched);
    j.close();
}

void setup(std::string &o, const SbtSetup &s)
{
    Obj j(o);
    str(j.key("id"), s.id);
    integer(j.key("model"), s.model);
    integer(j.key("pullbackIndex"), s.pullbackIndex);
    integer(j.key("obCandidate"), s.obCandidate);
    boolean(j.key("induced"), s.induced);
    boolean(j.key("inducedByOb"), s.inducedByOb);
    point(j.key("inducement"), s.inducement);
    num(j.key("inducementTop"), s.inducementTop);
    num(j.key("inducementBottom"), s.inducementBottom);
    boolean(j.key("pdTouched"), s.pdTouched);
    boolean(j.key("closedOutside"), s.closedOutside);
    boolean(j.key("testedOnce"), s.testedOnce);
    if (s.pdMitigated)
        boolean(j.key("pdMitigated"), s.pdMitigated);
    if (s.waves)
        boolean(j.key("waves"), s.waves);
    num(j.key("gapTop"), s.gapTop);
    num(j.key("gapBottom"), s.gapBottom);
    integer(j.key("gapTime"), s.gapTime);
    num(j.key("previousTop"), s.previousTop);
    num(j.key("previousBottom"), s.previousBottom);
    integer(j.key("previousTime"), s.previousTime);
    if (s.previousKind != "")
        str(j.key("previousKind"), s.previousKind);
    point(j.key("demand"), s.demand);
    num(j.key("demandLow"), s.demandLow);
    num(j.key("demandHigh"), s.demandHigh);
    str(j.key("direction"), SbtDirectionName(s.direction));
    point(j.key("level1"), s.level1);
    point(j.key("level2"), s.level2);
    point(j.key("bos"), s.bos);
    point(j.key("level3"), s.level3);
    num(j.key("level3Body"), s.level3Body);
    boolean(j.key("level3Confirmed"), s.level3Confirmed);
    num(j.key("zoneTop"), s.zoneTop);
    num(j.key("zoneBottom"), s.zoneBottom);
    integer(j.key("zoneTime"), s.zoneTime);
    str(j.key("status"), SbtStatusName(s.status));
    str(j.key("note"), s.note);
    point(j.key("retest"), s.retest);
    boolean(j.key("intrabar"), s.intrabar);
    num(j.key("entry"), s.entry);
    integer(j.key("entryTime"), s.entryTime);
    num(j.key("stop"), s.stop);
    num(j.key("target"), s.target);
    num(j.key("rewardRisk"), s.rewardRisk);
    boolean(j.key("historical"), s.historical);
    std::string &c = j.key("confirmations");
    c += '[';
    for (int i = 0; i < ArraySize(s.confirmations); ++i) {
        if (i)
            c += ',';
        pdArray(c, s.confirmations[i]);
    }
    c += ']';
    integer(j.key("updated"), s.updated);
    integer(j.key("outcomeTime"), s.outcomeTime);
    boolean(j.key("standby"), s.standby);
    integer(j.key("leftFor"), s.leftFor);
    integer(j.key("shiftedFrom"), s.shiftedFrom);
    boolean(j.key("shiftedOnStop"), s.shiftedOnStop);
    integer(j.key("handedTo"), s.handedTo);
    num(j.key("mitigation"), s.mitigation);
    boolean(j.key("swept"), s.swept);
    num(j.key("sweepExtreme"), s.sweepExtreme);
    j.close();
}

void validation(std::string &o, const SbtValidation &v)
{
    Obj j(o);
    str(j.key("direction"), SbtDirectionName(v.direction));
    integer(j.key("time"), v.time);
    integer(j.key("level1Time"), v.level1Time);
    boolean(j.key("passed"), v.passed);
    integer(j.key("pattern"), v.pattern);
    boolean(j.key("trend"), v.trend);
    num(j.key("previousLevel2"), v.previousLevel2);
    boolean(j.key("momentumShift"), v.momentumShift);
    num(j.key("msHigh"), v.msHigh);
    num(j.key("msLow"), v.msLow);
    str(j.key("reason"), v.reason);
    j.close();
}

void settings(std::string &o, const SbtSettings &s)
{
    Obj j(o);
    integer(j.key("swingStrength"), s.swingStrength);
    boolean(j.key("zoneBody"), s.zoneBody);
    num(j.key("stopBufferAtr"), s.stopBufferAtr);
    boolean(j.key("model1"), s.model1);
    boolean(j.key("model2"), s.model2);
    boolean(j.key("model3"), s.model3);
    boolean(j.key("model4"), s.model4);
    boolean(j.key("model5"), s.model5);
    boolean(j.key("model7a"), s.model7a);
    boolean(j.key("model7b"), s.model7b);
    boolean(j.key("model8a"), s.model8a);
    boolean(j.key("model8b"), s.model8b);
    boolean(j.key("model9"), s.model9);
    boolean(j.key("model10"), s.model10);
    boolean(j.key("conditions"), s.conditions);
    boolean(j.key("modelOrder"), s.modelOrder);
    boolean(j.key("validation"), s.validation);
    num(j.key("minCorrectionAtr"), s.minCorrectionAtr);
    boolean(j.key("strictImpulse"), s.strictImpulse);
    boolean(j.key("requirePdArray"), s.requirePdArray);
    boolean(j.key("touchEntry"), s.touchEntry);
    num(j.key("pdDistanceAtr"), s.pdDistanceAtr);
    num(j.key("displacementAtr"), s.displacementAtr);
    num(j.key("minGapAtr"), s.minGapAtr);
    integer(j.key("maxArmedCandles"), s.maxArmedCandles);
    num(j.key("fixedStop"), s.fixedStop);
    num(j.key("fixedTarget"), s.fixedTarget);
    integer(j.key("keepFinished"), s.keepFinished);
    if (s.stopFarEdge)
        boolean(j.key("stopFarEdge"), s.stopFarEdge);
    if (s.zoneAtTwo)
        boolean(j.key("zoneAtTwo"), s.zoneAtTwo);
    if (s.blockExtreme)
        boolean(j.key("blockExtreme"), s.blockExtreme);
    if (s.stopNearest)
        boolean(j.key("stopNearest"), s.stopNearest);
    if (s.areaFullWick)
        boolean(j.key("areaFullWick"), s.areaFullWick);
    if (s.wickTest)
        boolean(j.key("wickTest"), s.wickTest);
    if (s.testAfterLeave)
        boolean(j.key("testAfterLeave"), s.testAfterLeave);
    if (s.nextAfterClose)
        boolean(j.key("nextAfterClose"), s.nextAfterClose);
    if (s.stopEndsStructure)
        boolean(j.key("stopEndsStructure"), s.stopEndsStructure);
    if (s.twoCandleShift)
        boolean(j.key("twoCandleShift"), s.twoCandleShift);
    if (s.pdFirstTest)
        boolean(j.key("pdFirstTest"), s.pdFirstTest);
    if (s.level3Follows)
        boolean(j.key("level3Follows"), s.level3Follows);
    if (s.fiveWaves)
        boolean(j.key("fiveWaves"), s.fiveWaves);
    j.close();
}

bool setSetting(SbtSettings &s, const std::string &key, const std::string &value)
{
    const double d = std::strtod(value.c_str(), nullptr);
    const int i = int(std::strtol(value.c_str(), nullptr, 10));
    const bool b = value == "1" || value == "true";
    if (key == "swingStrength") s.swingStrength = i;
    else if (key == "zoneBody") s.zoneBody = b;
    else if (key == "stopBufferAtr") s.stopBufferAtr = d;
    else if (key == "stopFarEdge") s.stopFarEdge = b;
    else if (key == "zoneAtTwo") s.zoneAtTwo = b;
    else if (key == "blockExtreme") s.blockExtreme = b;
    else if (key == "stopNearest") s.stopNearest = b;
    else if (key == "areaFullWick") s.areaFullWick = b;
    else if (key == "wickTest") s.wickTest = b;
    else if (key == "testAfterLeave") s.testAfterLeave = b;
    else if (key == "nextAfterClose") s.nextAfterClose = b;
    else if (key == "stopEndsStructure") s.stopEndsStructure = b;
    else if (key == "twoCandleShift") s.twoCandleShift = b;
    else if (key == "pdFirstTest") s.pdFirstTest = b;
    else if (key == "level3Follows") s.level3Follows = b;
    else if (key == "fiveWaves") s.fiveWaves = b;
    else if (key == "model1") s.model1 = b;
    else if (key == "model2") s.model2 = b;
    else if (key == "model3") s.model3 = b;
    else if (key == "model4") s.model4 = b;
    else if (key == "model5") s.model5 = b;
    else if (key == "model7a") s.model7a = b;
    else if (key == "model7b") s.model7b = b;
    else if (key == "model8a") s.model8a = b;
    else if (key == "model8b") s.model8b = b;
    else if (key == "model9") s.model9 = b;
    else if (key == "model10") s.model10 = b;
    else if (key == "conditions") s.conditions = b;
    else if (key == "modelOrder") s.modelOrder = b;
    else if (key == "validation") s.validation = b;
    else if (key == "minCorrectionAtr") s.minCorrectionAtr = d;
    else if (key == "strictImpulse") s.strictImpulse = b;
    else if (key == "requirePdArray") s.requirePdArray = b;
    else if (key == "touchEntry") s.touchEntry = b;
    else if (key == "pdDistanceAtr") s.pdDistanceAtr = d;
    else if (key == "displacementAtr") s.displacementAtr = d;
    else if (key == "minGapAtr") s.minGapAtr = d;
    else if (key == "maxArmedCandles") s.maxArmedCandles = i;
    else if (key == "fixedStop") s.fixedStop = d;
    else if (key == "fixedTarget") s.fixedTarget = d;
    else if (key == "keepFinished") s.keepFinished = i;
    else return false;
    return true;
}

SbtCandle readCandle(std::istringstream &in)
{
    SbtCandle c;
    std::string t, o, h, l, cl, v;
    in >> t >> o >> h >> l >> cl >> v;
    c.openTime = std::strtoll(t.c_str(), nullptr, 10);
    c.open = std::strtod(o.c_str(), nullptr);
    c.high = std::strtod(h.c_str(), nullptr);
    c.low = std::strtod(l.c_str(), nullptr);
    c.close = std::strtod(cl.c_str(), nullptr);
    c.volume = std::strtod(v.c_str(), nullptr);
    return c;
}

void digestOf(std::string &o, CSbtEngine &e)
{
    o += '[';
    integer(o, e.ClosedCount());
    o += ',';
    num(o, e.Atr());
    o += ',';
    integer(o, e.LastTime());
    SbtPoint p[4];
    e.Candidate(SBT_BULLISH, p[0]);
    e.Candidate(SBT_BEARISH, p[1]);
    e.Leg(SBT_BULLISH, p[2]);
    e.Leg(SBT_BEARISH, p[3]);
    for (const SbtPoint &q : p) {
        o += ',';
        integer(o, q.time);
        o += ',';
        num(o, q.price);
        o += ',';
        integer(o, q.index);
    }
    o += ',';
    integer(o, ArraySize(e.setups));
    o += ',';
    integer(o, ArraySize(e.arrays));
    o += ',';
    integer(o, ArraySize(e.swings));
    SbtValidation v;
    e.GetValidation(v);
    o += ',';
    integer(o, v.time);
    o += ']';
}

// A new engine for 'copy', used for something else first: whatever
// CopyFrom forgot would keep this engine's state (not a new engine's
// defaults, which might happen to be right).
std::unique_ptr<CSbtEngine> usedEngine(bool live)
{
    auto e = std::make_unique<CSbtEngine>();
    SbtSettings other;
    other.swingStrength = 5;
    other.zoneBody = true;
    other.stopBufferAtr = 0.7;
    other.stopFarEdge = true;
    other.zoneAtTwo = true;
    other.blockExtreme = true;
    other.stopNearest = true;
    other.areaFullWick = true;
    other.wickTest = true;
    other.testAfterLeave = true;
    other.nextAfterClose = true;
    other.stopEndsStructure = true;
    other.twoCandleShift = true;
    other.pdFirstTest = true;
    other.level3Follows = true;
    other.fiveWaves = true;
    other.model1 = false;
    other.model3 = false;
    other.model9 = false;
    other.conditions = false;
    other.modelOrder = false;
    other.validation = false;
    other.minCorrectionAtr = 0.3;
    other.strictImpulse = false;
    other.requirePdArray = true;
    other.touchEntry = false;
    other.pdDistanceAtr = 4;
    other.displacementAtr = 0.4;
    other.minGapAtr = 0.01;
    other.maxArmedCandles = 9;
    other.fixedStop = 0.3;
    other.fixedTarget = 0.9;
    other.keepFinished = 3;
    e->Init(other);
    e->SetIdPrefix("used:");
    e->SetLive(!live);
    MqlArray<SbtEvent> list;
    double p = 50;
    for (int i = 0; i < 160; ++i) {
        SbtCandle c;
        c.openTime = 4000000000000LL + i * 60000LL;
        const double step = (i / 7) % 2 == 0 ? 0.9 : -0.8;
        c.open = p;
        c.close = p + step + ((i % 3) - 1) * 0.35;
        c.high = (c.open > c.close ? c.open : c.close) + 0.2 + (i % 4) * 0.1;
        c.low = (c.open < c.close ? c.open : c.close) - 0.2 - (i % 5) * 0.1;
        p = c.close;
        if (i % 11 == 0) {
            SbtCandle f = c;
            f.closed = false;
            e->Forming(f, list);
        }
        e->Close(c, list);
    }
    return e;
}

} // namespace

int main()
{
    // MQL5 stops a program on a division by zero, floating-point too.
    feenableexcept(FE_DIVBYZERO | FE_INVALID);
    std::ios::sync_with_stdio(false);
    std::string line;
    std::string name;
    SbtSettings cfg;
    bool digest = false;
    std::unique_ptr<CSbtEngine> engine;
    std::string events, digests;
    int step = 0;
    bool firstEvent = true, firstDigest = true;
    MqlArray<SbtEvent> list;
    const auto record = [&](const MqlArray<SbtEvent> &got) {
        for (int k = 0; k < ArraySize(got); ++k) {
            const SbtEvent &ev = got[k];
            if (!firstEvent)
                events += ',';
            firstEvent = false;
            Obj j(events);
            integer(j.key("step"), step);
            str(j.key("kind"), ev.kind);
            boolean(j.key("live"), ev.live);
            setup(j.key("setup"), ev.setup);
            j.close();
        }
    };
    while (std::getline(std::cin, line)) {
        if (line.empty() || line[0] == '#')
            continue;
        std::istringstream in(line);
        std::string cmd;
        in >> cmd;
        if (cmd == "scenario") {
            std::getline(in >> std::ws, name);
            cfg = SbtSettings();
            digest = false;
            engine.reset();
            events.clear();
            digests.clear();
            step = 0;
            firstEvent = firstDigest = true;
        } else if (cmd == "set") {
            std::string key, value;
            in >> key >> value;
            if (!setSetting(cfg, key, value)) {
                std::fprintf(stderr, "unknown setting %s\n", key.c_str());
                return 2;
            }
        } else if (cmd == "digest") {
            int d = 0;
            in >> d;
            digest = d != 0;
        } else if (cmd == "start") {
            engine = std::make_unique<CSbtEngine>();
            engine->Init(cfg);
        } else if (cmd == "sort") {
            // std::sort of these keys by |k|, as the engine sorts its
            // confirmations: SbtStdSort on |k|.
            MqlArray<SbtSortItem> items;
            std::string k;
            while (in >> k) {
                const int n = ArraySize(items);
                ArrayResize(items, n + 1);
                items[n].key = MathAbs(std::strtod(k.c_str(), nullptr));
                items[n].index = n;
            }
            SbtStdSort(items);
            std::string o = "{\"sort\":[";
            for (int i = 0; i < ArraySize(items); ++i) {
                if (i)
                    o += ',';
                integer(o, items[i].index);
            }
            o += "]}\n";
            std::fwrite(o.data(), 1, o.size(), stdout);
        } else if (cmd == "ic") {
            // ic <turn> <last> <bullish 0|1> <strict 0|1> <o h l c>...: SbtImpulseCorrection
            int turn = 0, last = 0, bull = 0, strict = 0;
            in >> turn >> last >> bull >> strict;
            MqlArray<SbtCandle> c;
            std::string o, h, l, cl;
            while (in >> o >> h >> l >> cl) {
                const int n = ArraySize(c);
                ArrayResize(c, n + 1);
                c[n].open = std::strtod(o.c_str(), nullptr);
                c[n].high = std::strtod(h.c_str(), nullptr);
                c[n].low = std::strtod(l.c_str(), nullptr);
                c[n].close = std::strtod(cl.c_str(), nullptr);
            }
            std::string out = "{\"ic\":";
            integer(out, SbtImpulseCorrection(c, turn, last, bull != 0, strict != 0));
            out += "}\n";
            std::fwrite(out.data(), 1, out.size(), stdout);
        } else if (cmd == "end") {
            if (!engine) {
                std::fprintf(stderr, "end without start in %s\n", name.c_str());
                return 2;
            }
            CSbtEngine &e = *engine;
            std::string o = "{\"name\":";
            str(o, name);
            o += ",\"events\":[" + events + "]";
            o += ",\"digest\":[" + digests + "]";
            o += ",\"final\":";
            Obj f(o);
            std::string &ss = f.key("setups");
            ss += '[';
            for (int i = 0; i < ArraySize(e.setups); ++i) {
                if (i)
                    ss += ',';
                setup(ss, e.setups[i]);
            }
            ss += ']';
            std::string &pa = f.key("pdArrays");
            pa += '[';
            for (int i = 0; i < ArraySize(e.arrays); ++i) {
                if (i)
                    pa += ',';
                pdArray(pa, e.arrays[i]);
            }
            pa += ']';
            std::string &sw = f.key("swings");
            sw += '[';
            for (int i = 0; i < ArraySize(e.swings); ++i) {
                if (i)
                    sw += ',';
                Obj w(sw);
                point(w.key("point"), e.swings[i].point);
                boolean(w.key("high"), e.swings[i].high);
                w.close();
            }
            sw += ']';
            SbtValidation v;
            e.GetValidation(v);
            validation(f.key("validation"), v);
            SbtPoint p;
            e.Candidate(SBT_BULLISH, p);
            point(f.key("candidateBullish"), p);
            e.Candidate(SBT_BEARISH, p);
            point(f.key("candidateBearish"), p);
            e.Leg(SBT_BULLISH, p);
            point(f.key("legBullish"), p);
            e.Leg(SBT_BEARISH, p);
            point(f.key("legBearish"), p);
            num(f.key("atr"), e.Atr());
            integer(f.key("lastTime"), e.LastTime());
            integer(f.key("closedCount"), e.ClosedCount());
            boolean(f.key("live"), e.Live());
            SbtSettings s;
            e.GetSettings(s);
            if (s.fiveWaves) {
                // The website's fiveWaves: the count and the newest five-wave break.
                int trend = 0, stage = 0;
                SbtPoint origin, wave1, wave2, wave3, wave4, running, bos;
                e.GetWaves(trend, stage, origin, wave1, wave2, wave3, running);
                {
                    Obj w(f.key("waves"));
                    integer(w.key("trend"), trend);
                    integer(w.key("stage"), stage);
                    point(w.key("origin"), origin);
                    point(w.key("wave1"), wave1);
                    point(w.key("wave2"), wave2);
                    point(w.key("wave3"), wave3);
                    point(w.key("running"), running);
                    w.close();
                }
                ENUM_SBT_DIRECTION way = SBT_BULLISH;
                if (e.GetWaveShift(way, origin, wave1, wave2, wave3, wave4, bos)) {
                    Obj w(f.key("waveShift"));
                    str(w.key("direction"), SbtDirectionName(way));
                    point(w.key("origin"), origin);
                    point(w.key("wave1"), wave1);
                    point(w.key("wave2"), wave2);
                    point(w.key("wave3"), wave3);
                    point(w.key("wave4"), wave4);
                    point(w.key("bos"), bos);
                    w.close();
                } else {
                    f.key("waveShift") += "null";
                }
            }
            settings(f.key("settings"), s);
            f.close();
            o += "}\n";
            std::fwrite(o.data(), 1, o.size(), stdout);
            engine.reset();
        } else {
            if (!engine) {
                std::fprintf(stderr, "'%s' before start in %s\n", cmd.c_str(), name.c_str());
                return 2;
            }
            if (cmd == "copy") {
                std::unique_ptr<CSbtEngine> copy = usedEngine(engine->Live());
                copy->CopyFrom(*engine);
                engine = std::move(copy); // the original is gone
                continue;                 // not a step: no digest
            }
            if (cmd == "close") {
                engine->Close(readCandle(in), list);
                record(list);
            } else if (cmd == "form") {
                SbtCandle c = readCandle(in);
                int closed = 0;
                in >> closed;
                c.closed = closed != 0;
                engine->Forming(c, list);
                record(list);
            } else if (cmd == "live") {
                int l = 0;
                in >> l;
                engine->SetLive(l != 0);
            } else if (cmd == "prefix") {
                std::string p;
                in >> p;
                engine->SetIdPrefix(p);
            } else if (cmd == "reset") {
                engine->Reset();
            } else if (cmd == "release" || cmd == "releasestop") {
                for (int i = 0; i < ArraySize(engine->setups); ++i)
                    if (engine->setups[i].status == SBT_ENTERED)
                        engine->Release(engine->setups[i].id, engine->LastTime(), cmd == "releasestop");
            } else {
                std::fprintf(stderr, "unknown command %s\n", cmd.c_str());
                return 2;
            }
            if (digest) {
                if (!firstDigest)
                    digests += ',';
                firstDigest = false;
                digestOf(digests, *engine);
            }
            ++step;
        }
    }
    return 0;
}
