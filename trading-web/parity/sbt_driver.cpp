// SPDX-License-Identifier: GPL-3.0-or-later
//
// The C++ side of the SBT parity test: runs the C++ engine
// (applications/trading/core/sbt.cpp, unchanged) on scenarios read from
// stdin and prints what it did as JSON, one line per scenario. The
// TypeScript port (lib/sbt) runs the same scenarios in parity/harness.ts and
// parity/run-parity.ts compares the two field by field.
//
// Built by run-parity.ts:
//   g++ -std=c++17 -O2 -ffp-contract=off -I../applications/trading/core \
//       -I../applications/trading/skills parity/sbt_driver.cpp \
//       ../applications/trading/core/sbt.cpp -o parity/build/sbt_driver
//
// Input, one command per line (blank lines and '#' comments ignored):
//   scenario <name>                  start a scenario (default settings)
//   set <key> <value>                a Settings field (before 'start')
//   digest 0|1                       a state digest after every step
//   start                            create the engine with the settings
//   close <time> <o> <h> <l> <c> <v> Engine::close (a closed candle)
//   form <time> <o> <h> <l> <c> <v> <closed 0|1>   Engine::forming
//   live 0|1                         Engine::setLive
//   prefix [<text>]                  Engine::setIdPrefix (no text: "")
//   reset                            Engine::reset
//   end                              print the scenario's JSON line
//   sort <k1> <k2> ...               std::sort of these keys by |k| (prints
//                                    the order of their indexes): checks the
//                                    port of libstdc++'s std::sort
//   ic <turn> <last> <bull 0|1> <strict 0|1> <o h l c>...
//                                    impulseCorrection() on these candles
// Every double is printed with %.17g, so it reads back exactly.
#include "sbt.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <memory>
#include <sstream>
#include <string>
#include <vector>

using namespace Trading;
using namespace Trading::Sbt;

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

void point(std::string &o, const Point &p)
{
    Obj j(o);
    integer(j.key("time"), p.time);
    num(j.key("price"), p.price);
    integer(j.key("index"), p.index);
    j.close();
}

const char *kindName(PdKind k)
{
    switch (k) {
    case PdKind::FairValueGap: return "fvg";
    case PdKind::OrderBlock: return "order_block";
    case PdKind::Zone: return "zone";
    }
    return "?";
}

void pdArray(std::string &o, const PdArray &a)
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

void setup(std::string &o, const Setup &s)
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
    num(j.key("gapTop"), s.gapTop);
    num(j.key("gapBottom"), s.gapBottom);
    integer(j.key("gapTime"), s.gapTime);
    num(j.key("previousTop"), s.previousTop);
    num(j.key("previousBottom"), s.previousBottom);
    integer(j.key("previousTime"), s.previousTime);
    point(j.key("demand"), s.demand);
    num(j.key("demandLow"), s.demandLow);
    num(j.key("demandHigh"), s.demandHigh);
    str(j.key("direction"), directionName(s.direction));
    point(j.key("level1"), s.level1);
    point(j.key("level2"), s.level2);
    point(j.key("bos"), s.bos);
    point(j.key("level3"), s.level3);
    num(j.key("level3Body"), s.level3Body);
    boolean(j.key("level3Confirmed"), s.level3Confirmed);
    num(j.key("zoneTop"), s.zoneTop);
    num(j.key("zoneBottom"), s.zoneBottom);
    integer(j.key("zoneTime"), s.zoneTime);
    str(j.key("status"), statusName(s.status));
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
    for (size_t i = 0; i < s.confirmations.size(); ++i) {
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

void validation(std::string &o, const Validation &v)
{
    Obj j(o);
    str(j.key("direction"), directionName(v.direction));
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

void settings(std::string &o, const Settings &s)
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
    j.close();
}

bool setSetting(Settings &s, const std::string &key, const std::string &value)
{
    const double d = std::strtod(value.c_str(), nullptr);
    const int i = int(std::strtol(value.c_str(), nullptr, 10));
    const bool b = value == "1" || value == "true";
    if (key == "swingStrength") s.swingStrength = i;
    else if (key == "zoneBody") s.zoneBody = b;
    else if (key == "stopBufferAtr") s.stopBufferAtr = d;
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

Candle readCandle(std::istringstream &in)
{
    Candle c;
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

void digestOf(std::string &o, const Engine &e)
{
    o += '[';
    integer(o, e.closedCount());
    o += ',';
    num(o, e.atr());
    o += ',';
    integer(o, e.lastTime());
    for (const Point &p : {e.candidate(Direction::Bullish), e.candidate(Direction::Bearish), e.leg(Direction::Bullish),
                           e.leg(Direction::Bearish)}) {
        o += ',';
        integer(o, p.time);
        o += ',';
        num(o, p.price);
        o += ',';
        integer(o, p.index);
    }
    o += ',';
    integer(o, (long long)e.setups().size());
    o += ',';
    integer(o, (long long)e.pdArrays().size());
    o += ',';
    integer(o, (long long)e.swings().size());
    o += ',';
    integer(o, e.validation().time);
    o += ']';
}

struct Item
{
    double key;
    int index;
};

} // namespace

int main()
{
    std::ios::sync_with_stdio(false);
    std::string line;
    std::string name;
    Settings cfg;
    bool digest = false;
    std::unique_ptr<Engine> engine;
    std::string events, digests;
    int step = 0;
    bool firstEvent = true, firstDigest = true;
    const auto record = [&](const std::vector<Event> &list) {
        for (const Event &ev : list) {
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
            cfg = Settings();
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
            engine = std::make_unique<Engine>(cfg);
        } else if (cmd == "sort") {
            std::vector<Item> items;
            std::string k;
            while (in >> k)
                items.push_back({std::strtod(k.c_str(), nullptr), int(items.size())});
            std::sort(items.begin(), items.end(),
                      [](const Item &x, const Item &y) { return std::fabs(x.key) < std::fabs(y.key); });
            std::string o = "{\"sort\":[";
            for (size_t i = 0; i < items.size(); ++i) {
                if (i)
                    o += ',';
                integer(o, items[i].index);
            }
            o += "]}\n";
            std::fwrite(o.data(), 1, o.size(), stdout);
        } else if (cmd == "ic") {
            // ic <turn> <last> <bullish 0|1> <strict 0|1> <o h l c>...: impulseCorrection
            int turn = 0, last = 0, bull = 0, strict = 0;
            in >> turn >> last >> bull >> strict;
            std::vector<Candle> c;
            std::string o, h, l, cl;
            while (in >> o >> h >> l >> cl) {
                Candle x;
                x.open = std::strtod(o.c_str(), nullptr);
                x.high = std::strtod(h.c_str(), nullptr);
                x.low = std::strtod(l.c_str(), nullptr);
                x.close = std::strtod(cl.c_str(), nullptr);
                c.push_back(x);
            }
            std::string out = "{\"ic\":";
            integer(out, impulseCorrection(c, turn, last, bull != 0, strict != 0));
            out += "}\n";
            std::fwrite(out.data(), 1, out.size(), stdout);
        } else if (cmd == "end") {
            if (!engine) {
                std::fprintf(stderr, "end without start in %s\n", name.c_str());
                return 2;
            }
            const Engine &e = *engine;
            std::string o = "{\"name\":";
            str(o, name);
            o += ",\"events\":[" + events + "]";
            o += ",\"digest\":[" + digests + "]";
            o += ",\"final\":";
            Obj f(o);
            std::string &ss = f.key("setups");
            ss += '[';
            for (size_t i = 0; i < e.setups().size(); ++i) {
                if (i)
                    ss += ',';
                setup(ss, e.setups()[i]);
            }
            ss += ']';
            std::string &pa = f.key("pdArrays");
            pa += '[';
            for (size_t i = 0; i < e.pdArrays().size(); ++i) {
                if (i)
                    pa += ',';
                pdArray(pa, e.pdArrays()[i]);
            }
            pa += ']';
            std::string &sw = f.key("swings");
            sw += '[';
            for (size_t i = 0; i < e.swings().size(); ++i) {
                if (i)
                    sw += ',';
                Obj w(sw);
                point(w.key("point"), e.swings()[i].point);
                boolean(w.key("high"), e.swings()[i].high);
                w.close();
            }
            sw += ']';
            validation(f.key("validation"), e.validation());
            point(f.key("candidateBullish"), e.candidate(Direction::Bullish));
            point(f.key("candidateBearish"), e.candidate(Direction::Bearish));
            point(f.key("legBullish"), e.leg(Direction::Bullish));
            point(f.key("legBearish"), e.leg(Direction::Bearish));
            num(f.key("atr"), e.atr());
            integer(f.key("lastTime"), e.lastTime());
            integer(f.key("closedCount"), e.closedCount());
            boolean(f.key("live"), e.live());
            settings(f.key("settings"), e.settings());
            f.close();
            o += "}\n";
            std::fwrite(o.data(), 1, o.size(), stdout);
            engine.reset();
        } else {
            if (!engine) {
                std::fprintf(stderr, "'%s' before start in %s\n", cmd.c_str(), name.c_str());
                return 2;
            }
            if (cmd == "close") {
                record(engine->close(readCandle(in)));
            } else if (cmd == "form") {
                Candle c = readCandle(in);
                int closed = 0;
                in >> closed;
                c.closed = closed != 0;
                record(engine->forming(c));
            } else if (cmd == "live") {
                int l = 0;
                in >> l;
                engine->setLive(l != 0);
            } else if (cmd == "prefix") {
                std::string p;
                in >> p;
                engine->setIdPrefix(p);
            } else if (cmd == "reset") {
                engine->reset();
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
