// SPDX-License-Identifier: GPL-3.0-or-later
//
// Tests of the SBT Model 1 engine (core/sbt.cpp): bullish and bearish
// structures, the BOS, the Level 2 zone, retests, invalidations, PD arrays,
// entries at the next open and Level 3 targets. No framework; from
// applications/trading: tests/run-unit.sh sbt
//
// The bullish chart below is drawn by hand; the bearish one is the same chart
// turned upside down (mirror()), so both directions are held to the same
// numbers.
#include "../core/sbt.h"

#include <cmath>
#include <cstdio>
#include <string>
#include <vector>

using namespace Trading;
using namespace Trading::Sbt;

static int g_checks = 0;
static int g_failed = 0;

#define CHECK(cond) \
    do { \
        ++g_checks; \
        if (!(cond)) { \
            ++g_failed; \
            std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond); \
        } \
    } while (0)

#define NEAR(a, b, eps) \
    do { \
        ++g_checks; \
        const double near_a = (a), near_b = (b); \
        if (!(std::fabs(near_a - near_b) <= (eps))) { \
            ++g_failed; \
            std::printf("FAIL %s:%d: %s = %.10g, expected %.10g\n", __FILE__, __LINE__, #a, near_a, near_b); \
        } \
    } while (0)

static Candle bar(int i, double o, double h, double l, double c)
{
    Candle x;
    x.openTime = 1'700'000'000'000LL + i * 60000LL;
    x.open = o;
    x.high = h;
    x.low = l;
    x.close = c;
    x.volume = 100;
    return x;
}

// The hand-drawn bullish SBT: warm-up whose last three small candles are a
// base, a displacement at 20 (so an order block at 19 and a demand zone at
// 17-19, 99.6..100.6, under Level 2), Level 1 at candle 22 (103.5), the
// lowest bearish candle at 25 (zone 100.0..101.4, Level 2 100.0), the BOS at
// 28 (close 104.4 above 103.5), Level 3 at 30 (106.5), the retest at 34 (low
// 101.2 into the zone, close 101.6 above it), entry at the open of 35, the
// target reached at 36.
static std::vector<Candle> bullish()
{
    std::vector<Candle> v;
    for (int i = 0; i < 20; ++i)
        v.push_back(i % 2 == 0 ? bar(i, 100.0, 100.6, 99.6, 100.3) : bar(i, 100.3, 100.6, 99.6, 100.0));
    v.push_back(bar(20, 100.0, 101.6, 99.9, 101.5)); // a displacement out of the base
    v.push_back(bar(21, 101.5, 102.4, 101.4, 102.2));
    v.push_back(bar(22, 102.2, 103.5, 102.0, 103.2)); // Level 1
    v.push_back(bar(23, 103.2, 103.3, 102.0, 102.2));
    v.push_back(bar(24, 102.2, 102.4, 101.0, 101.2));
    v.push_back(bar(25, 101.2, 101.4, 100.0, 100.3)); // the lowest bearish candle: Level 2 and the zone
    v.push_back(bar(26, 100.3, 101.6, 100.2, 101.5));
    v.push_back(bar(27, 101.5, 102.8, 101.4, 102.7));
    v.push_back(bar(28, 102.7, 104.6, 102.6, 104.4)); // BOS
    v.push_back(bar(29, 104.4, 106.0, 104.2, 105.8));
    v.push_back(bar(30, 105.8, 106.5, 105.0, 105.2)); // Level 3
    v.push_back(bar(31, 105.2, 105.6, 104.0, 104.2));
    v.push_back(bar(32, 104.2, 104.4, 103.0, 103.2));
    v.push_back(bar(33, 103.2, 103.4, 102.0, 102.2));
    v.push_back(bar(34, 102.2, 102.3, 101.2, 101.3)); // the retest: closes inside the zone
    v.push_back(bar(35, 101.3, 103.0, 101.2, 102.9)); // entry at its open
    v.push_back(bar(36, 102.9, 106.6, 102.8, 106.2)); // Level 3 reached
    return v;
}

// The same chart upside down: every price p becomes 200 - p.
static std::vector<Candle> mirror(const std::vector<Candle> &v)
{
    std::vector<Candle> out;
    for (const Candle &c : v) {
        Candle m = c;
        m.open = 200 - c.open;
        m.close = 200 - c.close;
        m.high = 200 - c.low;
        m.low = 200 - c.high;
        out.push_back(m);
    }
    return out;
}

// The target: the body of the candle that made Level 3 (bullish: the higher
// of its open and close; bearish: the lower), read from the chart itself.
static double level3BodyOf(const std::vector<Candle> &v, const Setup &s)
{
    for (const Candle &c : v)
        if (c.openTime == s.level3.time)
            return s.direction == Direction::Bullish ? std::max(c.open, c.close) : std::min(c.open, c.close);
    return -1;
}

// The models' own rules, without the shared validation (whose tests are
// further down): these charts start with no earlier structure, so the
// validation would WAIT on them (no higher low yet).
static Settings all()
{
    Settings s;
    s.validation = false;
    s.touchEntry = false; // these tests pin the close rule; testTouchEntry() the first touch
    s.modelOrder = false; // each model's own rules, side by side; testModelOrder() pins the order
    return s;
}

// Model 1's tests run with Model 1 alone: the other models find setups of
// their own on the same charts.
static Settings modelOne(Settings s = all())
{
    s.model2 = false;
    s.model3 = false;
    s.model4 = false;
    s.model5 = false;
    s.model7a = s.model7b = s.model8a = s.model8b = s.model9 = s.model10 = false;
    return s;
}

struct Run
{
    std::vector<Event> events;
    Engine engine;
    explicit Run(const Settings &s = modelOne()) : engine(s) { engine.setLive(true); }
    void closeAll(const std::vector<Candle> &v, size_t upTo)
    {
        for (size_t i = 0; i < upTo && i < v.size(); ++i) {
            const std::vector<Event> e = engine.close(v[i]);
            events.insert(events.end(), e.begin(), e.end());
        }
    }
    void form(const Candle &c)
    {
        const std::vector<Event> e = engine.forming(c);
        events.insert(events.end(), e.begin(), e.end());
    }
    const Event *find(const std::string &kind) const
    {
        for (const Event &e : events) {
            if (e.kind == kind)
                return &e;
        }
        return nullptr;
    }
    int count(const std::string &kind) const
    {
        int n = 0;
        for (const Event &e : events)
            n += e.kind == kind;
        return n;
    }
};

static bool hasKind(const Setup &s, PdKind kind)
{
    for (const PdArray &a : s.confirmations) {
        if (a.kind == kind)
            return true;
    }
    return false;
}

static void testBullish()
{
    const std::vector<Candle> v = bullish();
    Run r;
    r.closeAll(v, 35); // up to the retest
    const Event *armed = r.find("armed");
    CHECK(armed != nullptr);
    if (armed) {
        const Setup &s = armed->setup;
        CHECK(s.direction == Direction::Bullish);
        NEAR(s.level1.price, 103.5, 1e-9);
        CHECK(s.level1.time == v[22].openTime);
        NEAR(s.level2.price, 100.0, 1e-9);
        CHECK(s.level2.time == v[25].openTime);
        NEAR(s.bos.price, 104.4, 1e-9);
        CHECK(s.bos.time == v[28].openTime);
        NEAR(s.zoneBottom, 100.0, 1e-9);
        NEAR(s.zoneTop, 101.4, 1e-9);
        CHECK(s.zoneTime == v[25].openTime);
        CHECK(s.id == "bullish:" + std::to_string(v[22].openTime));
    }
    const Event *trig = r.find("triggered");
    CHECK(trig != nullptr);
    if (trig) {
        const Setup &s = trig->setup;
        CHECK(s.retest.time == v[34].openTime);
        NEAR(s.level3.price, 106.5, 1e-9);
        CHECK(s.level3.time == v[30].openTime);
        CHECK(s.level3Confirmed);
        // The target: Level 3's body (the candle at 30 opened 105.8 and closed
        // 105.2), not its wick (106.5).
        NEAR(s.target, 105.8, 1e-9);
        NEAR(s.target, level3BodyOf(v, s), 1e-9);
        CHECK(s.stop < 100.0 && s.stop > 99.0); // below the zone by a quarter ATR
        CHECK(!s.confirmations.empty());
        CHECK(hasKind(s, PdKind::OrderBlock)); // the last bearish candle before the displacement at 20
        CHECK(hasKind(s, PdKind::Zone));       // the demand base under it
        for (const PdArray &a : s.confirmations) {
            CHECK(a.time != s.zoneTime);       // the zone's own candle does not confirm itself
            CHECK(a.bullish);
            CHECK(a.top <= s.zoneTop + 0.2);   // at or below Level 2
        }
        CHECK(r.find("entered") == nullptr);   // not before the next candle opens
    }
    // The next candle opens: the entry is its open.
    Candle forming = v[35];
    forming.closed = false;
    forming.high = forming.low = forming.close = forming.open;
    r.form(forming);
    const Event *in = r.find("entered");
    CHECK(in != nullptr);
    if (in) {
        NEAR(in->setup.entry, 101.3, 1e-9);
        CHECK(in->setup.entryTime == v[35].openTime);
        CHECK(in->setup.rewardRisk > 1.5);
        NEAR(in->setup.rewardRisk, (105.8 - 101.3) / (101.3 - in->setup.stop), 1e-9); // to Level 3's body
        CHECK(!in->setup.historical);
        CHECK(in->live);
    }
    // The forming candle again: no second entry.
    r.form(forming);
    CHECK(r.count("entered") == 1);
    r.closeAll(v, 37); // closes 35 and 36 (earlier ones are ignored as old)
    CHECK(r.count("entered") == 1);
    const Event *hit = r.find("target");
    CHECK(hit != nullptr);
    if (hit)
        CHECK(hit->setup.outcomeTime == v[36].openTime);
    CHECK(r.find("stopped") == nullptr);
    CHECK(r.engine.setups().size() == 1);
    CHECK(r.engine.setups().back().status == Status::Target);
}

static void testBearish()
{
    const std::vector<Candle> v = mirror(bullish());
    Run r;
    r.closeAll(v, 35);
    Candle forming = v[35];
    forming.closed = false;
    forming.high = forming.low = forming.close = forming.open;
    r.form(forming);
    r.closeAll(v, 37);
    const Event *armed = r.find("armed");
    CHECK(armed != nullptr);
    if (armed) {
        const Setup &s = armed->setup;
        CHECK(s.direction == Direction::Bearish);
        NEAR(s.level1.price, 200 - 103.5, 1e-9);
        NEAR(s.level2.price, 200 - 100.0, 1e-9);
        NEAR(s.zoneTop, 100.0, 1e-9);           // the highest bullish candle: 98.6..100.0
        NEAR(s.zoneBottom, 200 - 101.4, 1e-9);
        CHECK(s.id == "bearish:" + std::to_string(v[22].openTime));
    }
    const Event *in = r.find("entered");
    CHECK(in != nullptr);
    if (in) {
        NEAR(in->setup.entry, 200 - 101.3, 1e-9);
        NEAR(in->setup.target, 200 - 105.8, 1e-9);
        NEAR(in->setup.target, level3BodyOf(v, in->setup), 1e-9);
        CHECK(in->setup.stop > 100.0 && in->setup.stop < 101.0);
        CHECK(hasKind(in->setup, PdKind::OrderBlock));
    }
    CHECK(r.find("target") != nullptr);
    CHECK(r.count("entered") == 1);
    // The bullish engine sees no bullish setup in the bearish chart, and the other way round.
    for (const Setup &s : r.engine.setups())
        CHECK(s.direction == Direction::Bearish);
}

static void testCloseThroughTheZoneInvalidates()
{
    for (bool bear : {false, true}) {
        std::vector<Candle> v = bullish();
        v[34] = bar(34, 102.2, 102.3, 99.5, 99.8); // closes below the zone (100.0)
        if (bear)
            v = mirror(v);
        Run r;
        r.closeAll(v, 36);
        CHECK(r.find("invalidated") != nullptr);
        CHECK(r.find("triggered") == nullptr);
        CHECK(r.find("entered") == nullptr);
        const Event *e = r.find("invalidated");
        if (e)
            CHECK(e->setup.note == (bear ? "a candle closed above the Level 2 zone" : "a candle closed below the Level 2 zone"));
    }
}

static void testWickBelowButCloseInsideIsARetest()
{
    std::vector<Candle> v = bullish();
    v[34] = bar(34, 102.2, 102.3, 99.9, 100.5); // wick under the zone, close inside it: rule 5 holds
    Run r;
    r.closeAll(v, 35);
    CHECK(r.find("triggered") != nullptr);
    CHECK(r.find("invalidated") == nullptr);
}

static void testAnEarlyRetestCounts()
{
    // Straight back into the zone one candle after the BOS, without a new
    // high: the BOS candle's high is Level 3, and this is the retest.
    std::vector<Candle> v = bullish();
    v.resize(29);
    v.push_back(bar(29, 104.4, 104.5, 101.3, 101.35)); // closes inside the zone
    Run r;
    r.closeAll(v, 30);
    const Event *t = r.find("triggered");
    CHECK(t != nullptr);
    if (t) {
        CHECK(t->setup.level3Confirmed);
        NEAR(t->setup.level3.price, 104.6, 1e-9);
        CHECK(t->setup.level3.time == v[28].openTime);
    }
    // A candle that makes a new high AND reaches the zone is no retest: Level 3 moves.
    std::vector<Candle> w = bullish();
    w.resize(29);
    w.push_back(bar(29, 104.4, 105.5, 101.3, 101.8));
    Run q;
    q.closeAll(w, 30);
    CHECK(q.find("triggered") == nullptr);
    CHECK(q.engine.setups().back().status == Status::Armed);
    NEAR(q.engine.setups().back().level3.price, 105.5, 1e-9);
}

static void testStopIsBeyondLevel2()
{
    // Level 2 made by a bullish candle's wick under the zone candle: the stop goes below the wick.
    std::vector<Candle> v = bullish();
    v[26] = bar(26, 100.3, 101.6, 99.7, 101.5);
    Run r;
    r.closeAll(v, 35);
    const Event *t = r.find("triggered");
    CHECK(t != nullptr);
    if (t) {
        NEAR(t->setup.level2.price, 99.7, 1e-9);
        NEAR(t->setup.zoneBottom, 100.0, 1e-9);
        CHECK(t->setup.stop < 99.7);
    }
}

static void testIdsCarryThePrefix()
{
    Engine e(modelOne());
    e.setIdPrefix("BTCUSDT:15m:");
    e.setLive(true);
    for (const Candle &c : bullish())
        e.close(c);
    CHECK(!e.setups().empty());
    if (!e.setups().empty())
        CHECK(e.setups().front().id.rfind("BTCUSDT:15m:bullish:", 0) == 0);
}

static void testOutcomeNeverFromBeforeTheEntry()
{
    // Entered at the forming candle 35; then a late close of an OLDER candle
    // that went below the stop must not stop it.
    const std::vector<Candle> v = bullish();
    Run r;
    r.closeAll(v, 35);
    Candle forming = v[35];
    forming.closed = false;
    forming.high = forming.low = forming.close = forming.open;
    r.form(forming);
    CHECK(r.find("entered") != nullptr);
    Candle late = v[34];
    late.openTime = v[34].openTime + 30000; // between 34 and 35
    late.low = 90;
    r.closeAll({late}, 1);
    CHECK(r.find("stopped") == nullptr);
}

static void testLevel3FollowsANewHighBeforeTheRetest()
{
    // Before Level 3 is confirmed, a new high moves it: 29 (106.0), then 30.
    {
        std::vector<Candle> v = bullish();
        Run r;
        r.closeAll(v, 31);
        const Setup *s = nullptr;
        for (const Setup &x : r.engine.setups())
            s = x.id == "bullish:" + std::to_string(v[22].openTime) ? &x : s;
        CHECK(s != nullptr);
        if (s) {
            NEAR(s->level3.price, 106.5, 1e-9);
            CHECK(s->level3.time == v[30].openTime);
        }
    }
    // Once a pullback confirmed it (31 and 32 close below 30's low), Level 3
    // and the target stay where they are: a later new high does not move them.
    {
        std::vector<Candle> v = bullish();
        v.resize(33);
        v.push_back(bar(33, 103.2, 107.5, 103.1, 107.2)); // a new high instead of the retest
        Run r;
        r.closeAll(v, 34);
        const Setup *s = nullptr;
        for (const Setup &x : r.engine.setups())
            s = x.id == "bullish:" + std::to_string(v[22].openTime) ? &x : s;
        CHECK(s != nullptr);
        if (s) {
            NEAR(s->level3.price, 106.5, 1e-9);
            CHECK(s->level3.time == v[30].openTime);
            CHECK(s->level3Confirmed);
        }
    }
}

// Only the present structure is traded: once Level 3 is confirmed (31-32), a
// close above it (33) is a newer break of structure, and the setup still
// waiting for its test on the old structure ends.
static void testANewerBosReplacesTheStructure()
{
    for (bool bull : {true, false}) {
        std::vector<Candle> v = bullish();
        v.resize(33);
        v.push_back(bar(33, 103.2, 107.5, 103.1, 107.2)); // closes above Level 3 (106.5)
        Run r;
        r.closeAll(bull ? v : mirror(v), 34);
        const Setup *s = nullptr;
        for (const Setup &x : r.engine.setups())
            s = x.id == std::string(bull ? "bullish:" : "bearish:") + std::to_string(v[22].openTime) ? &x : s;
        CHECK(s != nullptr);
        if (s) {
            CHECK(s->status == Status::Invalidated);
            CHECK(s->note == "a newer break of structure replaced its structure");
        }
    }
}

// Model 1: the stop is also past the testing candle's own wick. 34 tests the
// zone with a wick below Level 2 (99.5) and closes inside it (101.0).
static void testModel1StopPastTheRetestWick()
{
    for (bool bull : {true, false}) {
        std::vector<Candle> v = bullish();
        v[34] = bar(34, 102.2, 102.3, 99.5, 101.0);
        Run r;
        r.closeAll(bull ? v : mirror(v), 35);
        const Event *t = r.find("triggered");
        CHECK(t != nullptr);
        if (t) {
            const double stop = bull ? t->setup.stop : 200 - t->setup.stop;
            CHECK(stop < 99.5 && stop > 98.5); // beyond the wick by the ATR buffer, not just beyond Level 2 (100.0)
        }
    }
}

// Fixed exits (the app's 100-pip stop loss and 200-pip take profit): the
// stop and target are measured from the entry, not the model's own levels.
// Here 1.00 and 2.00: the retest closes at 101.3 (the plan), the entry is 35's
// open, 101.3: stop 100.3, target 103.3; 36 reaches 103.3 (Level 3 is 106.5).
// With a stop of 0.05 (101.25), the entry candle's own low (101.2) stops it.
static void testFixedExits()
{
    for (bool bull : {true, false}) {
        const auto P = [bull](double p) { return bull ? p : 200 - p; };
        const std::vector<Candle> v = bull ? bullish() : mirror(bullish());
        Settings s = modelOne();
        s.fixedStop = 1.0;
        s.fixedTarget = 2.0;
        Run r(s);
        r.closeAll(v, 35);
        const Event *t = r.find("triggered");
        CHECK(t != nullptr);
        if (t) {
            NEAR(t->setup.stop, P(100.3), 1e-9);
            NEAR(t->setup.target, P(103.3), 1e-9);
            NEAR(t->setup.rewardRisk, 2.0, 1e-9);
        }
        Candle forming = v[35];
        forming.closed = false;
        forming.high = forming.low = forming.close = forming.open;
        r.form(forming);
        const Event *in = r.find("entered");
        CHECK(in != nullptr);
        if (in) {
            NEAR(in->setup.entry, P(101.3), 1e-9);
            NEAR(in->setup.stop, P(100.3), 1e-9);
            NEAR(in->setup.target, P(103.3), 1e-9);
            NEAR(in->setup.rewardRisk, 2.0, 1e-9);
        }
        r.closeAll(v, 37);
        const Event *hit = r.find("target");
        CHECK(hit != nullptr);
        if (hit)
            CHECK(hit->setup.outcomeTime == v[36].openTime);
        CHECK(r.find("stopped") == nullptr);

        Settings tight = modelOne();
        tight.fixedStop = 0.05;
        tight.fixedTarget = 2.0;
        Run q(tight);
        q.closeAll(v, 35);
        q.form(forming);
        q.closeAll(v, 36);
        const Event *stop = q.find("stopped");
        CHECK(stop != nullptr);
        if (stop) {
            NEAR(stop->setup.stop, P(101.25), 1e-9);
            CHECK(stop->setup.outcomeTime == v[35].openTime);
        }
    }
}

// The entry waits for a candle that CLOSES inside the zone (the latest order
// block or fair value gap): 34 only touches it and closes above (101.6 over
// the zone's 101.4), so it is not the test; 35 closes inside it (101.2): the
// trade is entered at 36's open.
static void testTheTestCandleClosesInsideTheZone()
{
    for (bool bull : {true, false}) {
        std::vector<Candle> v = bullish();
        v.resize(34);
        v.push_back(bar(34, 102.2, 102.3, 101.2, 101.6)); // touches, closes above the zone
        v.push_back(bar(35, 101.6, 101.8, 101.0, 101.2)); // closes inside it
        v.push_back(bar(36, 101.2, 103.0, 101.1, 102.9)); // entry at its open
        const std::vector<Candle> w = bull ? v : mirror(v);
        Run r;
        r.closeAll(w, 35);
        CHECK(r.find("triggered") == nullptr);
        r.closeAll(w, 36);
        const Event *t = r.find("triggered");
        CHECK(t != nullptr);
        if (t)
            CHECK(t->setup.retest.time == v[35].openTime);
        r.closeAll(w, 37);
        const Event *in = r.find("entered");
        CHECK(in != nullptr);
        if (in)
            NEAR(in->setup.entry, bull ? 101.2 : 200 - 101.2, 1e-9);
    }
}

static void testNoBosWithoutAClose()
{
    std::vector<Candle> v = bullish();
    v[28] = bar(28, 102.7, 104.6, 102.6, 103.4); // above Level 1 by its wick only
    v.resize(29);
    Run r;
    r.closeAll(v, 29);
    CHECK(r.find("armed") == nullptr);
    CHECK(r.engine.candidate(Direction::Bullish).index >= 0); // still watched
}

static void testRewardRiskAndPdRequirement()
{
    {
        // No reward/risk minimum: a wide stop (2 ATR past the zone) leaves a
        // reward/risk under the old 1.5, and the setup is still entered.
        Settings s = modelOne();
        s.stopBufferAtr = 2;
        Run r(s);
        const std::vector<Candle> v = bullish();
        r.closeAll(v, 36); // the entry candle closes without a forming update first
        CHECK(r.find("skipped") == nullptr);
        const Event *e = r.find("entered");
        CHECK(e != nullptr);
        if (e) {
            CHECK(e->setup.rewardRisk > 0 && e->setup.rewardRisk < 1.5);
            NEAR(e->setup.entry, 101.3, 1e-9);
        }
    }
    {
        Settings s = modelOne();
        s.displacementAtr = 50; // no order blocks or zones
        s.minGapAtr = 50;       // no gaps
        s.requirePdArray = true; // the extra filter, off by default
        Run r(s);
        r.closeAll(bullish(), 35);
        const Event *e = r.find("skipped");
        CHECK(e != nullptr);
        if (e)
            CHECK(e->setup.note.find("no PD array") == 0);
        s.requirePdArray = false;
        Run free(s);
        free.closeAll(bullish(), 35);
        CHECK(free.find("triggered") != nullptr);
    }
}

static void testHistoryIsNotTraded()
{
    const std::vector<Candle> v = bullish();
    Run r;
    r.engine.setLive(false);
    r.closeAll(v, 36);
    const Event *in = r.find("entered");
    CHECK(in != nullptr);
    if (in) {
        CHECK(in->setup.historical);
        CHECK(!in->live);
    }
    // Replayed up to the retest, then live: the entry at the forming candle is real.
    Run live;
    live.engine.setLive(false);
    live.closeAll(v, 35);
    live.engine.setLive(true);
    Candle forming = v[35];
    forming.closed = false;
    live.form(forming);
    const Event *real = live.find("entered");
    CHECK(real != nullptr);
    if (real)
        CHECK(!real->setup.historical && real->live);
}

static void testExpiry()
{
    Settings s = modelOne();
    s.maxArmedCandles = 3;
    Run r(s);
    std::vector<Candle> v = bullish();
    v.resize(30);
    for (int i = 30; i < 36; ++i)
        v.push_back(bar(i, 105.8, 106.2 + i * 0.1, 105.5, 106.0 + i * 0.1)); // higher, never back
    r.closeAll(v, v.size());
    CHECK(r.find("expired") != nullptr);
}

static void testNoBearishCandleAtLevel2()
{
    std::vector<Candle> v = bullish();
    // The fall from Level 1 drawn with bullish candles only (each opens lower).
    v[23] = bar(23, 101.9, 103.3, 101.8, 102.2);
    v[24] = bar(24, 100.9, 102.4, 100.8, 101.2);
    v[25] = bar(25, 100.0, 101.4, 99.9, 100.3);
    Run r;
    r.closeAll(v, 30);
    const Event *e = r.find("invalidated");
    CHECK(e != nullptr);
    if (e)
        CHECK(e->setup.note == "no bearish candle at Level 2");
    CHECK(r.find("armed") == nullptr);
}

static void testPdArrays()
{
    // A bullish gap: candle 1 leaves 101.0..102.0 open between candles 0 and 2.
    Engine e;
    std::vector<Candle> v;
    for (int i = 0; i < 10; ++i)
        v.push_back(bar(i, 100.0, 100.6, 99.6, i % 2 ? 100.0 : 100.3));
    v.push_back(bar(10, 100.3, 101.0, 100.2, 100.9));
    v.push_back(bar(11, 100.9, 103.0, 100.8, 102.8));
    v.push_back(bar(12, 102.8, 103.5, 102.0, 103.3));
    for (const Candle &c : v)
        e.close(c);
    // The gap left by candle 11 (the warm-up may leave small ones of its own).
    const auto theGap = [&e, &v]() -> const PdArray * {
        for (const PdArray &a : e.pdArrays()) {
            if (a.kind == PdKind::FairValueGap && a.bullish && a.time == v[11].openTime)
                return &a;
        }
        return nullptr;
    };
    CHECK(theGap() != nullptr);
    if (const PdArray *a = theGap()) {
        NEAR(a->bottom, 101.0, 1e-9);
        NEAR(a->top, 102.0, 1e-9);
        CHECK(!a->filled && !a->broken);
    }
    // Price fills it, then closes below it.
    e.close(bar(13, 103.3, 103.4, 100.9, 101.2));
    CHECK(theGap() && theGap()->filled && theGap()->touched && !theGap()->broken);
    e.close(bar(14, 101.2, 101.3, 100.0, 100.5));
    CHECK(theGap() && theGap()->broken);
    // A supply zone: a small-bodied base, then a large bearish candle.
    Engine s;
    std::vector<Candle> w;
    for (int i = 0; i < 10; ++i)
        w.push_back(bar(i, 100.0, 100.6, 99.6, i % 2 ? 100.0 : 100.3));
    w.push_back(bar(10, 100.2, 100.9, 100.0, 100.3));
    w.push_back(bar(11, 100.3, 100.4, 97.8, 98.0));
    for (const Candle &c : w)
        s.close(c);
    bool supply = false, block = false;
    for (const PdArray &a : s.pdArrays()) {
        supply = supply || (a.kind == PdKind::Zone && !a.bullish);
        block = block || (a.kind == PdKind::OrderBlock && !a.bullish);
    }
    CHECK(supply);
    CHECK(block);
    CHECK(std::string(pdName(PdKind::Zone, false)) == "supply");
    CHECK(std::string(pdName(PdKind::Zone, true)) == "demand");
}

static void testOldAndRepeatedCandlesAreIgnored()
{
    Run r;
    const std::vector<Candle> v = bullish();
    r.closeAll(v, 30);
    const size_t before = r.engine.setups().size();
    const int count = r.engine.closedCount();
    CHECK(r.engine.close(v[29]).empty()); // the same candle again
    CHECK(r.engine.close(v[10]).empty()); // an old one
    CHECK(r.engine.closedCount() == count);
    CHECK(r.engine.setups().size() == before);
}

// A long random walk: bounded memory, every event well formed, no entry twice.
static void testLongRun()
{
    Engine e;
    e.setLive(true);
    unsigned x = 12345;
    const auto rnd = [&x] { x = x * 1103515245u + 12345u; return double((x >> 8) & 0xffff) / 65535.0; };
    double p = 100;
    int entered = 0;
    std::vector<std::string> ids;
    for (int i = 0; i < 6000; ++i) {
        const double o = p;
        p += (rnd() - 0.5) * 2.0;
        const double c = p;
        const Candle k = bar(i, o, std::max(o, c) + rnd(), std::min(o, c) - rnd(), c);
        for (const Event &ev : e.close(k)) {
            if (ev.kind == "entered") {
                ++entered;
                for (const std::string &id : ids)
                    CHECK(id != ev.setup.id);
                ids.push_back(ev.setup.id);
                CHECK(ev.setup.direction == Direction::Bullish ? ev.setup.stop < ev.setup.entry && ev.setup.entry < ev.setup.target
                                                               : ev.setup.target < ev.setup.entry && ev.setup.entry < ev.setup.stop);
                CHECK(ev.setup.rewardRisk > 0); // no minimum, but a real trade
            }
        }
        CHECK(e.setups().size() <= 40);
        CHECK(e.pdArrays().size() <= 80);
    }
    CHECK(entered > 0);
}

// The owner's own SBT Model 1 chart (bullish), candle by candle: a rise to
// Level 1 (candle 6, high 128), a pull-back of bearish candles whose lowest
// is candle 10 (Level 2 and the zone, 78..91), a rally that closes above
// Level 1 at candle 14 (the BOS) and runs to Level 3 at candle 17 (182), a
// fall back into the zone: candle 24 tests it (low 85) and closes inside it
// (88), so the BUY is the open of candle 25 (88) and the target Level 3. No
// fair value gap, order block or demand zone is needed: the original rules
// have none.
static std::vector<Candle> ownerBullish()
{
    std::vector<Candle> v;
    v.push_back(bar(0, 50, 57, 49, 56));
    v.push_back(bar(1, 56, 63, 55, 62));
    v.push_back(bar(2, 62, 71, 61, 70));
    v.push_back(bar(3, 70, 86, 69, 85));
    v.push_back(bar(4, 85, 101, 70, 100));    // overlapping wicks: no gaps under the zone
    v.push_back(bar(5, 100, 112, 85, 110));
    v.push_back(bar(6, 110, 128, 109, 122));  // 1
    v.push_back(bar(7, 122, 127, 110, 112));
    v.push_back(bar(8, 112, 113, 98, 100));
    v.push_back(bar(9, 100, 101, 88, 90));
    v.push_back(bar(10, 90, 91, 78, 82));     // 2: the lowest bearish candle
    v.push_back(bar(11, 82, 94, 79, 92));
    v.push_back(bar(12, 92, 106, 91, 104));
    v.push_back(bar(13, 104, 118, 103, 116));
    v.push_back(bar(14, 116, 135, 115, 133)); // BOS: closes above 128
    v.push_back(bar(15, 133, 152, 132, 150));
    v.push_back(bar(16, 150, 167, 149, 165));
    v.push_back(bar(17, 165, 182, 164, 178)); // 3
    v.push_back(bar(18, 178, 181, 168, 172));
    v.push_back(bar(19, 172, 173, 156, 158));
    v.push_back(bar(20, 158, 159, 141, 143));
    v.push_back(bar(21, 143, 144, 126, 128));
    v.push_back(bar(22, 128, 129, 110, 112));
    v.push_back(bar(23, 112, 113, 95, 97));
    v.push_back(bar(24, 97, 98, 85, 88));     // the test: into the zone, closes inside it
    v.push_back(bar(25, 88, 100, 87, 98));    // BUY at its open
    v.push_back(bar(26, 98, 130, 97, 128));
    v.push_back(bar(27, 128, 160, 127, 158));
    v.push_back(bar(28, 158, 185, 157, 183)); // Level 3 reached
    return v;
}

static void testTheOwnersChart(const std::vector<Candle> &v, bool bull)
{
    const double top = bull ? 91 : 200 - 78, bottom = bull ? 78 : 200 - 91;
    Run r; // Model 1's rules, nothing else switched off
    r.closeAll(v, 25);
    const Event *armed = r.find("armed");
    CHECK(armed != nullptr);
    if (armed) {
        const Setup &s = armed->setup;
        CHECK(s.direction == (bull ? Direction::Bullish : Direction::Bearish));
        NEAR(s.level1.price, bull ? 128 : 72, 1e-9);
        CHECK(s.level1.time == v[6].openTime);
        NEAR(s.level2.price, bull ? 78 : 122, 1e-9);
        CHECK(s.level2.time == v[10].openTime);
        CHECK(s.bos.time == v[14].openTime);
        CHECK(s.zoneTime == v[10].openTime);
        NEAR(s.zoneTop, top, 1e-9);
        NEAR(s.zoneBottom, bottom, 1e-9);
    }
    CHECK(r.find("skipped") == nullptr);
    CHECK(r.find("invalidated") == nullptr);
    const Event *trig = r.find("triggered");
    CHECK(trig != nullptr);
    if (trig) {
        CHECK(trig->setup.retest.time == v[24].openTime);
        NEAR(trig->setup.level3.price, bull ? 182 : 18, 1e-9);
        CHECK(trig->setup.level3.time == v[17].openTime);
        NEAR(trig->setup.target, bull ? 178 : 22, 1e-9); // Level 3's body: 17 opened 165 and closed 178 (its wick: 182)
        NEAR(trig->setup.target, level3BodyOf(v, trig->setup), 1e-9);
        CHECK(bull ? trig->setup.stop < 78 : trig->setup.stop > 122); // beyond the zone
    }
    CHECK(r.find("entered") == nullptr); // only when the next candle opens
    Candle forming = v[25];
    forming.closed = false;
    forming.high = forming.low = forming.close = forming.open;
    r.form(forming);
    const Event *in = r.find("entered");
    CHECK(in != nullptr);
    if (in) {
        NEAR(in->setup.entry, bull ? 88 : 112, 1e-9);
        CHECK(in->setup.entryTime == v[25].openTime);
    }
    r.closeAll(v, v.size());
    CHECK(r.count("entered") == 1);
    const Event *hit = r.find("target");
    CHECK(hit != nullptr);
    if (hit)
        CHECK(hit->setup.outcomeTime == v[28].openTime);
    CHECK(r.find("stopped") == nullptr);

    // Rule 5: the testing candle must not close beyond the zone.
    std::vector<Candle> broken = v;
    broken[24] = bull ? bar(24, 97, 98, 74, 76) : mirror({bar(24, 97, 98, 74, 76)})[0];
    broken[24].openTime = v[24].openTime;
    Run b;
    b.closeAll(broken, broken.size());
    const Event *bad = b.find("invalidated");
    CHECK(bad != nullptr);
    if (bad)
        CHECK(bad->setup.note.find(bull ? "closed below" : "closed above") != std::string::npos);
    CHECK(b.find("entered") == nullptr);
}

static void testOwnersCharts()
{
    testTheOwnersChart(ownerBullish(), true);
    testTheOwnersChart(mirror(ownerBullish()), false); // the bearish chart is the same picture upside down
}

// External, not internal. The pull-back from Level 1 (candle 6, 128) has an
// internal lower high at candle 10 (112, a swing point with two lower
// candles on each side) and the rally after Level 2 (candle 14, 78) closes
// above it at 17: an internal break, not a setup. The external BOS is the
// close above 128 at 19. The leg up then pauses at candle 20 (150, again a
// two-candle swing point) without a valid pullback (no close below candle
// 20's low): internal, so 23's close above 150 is no setup either, and
// Level 3 is the leg's top at 24 (182), confirmed by 26's close below 24's
// low. The test at 31 closes inside the zone: BUY at 32's open.
static std::vector<Candle> internalSwings()
{
    std::vector<Candle> v;
    v.push_back(bar(0, 50, 57, 49, 56));
    v.push_back(bar(1, 56, 63, 55, 62));
    v.push_back(bar(2, 62, 71, 61, 70));
    v.push_back(bar(3, 70, 86, 69, 85));
    v.push_back(bar(4, 85, 101, 70, 100));
    v.push_back(bar(5, 100, 112, 85, 110));
    v.push_back(bar(6, 110, 128, 109, 122));  // 1 (external high)
    v.push_back(bar(7, 122, 124, 104, 106));  // closes below 6's low: 128 is confirmed
    v.push_back(bar(8, 106, 107, 96, 98));
    v.push_back(bar(9, 98, 105, 97, 104));
    v.push_back(bar(10, 104, 112, 103, 110)); // internal lower high
    v.push_back(bar(11, 110, 111, 100, 102));
    v.push_back(bar(12, 102, 103, 92, 94));
    v.push_back(bar(13, 94, 95, 86, 88));
    v.push_back(bar(14, 88, 89, 78, 80));     // 2: the lowest bearish candle
    v.push_back(bar(15, 80, 92, 79, 90));
    v.push_back(bar(16, 90, 104, 89, 102));
    v.push_back(bar(17, 102, 116, 101, 114)); // closes above the internal 112: no setup
    v.push_back(bar(18, 114, 124, 112, 122));
    v.push_back(bar(19, 122, 135, 120, 133)); // external BOS: closes above 128
    v.push_back(bar(20, 133, 150, 132, 148)); // internal pause in the leg
    v.push_back(bar(21, 148, 150, 143, 145));
    v.push_back(bar(22, 145, 147, 140, 142));
    v.push_back(bar(23, 142, 165, 141, 163)); // closes above the internal 150: no setup
    v.push_back(bar(24, 163, 182, 162, 178)); // 3
    v.push_back(bar(25, 178, 180, 168, 170));
    v.push_back(bar(26, 170, 171, 155, 158)); // closes below 24's low: 182 is confirmed
    v.push_back(bar(27, 158, 159, 140, 142));
    v.push_back(bar(28, 142, 143, 124, 126));
    v.push_back(bar(29, 126, 127, 108, 110));
    v.push_back(bar(30, 110, 111, 94, 96));
    v.push_back(bar(31, 96, 97, 84, 87));     // the test: into the zone, closes inside it
    v.push_back(bar(32, 87, 100, 86, 98));    // BUY at its open
    v.push_back(bar(33, 98, 130, 97, 128));
    v.push_back(bar(34, 128, 160, 127, 158));
    v.push_back(bar(35, 158, 175, 157, 170));
    v.push_back(bar(36, 170, 185, 169, 181)); // Level 3 reached (no close above 182)
    return v;
}

static void testExternalNotInternal(const std::vector<Candle> &v, bool bull)
{
    Run r;
    r.closeAll(v, 32);
    CHECK(r.count("armed") == 1);
    const Event *armed = r.find("armed");
    CHECK(armed != nullptr);
    if (armed) {
        const Setup &s = armed->setup;
        CHECK(s.level1.time == v[6].openTime);
        NEAR(s.level1.price, bull ? 128 : 72, 1e-9);
        CHECK(s.bos.time == v[19].openTime);
        CHECK(s.level2.time == v[14].openTime);
        NEAR(s.level2.price, bull ? 78 : 122, 1e-9);
        CHECK(s.zoneTime == v[14].openTime);
    }
    // Internal swing points were seen, and none became Level 1.
    bool sawInternal = false;
    for (const Swing &w : r.engine.swings())
        sawInternal = sawInternal || w.point.time == v[10].openTime || w.point.time == v[20].openTime;
    CHECK(sawInternal);
    const Event *trig = r.find("triggered");
    CHECK(trig != nullptr);
    if (trig) {
        CHECK(trig->setup.retest.time == v[31].openTime);
        CHECK(trig->setup.level3.time == v[24].openTime); // the leg's top, not the internal 150
        NEAR(trig->setup.target, bull ? 178 : 22, 1e-9); // its body, not its wick (182)
        NEAR(trig->setup.target, level3BodyOf(v, trig->setup), 1e-9);
    }
    // The external points now: Level 3 is the external high (bearish: low),
    // Level 2 the external low (high).
    const Point hi = r.engine.candidate(bull ? Direction::Bullish : Direction::Bearish);
    const Point lo = r.engine.candidate(bull ? Direction::Bearish : Direction::Bullish);
    CHECK(hi.time == v[24].openTime);
    CHECK(lo.time == v[14].openTime);
    Candle forming = v[32];
    forming.closed = false;
    forming.high = forming.low = forming.close = forming.open;
    r.form(forming);
    const Event *in = r.find("entered");
    CHECK(in != nullptr);
    if (in)
        NEAR(in->setup.entry, bull ? 87 : 113, 1e-9);
    r.closeAll(v, v.size());
    CHECK(r.count("entered") == 1);
    CHECK(r.find("target") != nullptr);
    CHECK(r.count("armed") == 1);
}

static void testExternalStructure()
{
    testExternalNotInternal(internalSwings(), true);
    testExternalNotInternal(mirror(internalSwings()), false);
}

// SBT Model 2, the owner's picture drawn as candles (bullish): Level 1 at 22
// (high 103.5, body top 103.0: the area of 1 is 103.0..103.5), Level 2 at 25
// (100.0), a rally that stops under Level 1 at 28, the demand candle at 29
// (bearish, body 103.0..103.2 touching the area of 1), the BOS at 30 (close
// 104.6 above 103.5), Level 3 at 32 (107.0), the test of the area at 36 (low
// 103.3, close 103.6 above the zone), entry at 37's open, the target at 38.
static std::vector<Candle> model2Bullish()
{
    std::vector<Candle> v;
    for (int i = 0; i < 20; ++i)
        v.push_back(i % 2 == 0 ? bar(i, 100.0, 100.6, 99.6, 100.3) : bar(i, 100.3, 100.6, 99.6, 100.0));
    v.push_back(bar(20, 100.0, 101.6, 99.9, 101.5));
    v.push_back(bar(21, 101.5, 102.4, 101.4, 102.2));
    v.push_back(bar(22, 102.2, 103.5, 102.0, 103.0)); // 1: the area of 1 is 103.0..103.5
    v.push_back(bar(23, 103.0, 103.3, 102.0, 102.2));
    v.push_back(bar(24, 102.2, 102.4, 101.0, 101.2));
    v.push_back(bar(25, 101.2, 101.4, 100.0, 100.3)); // 2
    v.push_back(bar(26, 100.3, 101.6, 100.2, 101.5));
    v.push_back(bar(27, 101.5, 102.8, 101.4, 102.7));
    v.push_back(bar(28, 102.7, 103.4, 102.6, 103.2)); // up to the area of 1, no close above 103.5
    v.push_back(bar(29, 103.2, 103.3, 102.9, 103.0)); // the demand candle: its body touches the area
    v.push_back(bar(30, 103.0, 104.8, 102.95, 104.6)); // BOS
    v.push_back(bar(31, 104.6, 106.0, 104.4, 105.8));
    v.push_back(bar(32, 105.8, 107.0, 105.6, 106.8)); // 3
    v.push_back(bar(33, 106.8, 106.9, 105.8, 106.0));
    v.push_back(bar(34, 106.0, 106.1, 104.8, 105.0));
    v.push_back(bar(35, 105.0, 105.1, 103.8, 104.0));
    v.push_back(bar(36, 104.0, 104.1, 103.3, 103.4)); // the test: into the area, closes inside it
    v.push_back(bar(37, 103.4, 105.0, 103.3, 104.9)); // entry at its open
    v.push_back(bar(38, 104.9, 107.2, 104.8, 107.0)); // the area of 3 reached
    return v;
}

static const Event *findModel(const Run &r, const std::string &kind, int model)
{
    for (const Event &e : r.events) {
        if (e.kind == kind && e.setup.model == model)
            return &e;
    }
    return nullptr;
}

static void testModel2(bool bull)
{
    const std::vector<Candle> v = bull ? model2Bullish() : mirror(model2Bullish());
    const auto P = [bull](double p) { return bull ? p : 200 - p; };
    Run r{all()};
    r.closeAll(v, 37);
    const Event *armed = findModel(r, "armed", 2);
    CHECK(armed != nullptr);
    if (armed) {
        const Setup &s = armed->setup;
        CHECK(s.direction == (bull ? Direction::Bullish : Direction::Bearish));
        CHECK(s.id == std::string("m2:") + (bull ? "bullish:" : "bearish:") + std::to_string(v[22].openTime));
        NEAR(s.level1.price, P(103.5), 1e-9);
        NEAR(s.level2.price, P(100.0), 1e-9);
        CHECK(s.bos.time == v[30].openTime);
        // The zone is the area of 1.
        NEAR(bull ? s.zoneTop : s.zoneBottom, P(103.5), 1e-9);
        NEAR(bull ? s.zoneBottom : s.zoneTop, P(103.0), 1e-9);
        CHECK(s.zoneTime == v[22].openTime);
        CHECK(s.demand.time == v[29].openTime);
        CHECK(std::string(zoneName(s)) == "area of 1");
    }
    const Event *trig = findModel(r, "triggered", 2);
    CHECK(trig != nullptr);
    if (trig) {
        CHECK(trig->setup.retest.time == v[36].openTime);
        NEAR(trig->setup.target, P(106.8), 1e-9);
        NEAR(trig->setup.target, level3BodyOf(v, trig->setup), 1e-9);
        // Below the zone and the demand candle (102.9) by the buffer.
        CHECK(bull ? trig->setup.stop < 102.9 && trig->setup.stop > 102.0
                   : trig->setup.stop > 200 - 102.9 && trig->setup.stop < 200 - 102.0);
    }
    Candle forming = v[37];
    forming.closed = false;
    forming.high = forming.low = forming.close = forming.open;
    r.form(forming);
    const Event *in = findModel(r, "entered", 2);
    CHECK(in != nullptr);
    if (in) {
        NEAR(in->setup.entry, P(103.4), 1e-9);
        CHECK(in->setup.rewardRisk >= 1.5);
    }
    r.closeAll(v, v.size());
    CHECK(findModel(r, "target", 2) != nullptr);
    CHECK(findModel(r, "stopped", 2) == nullptr);
    // Model 1 sees the same structure with its own zone at Level 2, never tested here.
    const Event *one = findModel(r, "armed", 1);
    CHECK(one != nullptr);
    if (one)
        NEAR(bull ? one->setup.zoneBottom : one->setup.zoneTop, P(100.0), 1e-9);
    CHECK(findModel(r, "entered", 1) == nullptr);
}

static void testModel2Rules()
{
    for (bool bull : {true, false}) {
        testModel2(bull);
        // No demand candle whose body touches the area of 1: no Model 2 setup.
        {
            std::vector<Candle> v = model2Bullish();
            v[28] = bar(28, 102.7, 102.95, 102.6, 102.9);
            v[29] = bar(29, 102.9, 102.95, 102.5, 102.6); // bearish, body 102.6..102.9 under 103.0
            if (!bull)
                v = mirror(v);
            Run r{all()};
            r.closeAll(v, v.size());
            CHECK(findModel(r, "armed", 2) == nullptr);
            CHECK(findModel(r, "armed", 1) != nullptr);
        }
        // The testing candle closes beyond the zone: invalid, no entry.
        {
            std::vector<Candle> v = model2Bullish();
            v[36] = bar(36, 104.0, 104.1, 102.7, 102.8);
            if (!bull)
                v = mirror(v);
            Run r{all()};
            r.closeAll(v, v.size());
            const Event *e = findModel(r, "invalidated", 2);
            CHECK(e != nullptr);
            if (e)
                CHECK(e->setup.note == (bull ? "a candle closed below the area of 1" : "a candle closed above the area of 1"));
            CHECK(findModel(r, "entered", 2) == nullptr);
        }
        // Each model can be switched off.
        {
            Settings off = all();
            off.model2 = false;
            Run r(off);
            r.closeAll(bull ? model2Bullish() : mirror(model2Bullish()), 39);
            CHECK(findModel(r, "armed", 2) == nullptr);
            CHECK(findModel(r, "armed", 1) != nullptr);
            Settings onlyTwo = all();
            onlyTwo.model1 = false;
            Run q(onlyTwo);
            q.closeAll(bull ? model2Bullish() : mirror(model2Bullish()), 39);
            CHECK(findModel(q, "armed", 1) == nullptr);
            CHECK(findModel(q, "armed", 2) != nullptr);
        }
    }
}

// SBT Model 3, the owner's picture drawn as candles (bullish): Level 1 at 22
// (area of 1 103.0..103.5), Level 2 at 25, the BOS at 28 (close 104.4), whose
// own fair value gap (27's high 102.8 to 29's low 103.2) overlaps the area of
// 1; Level 3 at 30 (106.5), the test of the area at 34 (low 103.2, close
// 103.6), entry at 35's open, the target at 36.
static std::vector<Candle> model3Bullish()
{
    std::vector<Candle> v;
    for (int i = 0; i < 20; ++i)
        v.push_back(i % 2 == 0 ? bar(i, 100.0, 100.6, 99.6, 100.3) : bar(i, 100.3, 100.6, 99.6, 100.0));
    v.push_back(bar(20, 100.0, 101.6, 99.9, 101.5));
    v.push_back(bar(21, 101.5, 102.4, 101.4, 102.2));
    v.push_back(bar(22, 102.2, 103.5, 102.0, 103.0)); // 1: area of 1 103.0..103.5
    v.push_back(bar(23, 103.0, 103.3, 102.0, 102.2));
    v.push_back(bar(24, 102.2, 102.4, 101.0, 101.2));
    v.push_back(bar(25, 101.2, 101.4, 100.0, 100.3)); // 2
    v.push_back(bar(26, 100.3, 101.6, 100.2, 101.5));
    v.push_back(bar(27, 101.5, 102.8, 101.4, 102.7)); // the gap's first candle (high 102.8)
    v.push_back(bar(28, 102.7, 104.6, 102.6, 104.4)); // BOS
    v.push_back(bar(29, 104.4, 105.4, 103.2, 105.2)); // the gap's third candle (low 103.2): the setup arms
    v.push_back(bar(30, 105.2, 106.5, 105.0, 106.2)); // 3
    v.push_back(bar(31, 106.2, 106.3, 105.2, 105.4));
    v.push_back(bar(32, 105.4, 105.5, 104.3, 104.5));
    v.push_back(bar(33, 104.5, 104.6, 103.6, 103.8));
    v.push_back(bar(34, 103.8, 103.9, 103.2, 103.4)); // the test of the area of 1: closes inside it
    v.push_back(bar(35, 103.4, 105.0, 103.3, 104.9)); // entry at its open
    v.push_back(bar(36, 104.9, 106.8, 104.8, 106.6)); // the area of 3 reached
    return v;
}

static void testModel3(bool bull)
{
    const std::vector<Candle> v = bull ? model3Bullish() : mirror(model3Bullish());
    const auto P = [bull](double p) { return bull ? p : 200 - p; };
    Run r{all()};
    r.closeAll(v, 29);
    CHECK(findModel(r, "armed", 3) == nullptr); // the BOS candle's gap is not complete yet
    r.closeAll(v, 30);
    const Event *armed = findModel(r, "armed", 3);
    CHECK(armed != nullptr);
    if (armed) {
        const Setup &s = armed->setup;
        CHECK(s.id == std::string("m3:") + (bull ? "bullish:" : "bearish:") + std::to_string(v[22].openTime));
        CHECK(s.bos.time == v[28].openTime);
        NEAR(bull ? s.zoneTop : s.zoneBottom, P(103.5), 1e-9);
        NEAR(bull ? s.zoneBottom : s.zoneTop, P(103.0), 1e-9);
        NEAR(bull ? s.gapBottom : s.gapTop, P(102.8), 1e-9);
        NEAR(bull ? s.gapTop : s.gapBottom, P(103.2), 1e-9);
        CHECK(s.gapTime == v[28].openTime);
        NEAR(s.level3.price, P(105.4), 1e-9); // the leg so far: the gap's third candle
        CHECK(std::string(zoneName(s)) == "area of 1");
    }
    r.closeAll(v, 35);
    const Event *trig = findModel(r, "triggered", 3);
    CHECK(trig != nullptr);
    if (trig) {
        CHECK(trig->setup.retest.time == v[34].openTime);
        NEAR(trig->setup.target, P(106.2), 1e-9);
        NEAR(trig->setup.target, level3BodyOf(v, trig->setup), 1e-9);
        // Beyond the zone and the gap (102.8) by the buffer.
        CHECK(bull ? trig->setup.stop < 102.8 && trig->setup.stop > 102.0
                   : trig->setup.stop > 200 - 102.8 && trig->setup.stop < 200 - 102.0);
    }
    Candle forming = v[35];
    forming.closed = false;
    forming.high = forming.low = forming.close = forming.open;
    r.form(forming);
    const Event *in = findModel(r, "entered", 3);
    CHECK(in != nullptr);
    if (in)
        NEAR(in->setup.entry, P(103.4), 1e-9);
    r.closeAll(v, v.size());
    CHECK(findModel(r, "target", 3) != nullptr);
    CHECK(findModel(r, "armed", 2) == nullptr); // no demand candle in this picture
}

static void testModel3Rules()
{
    for (bool bull : {true, false}) {
        testModel3(bull);
        // No gap at the area of 1: no Model 3 setup.
        {
            std::vector<Candle> v = model3Bullish();
            v[29] = bar(29, 104.4, 105.4, 102.7, 105.2); // its low under 27's high: no gap
            if (!bull)
                v = mirror(v);
            Run r{all()};
            r.closeAll(v, v.size());
            CHECK(findModel(r, "armed", 3) == nullptr);
        }
        // The testing candle closes through the zone: invalid.
        {
            std::vector<Candle> v = model3Bullish();
            v[34] = bar(34, 103.8, 103.9, 102.6, 102.7);
            if (!bull)
                v = mirror(v);
            Run r{all()};
            r.closeAll(v, v.size());
            const Event *e = findModel(r, "invalidated", 3);
            CHECK(e != nullptr);
            if (e)
                CHECK(e->setup.note == (bull ? "a candle closed below the area of 1" : "a candle closed above the area of 1"));
            CHECK(findModel(r, "entered", 3) == nullptr);
        }
        // The area of 1 tested before Level 3 formed: 29 makes no new high
        // after the BOS candle (its gap with 27 still completes), 30 comes back
        // to the area: no leg after the BOS, not Model 3's test.
        {
            std::vector<Candle> v = model3Bullish();
            v.resize(29);
            v.push_back(bar(29, 104.4, 104.5, 103.2, 104.3)); // the gap's third candle, under the BOS candle's high
            v.push_back(bar(30, 104.3, 104.4, 103.1, 103.4)); // back in the area of 1
            v.push_back(bar(31, 103.4, 105.0, 103.3, 104.9));
            Run r{all()};
            r.closeAll(bull ? v : mirror(v), v.size());
            CHECK(findModel(r, "armed", 3) != nullptr);
            const Event *e = findModel(r, "invalidated", 3);
            CHECK(e != nullptr && e->setup.note == "the area of 1 was tested before Level 3 formed (no leg after the BOS)");
            CHECK(findModel(r, "entered", 3) == nullptr);
        }
        // Only on its own external structure: Level 3 at 30 (106.5) confirmed
        // by 32's close under 30's low, then 33 closes above it before the
        // area of 1 is tested: a newer BOS replaces the structure.
        {
            std::vector<Candle> v = model3Bullish();
            v.resize(31);
            v.push_back(bar(31, 106.2, 106.3, 105.2, 105.4));
            v.push_back(bar(32, 105.4, 105.5, 104.3, 104.5)); // closes under 30's low: Level 3 is external now
            v.push_back(bar(33, 104.5, 107.0, 104.4, 106.9)); // closes above 106.5: a new BOS
            Run r{all()};
            r.closeAll(bull ? v : mirror(v), v.size());
            const Event *e = findModel(r, "invalidated", 3);
            CHECK(e != nullptr && e->setup.note == "a newer break of structure replaced its structure");
            CHECK(findModel(r, "triggered", 3) == nullptr);
        }
        // Switched off.
        {
            Settings off = all();
            off.model3 = false;
            Run r(off);
            r.closeAll(bull ? model3Bullish() : mirror(model3Bullish()), 37);
            CHECK(findModel(r, "armed", 3) == nullptr);
            CHECK(findModel(r, "armed", 1) != nullptr || findModel(r, "armed", 4) != nullptr);
        }
    }
}

// SBT Model 4, the owner's picture drawn as candles (bullish): Level 1 at 22
// (103.5), the last bearish candle before the BOS at 25 (the MCOB, zone
// 100.0..101.4, also Level 2), a fair value gap after it (25's high 101.4 to
// 27's low 101.6), the BOS at 28 (close 104.4), Level 3 at 30 (106.5), the
// test of the MCOB at 34 (low 101.2, close 101.6), entry at 35's open, the
// target at 36.
static std::vector<Candle> model4Bullish()
{
    std::vector<Candle> v = bullish();
    v[22] = bar(22, 102.2, 103.5, 102.0, 103.0); // 1
    v[23] = bar(23, 103.0, 103.3, 102.0, 102.2);
    v[26] = bar(26, 100.3, 101.7, 100.2, 101.6);
    v[27] = bar(27, 101.6, 102.8, 101.6, 102.7); // the gap's third candle (low 101.6)
    return v;
}

static void testModel4(bool bull)
{
    const std::vector<Candle> v = bull ? model4Bullish() : mirror(model4Bullish());
    const auto P = [bull](double p) { return bull ? p : 200 - p; };
    Run r{all()};
    r.closeAll(v, 29);
    const Event *armed = findModel(r, "armed", 4);
    CHECK(armed != nullptr);
    if (armed) {
        const Setup &s = armed->setup;
        CHECK(s.direction == (bull ? Direction::Bullish : Direction::Bearish));
        CHECK(s.id == std::string("m4:") + (bull ? "bullish:" : "bearish:") + std::to_string(v[22].openTime));
        CHECK(s.bos.time == v[28].openTime);
        CHECK(s.demand.time == v[25].openTime); // the MCOB
        CHECK(s.zoneTime == v[25].openTime);
        NEAR(bull ? s.zoneTop : s.zoneBottom, P(101.4), 1e-9);
        NEAR(bull ? s.zoneBottom : s.zoneTop, P(100.0), 1e-9);
        NEAR(bull ? s.gapBottom : s.gapTop, P(101.4), 1e-9);
        NEAR(bull ? s.gapTop : s.gapBottom, P(101.6), 1e-9);
        CHECK(s.gapTime == v[26].openTime);
        CHECK(std::string(zoneName(s)) == "MCOB zone");
    }
    r.closeAll(v, 35);
    const Event *trig = findModel(r, "triggered", 4);
    CHECK(trig != nullptr);
    if (trig) {
        CHECK(trig->setup.retest.time == v[34].openTime);
        NEAR(trig->setup.target, P(105.8), 1e-9);
        NEAR(trig->setup.target, level3BodyOf(v, trig->setup), 1e-9);
        // Beyond the MCOB and Level 2 (100.0) by the buffer.
        CHECK(bull ? trig->setup.stop < 100.0 && trig->setup.stop > 99.0
                   : trig->setup.stop > 200 - 100.0 && trig->setup.stop < 200 - 99.0);
    }
    Candle forming = v[35];
    forming.closed = false;
    forming.high = forming.low = forming.close = forming.open;
    r.form(forming);
    const Event *in = findModel(r, "entered", 4);
    CHECK(in != nullptr);
    if (in) {
        NEAR(in->setup.entry, P(101.3), 1e-9);
        CHECK(in->setup.rewardRisk >= 1.5);
    }
    r.closeAll(v, v.size());
    CHECK(findModel(r, "target", 4) != nullptr);
    CHECK(findModel(r, "stopped", 4) == nullptr);
}

static void testModel4Rules()
{
    for (bool bull : {true, false}) {
        testModel4(bull);
        // Model 1's chart: the move after the last bearish candle (25) leaves a
        // gap (26's high 101.6 to 28's low 102.6): it is Model 4's, and Model 1
        // leaves it (Model 1 and Model 4 never share a structure).
        {
            Run r{all()};
            r.closeAll(bull ? bullish() : mirror(bullish()), 37);
            const Event *four = findModel(r, "armed", 4);
            CHECK(four != nullptr);
            if (four) {
                NEAR(bull ? four->setup.gapBottom : four->setup.gapTop, bull ? 101.6 : 200 - 101.6, 1e-9);
                NEAR(bull ? four->setup.gapTop : four->setup.gapBottom, bull ? 102.6 : 200 - 102.6, 1e-9);
            }
            CHECK(findModel(r, "armed", 1) == nullptr);
            const Event *one = findModel(r, "invalidated", 1);
            CHECK(one != nullptr && one->setup.note == "Model 4's structure: a fair value gap followed the MCOB");
            CHECK(findModel(r, "entered", 4) != nullptr);
            CHECK(findModel(r, "entered", 1) == nullptr);
        }
        // The gap is the BOS candle's own (27's high 102.8 to 29's low 104.2),
        // complete one candle after the BOS: Model 1 armed at the BOS, then
        // leaves the structure to Model 4 when 29 closes.
        {
            std::vector<Candle> v = bullish();
            v[28] = bar(28, 102.7, 104.6, 101.5, 104.4); // BOS, no gap before it
            Run r{all()};
            r.closeAll(bull ? v : mirror(v), 29);
            CHECK(findModel(r, "armed", 1) != nullptr);
            CHECK(findModel(r, "armed", 4) == nullptr);
            r.closeAll(bull ? v : mirror(v), 30);
            CHECK(findModel(r, "armed", 4) != nullptr);
            const Event *one = findModel(r, "invalidated", 1);
            CHECK(one != nullptr && one->setup.note == "Model 4's structure: a fair value gap followed the MCOB");
        }
        // No gap anywhere in the move after it: Model 1's, not Model 4's.
        {
            std::vector<Candle> v = bullish();
            v[28] = bar(28, 102.7, 104.6, 101.5, 104.4); // BOS, its low under 26's high
            v[29] = bar(29, 104.4, 106.0, 102.8, 105.8); // its low at 27's high: no gap
            Run r{all()};
            r.closeAll(bull ? v : mirror(v), 30);
            CHECK(findModel(r, "armed", 4) == nullptr);
            CHECK(findModel(r, "armed", 1) != nullptr);
        }
        // The MCOB is the LAST bearish candle before the BOS (27 here, not
        // the lowest one at 25); its gap's third candle is the one after the
        // BOS, so the setup arms when that one closes.
        {
            std::vector<Candle> v = model4Bullish();
            v[27] = bar(27, 101.6, 101.7, 101.0, 101.2); // bearish: the MCOB
            v[28] = bar(28, 101.2, 104.6, 101.1, 104.4); // BOS
            v[29] = bar(29, 104.4, 106.0, 102.0, 105.8); // low 102.0 above 27's high 101.7
            if (!bull)
                v = mirror(v);
            const auto P = [bull](double p) { return bull ? p : 200 - p; };
            Run r{all()};
            r.closeAll(v, 29);
            CHECK(findModel(r, "armed", 4) == nullptr);
            r.closeAll(v, 30);
            const Event *a = findModel(r, "armed", 4);
            CHECK(a != nullptr);
            if (a) {
                CHECK(a->setup.demand.time == v[27].openTime);
                NEAR(bull ? a->setup.zoneTop : a->setup.zoneBottom, P(101.7), 1e-9);
                NEAR(bull ? a->setup.zoneBottom : a->setup.zoneTop, P(101.0), 1e-9);
                NEAR(bull ? a->setup.gapTop : a->setup.gapBottom, P(102.0), 1e-9);
            }
        }
        // A gap after an earlier bearish candle does not count when the last
        // one has none.
        {
            std::vector<Candle> v = model4Bullish();
            v[27] = bar(27, 101.9, 102.0, 101.6, 101.7); // bearish, the last one; a gap after 25 (101.4..101.6)
            v[29] = bar(29, 104.4, 106.0, 101.9, 105.8); // but none after 27: 29's low is under 27's high
            if (!bull)
                v = mirror(v);
            Run r{all()};
            r.closeAll(v, v.size());
            CHECK(findModel(r, "armed", 4) == nullptr);
        }
        // The testing candle closes through the MCOB: invalid, no entry.
        {
            std::vector<Candle> v = model4Bullish();
            v[34] = bar(34, 102.2, 102.3, 99.8, 99.9);
            if (!bull)
                v = mirror(v);
            Run r{all()};
            r.closeAll(v, v.size());
            const Event *e = findModel(r, "invalidated", 4);
            CHECK(e != nullptr);
            if (e)
                CHECK(e->setup.note == (bull ? "a candle closed below the MCOB zone" : "a candle closed above the MCOB zone"));
            CHECK(findModel(r, "entered", 4) == nullptr);
        }
        // Switched off, and alone.
        {
            Settings off = all();
            off.model4 = false;
            Run r(off);
            r.closeAll(bull ? model4Bullish() : mirror(model4Bullish()), 37);
            CHECK(findModel(r, "armed", 4) == nullptr);
            CHECK(findModel(r, "armed", 1) != nullptr);
            Settings onlyFour = all();
            onlyFour.model1 = onlyFour.model2 = onlyFour.model3 = false;
            Run q(onlyFour);
            q.closeAll(bull ? model4Bullish() : mirror(model4Bullish()), 37);
            CHECK(findModel(q, "armed", 1) == nullptr);
            CHECK(findModel(q, "entered", 4) != nullptr);
        }
    }
}

// SBT Model 5, the owner's picture drawn as candles (bullish): Level 1 at 22
// (area of 1 103.0..103.5), Level 2 at 25, the SCOB at 29 (the last bearish
// candle before the BOS, 102.9..103.3, on the area of 1), the BOS at 30, a
// fair value gap after the SCOB (29's high 103.3 to 31's low 104.4, complete
// when 31 closes), Level 3 at 32 (107.0), the test of the SCOB at 36 (low
// 103.1, close 103.6), entry at 37's open, the target at 38.
static std::vector<Candle> model5Bullish()
{
    std::vector<Candle> v = model2Bullish();
    v[36] = bar(36, 104.0, 104.1, 103.1, 103.6); // the test of the SCOB: closes inside the gap after it
    v[37] = bar(37, 103.6, 105.0, 103.5, 104.9); // entry at its open
    return v;
}

static void testModel5(bool bull)
{
    const std::vector<Candle> v = bull ? model5Bullish() : mirror(model5Bullish());
    const auto P = [bull](double p) { return bull ? p : 200 - p; };
    Run r{all()};
    r.closeAll(v, 31);
    CHECK(findModel(r, "armed", 5) == nullptr); // the gap after the SCOB is not complete yet
    r.closeAll(v, 32);
    const Event *armed = findModel(r, "armed", 5);
    CHECK(armed != nullptr);
    if (armed) {
        const Setup &s = armed->setup;
        CHECK(s.direction == (bull ? Direction::Bullish : Direction::Bearish));
        CHECK(s.id == std::string("m5:") + (bull ? "bullish:" : "bearish:") + std::to_string(v[22].openTime));
        CHECK(s.bos.time == v[30].openTime);
        CHECK(s.demand.time == v[29].openTime); // the SCOB
        NEAR(bull ? s.zoneTop : s.zoneBottom, P(103.3), 1e-9);
        NEAR(bull ? s.zoneBottom : s.zoneTop, P(102.9), 1e-9);
        NEAR(bull ? s.gapBottom : s.gapTop, P(103.3), 1e-9);
        NEAR(bull ? s.gapTop : s.gapBottom, P(104.4), 1e-9);
        CHECK(s.gapTime == v[30].openTime);
        CHECK(std::string(zoneName(s)) == "SCOB zone");
    }
    // The same candle is not also taken as Model 4's MCOB.
    CHECK(findModel(r, "armed", 4) == nullptr);
    r.closeAll(v, 37);
    const Event *trig = findModel(r, "triggered", 5);
    CHECK(trig != nullptr);
    if (trig) {
        CHECK(trig->setup.retest.time == v[36].openTime);
        NEAR(trig->setup.target, P(106.8), 1e-9);
        NEAR(trig->setup.target, level3BodyOf(v, trig->setup), 1e-9);
        // Beyond the SCOB (102.9) by the buffer.
        CHECK(bull ? trig->setup.stop < 102.9 && trig->setup.stop > 102.0
                   : trig->setup.stop > 200 - 102.9 && trig->setup.stop < 200 - 102.0);
    }
    Candle forming = v[37];
    forming.closed = false;
    forming.high = forming.low = forming.close = forming.open;
    r.form(forming);
    const Event *in = findModel(r, "entered", 5);
    CHECK(in != nullptr);
    if (in) {
        NEAR(in->setup.entry, P(103.6), 1e-9);
        CHECK(in->setup.rewardRisk >= 1.5);
    }
    r.closeAll(v, v.size());
    CHECK(findModel(r, "target", 5) != nullptr);
    CHECK(findModel(r, "stopped", 5) == nullptr);
}

static void testModel5Rules()
{
    for (bool bull : {true, false}) {
        testModel5(bull);
        // The last bearish candle is under the area of 1: no SCOB, so no
        // Model 5 setup; it is Model 4's MCOB instead.
        {
            std::vector<Candle> v = model5Bullish();
            v[28] = bar(28, 102.7, 102.95, 102.6, 102.9);
            v[29] = bar(29, 102.9, 102.95, 102.5, 102.6); // its high under the area's 103.0
            if (!bull)
                v = mirror(v);
            Run r{all()};
            r.closeAll(v, v.size());
            CHECK(findModel(r, "armed", 5) == nullptr);
            const Event *m4 = findModel(r, "armed", 4);
            CHECK(m4 != nullptr);
            if (m4)
                CHECK(m4->setup.demand.time == v[29].openTime);
        }
        // No gap after the SCOB: no setup.
        {
            std::vector<Candle> v = model5Bullish();
            v[31] = bar(31, 104.6, 106.0, 103.2, 105.8); // its low under the SCOB's high 103.3
            if (!bull)
                v = mirror(v);
            Run r{all()};
            r.closeAll(v, v.size());
            CHECK(findModel(r, "armed", 5) == nullptr);
        }
        // The testing candle closes through the SCOB: invalid, no entry.
        {
            std::vector<Candle> v = model5Bullish();
            v[36] = bar(36, 104.0, 104.1, 102.7, 102.8);
            if (!bull)
                v = mirror(v);
            Run r{all()};
            r.closeAll(v, v.size());
            const Event *e = findModel(r, "invalidated", 5);
            CHECK(e != nullptr);
            if (e)
                CHECK(e->setup.note == (bull ? "a candle closed below the SCOB zone" : "a candle closed above the SCOB zone"));
            CHECK(findModel(r, "entered", 5) == nullptr);
        }
        // Switched off: the same candle is Model 4's MCOB again.
        {
            Settings off = all();
            off.model5 = false;
            Run r(off);
            r.closeAll(bull ? model5Bullish() : mirror(model5Bullish()), 39);
            CHECK(findModel(r, "armed", 5) == nullptr);
            CHECK(findModel(r, "armed", 4) != nullptr);
            Settings onlyFive = all();
            onlyFive.model1 = onlyFive.model2 = onlyFive.model3 = onlyFive.model4 = false;
            Run q(onlyFive);
            q.closeAll(bull ? model5Bullish() : mirror(model5Bullish()), 39);
            CHECK(findModel(q, "armed", 2) == nullptr);
            CHECK(findModel(q, "entered", 5) != nullptr);
        }
    }
}

// The start every chart below shares: the warm-up, Level 1 at 22 (103.5,
// area of 1 103.0..103.5), the pullback to Level 2 at 25 (the area of 2,
// 100.0..101.4).
static std::vector<Candle> warmUpTo25()
{
    std::vector<Candle> v;
    for (int i = 0; i < 20; ++i)
        v.push_back(i % 2 == 0 ? bar(i, 100.0, 100.6, 99.6, 100.3) : bar(i, 100.3, 100.6, 99.6, 100.0));
    v.push_back(bar(20, 100.0, 101.6, 99.9, 101.5));
    v.push_back(bar(21, 101.5, 102.4, 101.4, 102.2));
    v.push_back(bar(22, 102.2, 103.5, 102.0, 103.0)); // 1
    v.push_back(bar(23, 103.0, 103.3, 102.0, 102.2));
    v.push_back(bar(24, 102.2, 102.4, 101.0, 101.2));
    v.push_back(bar(25, 101.2, 101.4, 100.0, 100.3)); // 2: the area of 2
    return v;
}

// SBT Model 7A (bullish): the area of 2 tested again at 28 before the BOS at
// 30, Level 3 at 32 (106.5), the pullback's support at 34 (103.0, confirmed
// by 35 closing above 34's high), broken by 37, the test of the area of 2 at
// 38 (low 101.2, close 101.6), entry at 39's open, the target at 40.
static std::vector<Candle> model7aBullish()
{
    std::vector<Candle> v = warmUpTo25();
    v.push_back(bar(26, 100.3, 101.8, 100.2, 101.7));
    v.push_back(bar(27, 101.7, 102.2, 101.6, 101.8)); // away from the area of 2
    v.push_back(bar(28, 101.8, 101.9, 101.0, 101.3)); // back in it: tested before the BOS
    v.push_back(bar(29, 101.3, 102.8, 101.2, 102.7));
    v.push_back(bar(30, 102.7, 104.6, 102.6, 104.4)); // BOS
    v.push_back(bar(31, 104.4, 106.0, 104.2, 105.8));
    v.push_back(bar(32, 105.8, 106.5, 105.0, 105.2)); // 3
    v.push_back(bar(33, 105.2, 105.6, 104.0, 104.2));
    v.push_back(bar(34, 104.2, 104.4, 103.0, 103.2)); // the support's low
    v.push_back(bar(35, 103.2, 104.8, 103.1, 104.6)); // closes above 34's high: the support
    v.push_back(bar(36, 104.6, 104.7, 103.4, 103.6));
    v.push_back(bar(37, 103.6, 103.7, 102.4, 102.6)); // breaks it
    v.push_back(bar(38, 102.6, 102.7, 101.2, 101.3)); // the test of the area of 2: closes inside it
    v.push_back(bar(39, 101.3, 103.0, 101.2, 102.9)); // entry at its open
    v.push_back(bar(40, 102.9, 106.7, 102.8, 106.6)); // the area of 3 reached
    return v;
}

// SBT Model 7A with the support made too early: 32-33 make a support while
// the leg is still rising (Level 3 not confirmed), 34 makes a new high (the
// real Level 3), and the market falls to the area of 2 at 38 without making
// a new support: the early support does not count, so the test ends 7A.
static std::vector<Candle> model7aEarlySupport()
{
    std::vector<Candle> v = model7aBullish();
    v.resize(31);
    v.push_back(bar(31, 104.4, 105.2, 104.2, 104.9));
    v.push_back(bar(32, 104.9, 105.0, 104.5, 104.6)); // a dip
    v.push_back(bar(33, 104.6, 105.1, 104.5, 105.05)); // closes above 32's high: a support, before Level 3
    v.push_back(bar(34, 105.05, 106.5, 105.0, 105.2)); // a new high: Level 3
    v.push_back(bar(35, 105.2, 105.3, 104.0, 104.2)); // the pullback confirms it
    v.push_back(bar(36, 104.2, 104.3, 103.0, 103.2));
    v.push_back(bar(37, 103.2, 103.3, 102.4, 102.5));
    v.push_back(bar(38, 102.5, 102.6, 101.2, 101.6)); // the test of the area of 2
    v.push_back(bar(39, 101.6, 103.0, 101.5, 102.9));
    return v;
}

// SBT Model 7B (bullish): the area of 2 tested at 28, the IDM order block at
// 30 (101.9..102.6, above the area of 2, taken out by 31) before the BOS at
// 32, Level 3 at 34, a straight pullback through the order block to the test
// at 38, entry at 39's open, the target at 40.
static std::vector<Candle> model7bBullish()
{
    std::vector<Candle> v = warmUpTo25();
    v.push_back(bar(26, 100.3, 101.8, 100.2, 101.7));
    v.push_back(bar(27, 101.7, 102.2, 101.6, 101.8));
    v.push_back(bar(28, 101.8, 101.9, 101.0, 101.3)); // the area of 2 tested
    v.push_back(bar(29, 101.3, 102.6, 101.2, 102.5));
    v.push_back(bar(30, 102.5, 102.6, 101.9, 102.0)); // the IDM order block
    v.push_back(bar(31, 102.0, 103.0, 101.95, 102.9)); // closes above it
    v.push_back(bar(32, 102.9, 104.6, 102.8, 104.4)); // BOS
    v.push_back(bar(33, 104.4, 106.0, 104.2, 105.8));
    v.push_back(bar(34, 105.8, 106.5, 105.0, 105.2)); // 3
    v.push_back(bar(35, 105.2, 105.6, 104.0, 104.2));
    v.push_back(bar(36, 104.2, 104.4, 103.0, 103.2));
    v.push_back(bar(37, 103.2, 103.4, 102.0, 102.2)); // through the order block
    v.push_back(bar(38, 102.2, 102.3, 101.2, 101.3)); // the test of the area of 2: closes inside it
    v.push_back(bar(39, 101.3, 103.0, 101.2, 102.9)); // entry at its open
    v.push_back(bar(40, 102.9, 106.7, 102.8, 106.6)); // the area of 3 reached
    return v;
}

// The rally of Models 8 and 9 (bullish): from Level 2 to a BOS at 28 that
// leaves nothing on the area of 1 (103.0..103.5): a fair value gap under it
// (25's high 101.4 to 27's low 102.8), no bearish candle on it, the BOS
// candle's own gap above it (27's high 103.6 to 29's low 103.7).
static std::vector<Candle> rallyTo29()
{
    std::vector<Candle> v = warmUpTo25();
    v.push_back(bar(26, 100.3, 103.3, 100.2, 103.1));
    v.push_back(bar(27, 103.1, 103.6, 102.8, 103.3));
    v.push_back(bar(28, 103.3, 104.2, 103.2, 104.0)); // BOS
    v.push_back(bar(29, 104.0, 105.5, 103.7, 105.3));
    return v;
}

// SBT Model 8A (bullish): Level 3 at 30 (106.5), the pullback's support at 32
// (104.2, confirmed by 33), broken by 35, the test of the area of 1 at 36
// (low 103.2, close 103.6), entry at 37's open, the target at 38.
static std::vector<Candle> model8aBullish()
{
    std::vector<Candle> v = rallyTo29();
    v.push_back(bar(30, 105.3, 106.5, 105.1, 106.2)); // 3
    v.push_back(bar(31, 106.2, 106.3, 104.9, 105.0));
    v.push_back(bar(32, 105.0, 105.1, 104.2, 104.4)); // the support's low
    v.push_back(bar(33, 104.4, 105.4, 104.3, 105.2)); // closes above 32's high: the support
    v.push_back(bar(34, 105.2, 105.3, 104.5, 104.6));
    v.push_back(bar(35, 104.6, 104.7, 103.8, 103.9)); // breaks it
    v.push_back(bar(36, 103.9, 104.0, 103.2, 103.4)); // the test of the area of 1: closes inside it
    v.push_back(bar(37, 103.4, 105.0, 103.3, 104.9)); // entry at its open
    v.push_back(bar(38, 104.9, 106.7, 104.8, 106.6)); // the area of 3 reached
    return v;
}

// SBT Model 8B (bullish): the IDM order block at 30 (104.6..105.4) in the leg
// to Level 3, taken out by 31 making a new high (Level 3 106.6), a straight
// pullback through it to the test of the area of 1 at 35, entry at 36's
// open, the target at 37.
static std::vector<Candle> model8bBullish()
{
    std::vector<Candle> v = rallyTo29();
    v.push_back(bar(30, 105.3, 105.4, 104.6, 104.8)); // the IDM order block
    v.push_back(bar(31, 104.8, 106.6, 104.7, 106.4)); // a new high closing above it
    v.push_back(bar(32, 106.4, 106.5, 105.4, 105.6));
    v.push_back(bar(33, 105.6, 105.7, 104.4, 104.5));
    v.push_back(bar(34, 104.5, 104.6, 103.9, 104.0));
    v.push_back(bar(35, 104.0, 104.1, 103.2, 103.4)); // the test of the area of 1: closes inside it
    v.push_back(bar(36, 103.4, 105.0, 103.3, 104.9)); // entry at its open
    v.push_back(bar(37, 104.9, 106.8, 104.8, 106.7)); // the area of 3 reached
    return v;
}

// SBT Model 9 (bullish): Level 3 at 30 (107.0), a straight pullback (no
// support, no order block), 34 wicks into the previous PD array (the gap
// 101.4..102.8) and closes within the area of 1 (103.2): the 1st condition,
// entry at 35's open, the target at 36.
static std::vector<Candle> model9Bullish()
{
    std::vector<Candle> v = rallyTo29();
    v.push_back(bar(30, 105.3, 107.0, 105.1, 106.6)); // 3
    v.push_back(bar(31, 106.6, 106.7, 104.9, 105.0));
    v.push_back(bar(32, 105.0, 105.1, 104.2, 104.4));
    v.push_back(bar(33, 104.4, 104.5, 103.7, 103.8));
    v.push_back(bar(34, 103.8, 103.9, 102.6, 103.2)); // into the PD array, closes in the area of 1
    v.push_back(bar(35, 103.2, 104.8, 103.1, 104.7)); // entry at its open
    v.push_back(bar(36, 104.7, 107.2, 104.6, 107.1)); // the area of 3 reached
    return v;
}

// Runs a chart with every model on and checks the model's trade from the
// test to the target: the test candle, the entry, the target, the stop.
static void tradeOf(const std::vector<Candle> &v, bool bull, int model, int test, double entry, double target,
                    double stopAbove, double stopBelow, Run &r)
{
    const auto P = [bull](double p) { return bull ? p : 200 - p; };
    r.closeAll(v, size_t(test + 1));
    const Event *trig = findModel(r, "triggered", model);
    CHECK(trig != nullptr);
    if (trig) {
        CHECK(trig->setup.retest.time == v[size_t(test)].openTime);
        NEAR(trig->setup.target, P(target), 1e-9);
        NEAR(trig->setup.target, level3BodyOf(v, trig->setup), 1e-9);
        CHECK(bull ? trig->setup.stop < stopBelow && trig->setup.stop > stopAbove
                   : trig->setup.stop > 200 - stopBelow && trig->setup.stop < 200 - stopAbove);
    }
    Candle forming = v[size_t(test + 1)];
    forming.closed = false;
    forming.high = forming.low = forming.close = forming.open;
    r.form(forming);
    const Event *in = findModel(r, "entered", model);
    CHECK(in != nullptr);
    if (in) {
        NEAR(in->setup.entry, P(entry), 1e-9);
        CHECK(in->setup.rewardRisk >= 1.5);
    }
    r.closeAll(v, v.size());
    CHECK(findModel(r, "target", model) != nullptr);
    CHECK(findModel(r, "stopped", model) == nullptr);
}

static std::string invalidNote(const Run &r, int model)
{
    const Event *e = findModel(r, "invalidated", model);
    return e ? e->setup.note : std::string();
}

static void testModels7and8and9()
{
    CHECK(modelLabel(71) == "7A" && modelLabel(72) == "7B" && modelLabel(81) == "8A" && modelLabel(82) == "8B");
    CHECK(modelLabel(9) == "9" && modelOfLabel("8B") == 82 && modelOfLabel("9") == 9 && modelOfLabel("6") == 0);
    for (bool bull : {true, false}) {
        const auto P = [bull](double p) { return bull ? p : 200 - p; };
        const auto M = [bull](std::vector<Candle> v) { return bull ? v : mirror(v); };
        const std::string side = bull ? "bullish:" : "bearish:";
        // ---- 7A -----------------------------------------------------------
        {
            const std::vector<Candle> v = M(model7aBullish());
            // (Model 4's MCOB gives the identical trade on this chart: one
            // trade per structure would leave 7A's to it. 7A alone here.)
            Run r{[] { Settings s = all(); s.model4 = false; return s; }()};
            r.closeAll(v, 31);
            const Event *a = findModel(r, "armed", 71);
            CHECK(a != nullptr);
            if (a) {
                CHECK(a->setup.id == "m7a:" + side + std::to_string(v[22].openTime));
                CHECK(std::string(zoneName(a->setup)) == "area of 2");
                CHECK(a->setup.zoneTime == v[25].openTime);
                NEAR(bull ? a->setup.zoneBottom : a->setup.zoneTop, P(100.0), 1e-9);
                NEAR(bull ? a->setup.zoneTop : a->setup.zoneBottom, P(101.4), 1e-9);
            }
            CHECK(findModel(r, "armed", 72) == nullptr); // no order block above the area of 2
            tradeOf(v, bull, 71, 38, 101.3, 105.8, 99.0, 100.0, r);
            const Event *t = findModel(r, "triggered", 71);
            if (t) {
                CHECK(t->setup.induced && !t->setup.inducedByOb);
                CHECK(t->setup.inducement.time == v[34].openTime);
                NEAR(t->setup.inducement.price, P(103.0), 1e-9);
            }
        }
        // 7A: a straight pullback, no support: the test ends it.
        {
            std::vector<Candle> v = model7aBullish();
            v[35] = bar(35, 103.2, 103.3, 102.4, 102.6);
            v[36] = bar(36, 102.6, 102.7, 101.9, 102.0);
            v[37] = bar(37, 102.0, 102.1, 101.6, 101.8);
            Run r{all()};
            r.closeAll(M(v), v.size());
            CHECK(invalidNote(r, 71) == (bull ? "the area of 2 was tested before a support formed above it"
                                              : "the area of 2 was tested before a resistance formed above it"));
            CHECK(findModel(r, "entered", 71) == nullptr);
        }
        // 7A and 7B: the area of 2 not tested before the BOS: neither.
        {
            std::vector<Candle> v = model7aBullish();
            v[28] = bar(28, 101.8, 102.0, 101.5, 101.6);
            v[29] = bar(29, 101.6, 102.8, 101.5, 102.7); // nothing back in the area of 2
            Run r{all()};
            r.closeAll(M(v), v.size());
            CHECK(findModel(r, "armed", 71) == nullptr);
            CHECK(findModel(r, "armed", 72) == nullptr);
            CHECK(findModel(r, "armed", 1) != nullptr || findModel(r, "armed", 4) != nullptr);
        }
        // ---- 7B -----------------------------------------------------------
        {
            const std::vector<Candle> v = M(model7bBullish());
            Run r{all()};
            r.closeAll(v, 33);
            const Event *a = findModel(r, "armed", 72);
            CHECK(a != nullptr);
            if (a) {
                CHECK(a->setup.id == "m7b:" + side + std::to_string(v[22].openTime));
                CHECK(a->setup.induced && a->setup.inducedByOb);
                CHECK(a->setup.inducement.time == v[30].openTime);
                NEAR(bull ? a->setup.inducementBottom : a->setup.inducementTop, P(101.9), 1e-9);
                NEAR(bull ? a->setup.inducementTop : a->setup.inducementBottom, P(102.6), 1e-9);
            }
            tradeOf(v, bull, 72, 38, 101.3, 105.8, 99.0, 100.0, r);
            // 7A on the same chart: no support before the test.
            CHECK(findModel(r, "entered", 71) == nullptr);
        }
        // ---- 8A -----------------------------------------------------------
        {
            const std::vector<Candle> v = M(model8aBullish());
            Run r{all()};
            r.closeAll(v, 29);
            const Event *a = findModel(r, "armed", 81);
            CHECK(a != nullptr);
            if (a) {
                CHECK(a->setup.id == "m8a:" + side + std::to_string(v[22].openTime));
                CHECK(std::string(zoneName(a->setup)) == "area of 1");
                NEAR(bull ? a->setup.zoneBottom : a->setup.zoneTop, P(103.0), 1e-9);
                NEAR(bull ? a->setup.zoneTop : a->setup.zoneBottom, P(103.5), 1e-9);
            }
            tradeOf(v, bull, 81, 36, 103.4, 106.2, 102.0, 103.0, r);
            const Event *t = findModel(r, "triggered", 81);
            if (t) {
                CHECK(t->setup.inducement.time == v[32].openTime);
                NEAR(t->setup.inducement.price, P(104.2), 1e-9);
            }
            // 8B: no order block before the test; 9: the support is an inducement.
            CHECK(invalidNote(r, 82) == (bull ? "the area of 1 was tested before an order block formed above it"
                                              : "the area of 1 was tested before an order block formed above it"));
            CHECK(invalidNote(r, 9) == (bull ? "a support formed above the area of 1: an inducement (Model 8)"
                                             : "a resistance formed below the area of 1: an inducement (Model 8)"));
        }
        // 8A, 8B and 9: a PD array on the area of 1 (a bearish candle on it, Model 5's SCOB): none of them.
        {
            Run r{all()};
            r.closeAll(M(model5Bullish()), 39);
            CHECK(findModel(r, "armed", 81) == nullptr);
            CHECK(findModel(r, "armed", 82) == nullptr);
            CHECK(findModel(r, "armed", 9) == nullptr);
        }
        // The BOS candle's own gap on the area of 1 (Model 3's chart): it ends them.
        {
            Run r{all()};
            r.closeAll(M(model3Bullish()), 30);
            CHECK(findModel(r, "armed", 81) != nullptr);
            CHECK(invalidNote(r, 81) == "a fair value gap is on the area of 1");
            CHECK(findModel(r, "entered", 81) == nullptr);
        }
        // ---- 8B -----------------------------------------------------------
        {
            const std::vector<Candle> v = M(model8bBullish());
            Run r{all()};
            r.closeAll(v, 31);
            const Event *a = findModel(r, "armed", 82);
            CHECK(a != nullptr && !a->setup.induced);
            tradeOf(v, bull, 82, 35, 103.4, 106.4, 102.0, 103.0, r);
            const Event *t = findModel(r, "triggered", 82);
            if (t) {
                CHECK(t->setup.induced && t->setup.inducedByOb);
                CHECK(t->setup.inducement.time == v[30].openTime);
                NEAR(bull ? t->setup.inducementBottom : t->setup.inducementTop, P(104.6), 1e-9);
            }
            CHECK(findModel(r, "entered", 81) == nullptr);
            CHECK(invalidNote(r, 9) == (bull ? "an order block formed above the area of 1: an inducement (Model 8)"
                                             : "an order block formed below the area of 1: an inducement (Model 8)"));
        }
        // ---- 9 ------------------------------------------------------------
        {
            const std::vector<Candle> v = M(model9Bullish());
            Run r{all()};
            r.closeAll(v, 29);
            const Event *a = findModel(r, "armed", 9);
            CHECK(a != nullptr);
            if (a) {
                CHECK(a->setup.id == "m9:" + side + std::to_string(v[22].openTime));
                NEAR(bull ? a->setup.gapBottom : a->setup.gapTop, P(101.4), 1e-9); // the previous PD array
                NEAR(bull ? a->setup.gapTop : a->setup.gapBottom, P(102.8), 1e-9);
            }
            // Just below the PD array's top (102.8) by the buffer, inside it.
            tradeOf(v, bull, 9, 34, 103.2, 106.6, 101.4, 102.8, r);
            CHECK(findModel(r, "entered", 81) == nullptr);
            CHECK(findModel(r, "entered", 82) == nullptr);
        }
        // 7A: a support made before the final Level 3 does not count.
        {
            Run r{all()};
            r.closeAll(M(model7aEarlySupport()), 40);
            CHECK(findModel(r, "triggered", 71) == nullptr);
            CHECK(findModel(r, "entered", 71) == nullptr);
        }
        // 9, the 2nd condition: 34 closes below the area of 1, 35 closes back in it.
        {
            std::vector<Candle> v = model9Bullish();
            v[34] = bar(34, 103.8, 103.9, 102.6, 102.9);
            v[35] = bar(35, 102.9, 103.4, 102.7, 103.2); // back in the area of 1
            v[36] = bar(36, 103.2, 104.8, 103.1, 104.7); // entry at its open
            v.push_back(bar(37, 104.7, 107.2, 104.6, 107.1));
            Run r{all()};
            const std::vector<Candle> w = M(v);
            r.closeAll(w, 35);
            CHECK(findModel(r, "triggered", 9) == nullptr); // closed below the area: wait
            Run q{all()};
            tradeOf(w, bull, 9, 35, 103.2, 106.6, 101.4, 102.8, q);
        }
        // 9: a wick into the PD array that closes ABOVE the area of 1 (beyond
        // its far edge) is not a close within it: no entry on that candle.
        {
            std::vector<Candle> v = model9Bullish();
            v[34] = bar(34, 103.8, 103.9, 102.6, 103.7); // area of 1 103.0..103.5
            Run r{all()};
            r.closeAll(M(v), 35);
            CHECK(findModel(r, "triggered", 9) == nullptr);
        }
        // 9: a close below the PD array ends it.
        {
            std::vector<Candle> v = model9Bullish();
            v[34] = bar(34, 103.8, 103.9, 101.2, 101.3);
            Run r{all()};
            r.closeAll(M(v), v.size());
            CHECK(invalidNote(r, 9) == (bull ? "a candle closed below the previous PD array" : "a candle closed above the previous PD array"));
            CHECK(findModel(r, "entered", 9) == nullptr);
        }
        // Each can be switched off.
        {
            Settings off = all();
            off.model7a = off.model7b = off.model8a = off.model8b = off.model9 = off.model10 = false;
            for (const std::vector<Candle> &v : {model7aBullish(), model7bBullish(), model8aBullish(),
                                                 model8bBullish(), model9Bullish()}) {
                Run r(off);
                r.closeAll(M(v), v.size());
                for (int m : {71, 72, 81, 82, 9})
                    CHECK(findModel(r, "armed", m) == nullptr);
            }
        }
    }
}

// SBT Model 10 (bullish): a rally with a fair value gap (20's high 101.6 to
// 22's low 102.3), Level 1 at 24 (105.5), the area of 2 at 27 (102.6..103.4)
// tested again at 30 before the BOS at 32, Level 3 at 34 (107.5), a straight
// pullback (no inducement), 39 wicks into that gap (the previous PD array below
// the area of 2) and closes within the area of 2 (103.0): the 1st condition,
// entry at 40's open, the target at 41.
static std::vector<Candle> model10Bullish()
{
    std::vector<Candle> v;
    for (int i = 0; i < 20; ++i)
        v.push_back(i % 2 == 0 ? bar(i, 100.0, 100.6, 99.6, 100.3) : bar(i, 100.3, 100.6, 99.6, 100.0));
    v.push_back(bar(20, 100.0, 101.6, 99.9, 101.5));
    v.push_back(bar(21, 101.5, 102.6, 101.4, 102.4));
    v.push_back(bar(22, 102.4, 103.6, 102.3, 103.4)); // the gap 101.6..102.3
    v.push_back(bar(23, 103.4, 104.6, 103.3, 104.4));
    v.push_back(bar(24, 104.4, 105.5, 104.3, 105.0)); // 1
    v.push_back(bar(25, 104.4, 105.2, 104.0, 104.8)); // (a pause: the correction is 26-27)
    v.push_back(bar(26, 104.6, 104.7, 103.0, 103.2));
    v.push_back(bar(27, 103.2, 103.4, 102.6, 102.8)); // 2: the area of 2
    v.push_back(bar(28, 102.8, 103.9, 102.75, 103.8));
    v.push_back(bar(29, 103.8, 104.2, 103.5, 104.0)); // away from it
    v.push_back(bar(30, 104.0, 104.1, 103.0, 103.2)); // back in it: tested before the BOS
    v.push_back(bar(31, 103.2, 104.8, 103.1, 104.6));
    v.push_back(bar(32, 104.6, 106.0, 104.5, 105.8)); // BOS
    v.push_back(bar(33, 105.8, 107.0, 105.7, 106.8));
    v.push_back(bar(34, 106.8, 107.5, 106.6, 107.2)); // 3
    v.push_back(bar(35, 107.2, 107.3, 106.2, 106.4));
    v.push_back(bar(36, 106.4, 106.5, 105.0, 105.2));
    v.push_back(bar(37, 105.2, 105.3, 104.0, 104.2));
    v.push_back(bar(38, 104.2, 104.3, 103.6, 103.7));
    v.push_back(bar(39, 103.7, 103.8, 102.0, 103.0)); // into the gap, closes in the area of 2
    v.push_back(bar(40, 103.0, 104.6, 102.9, 104.5)); // entry at its open
    v.push_back(bar(41, 104.5, 107.7, 104.4, 107.6)); // the area of 3 reached
    return v;
}

static void testModel10()
{
    CHECK(modelLabel(10) == "10" && modelOfLabel("10") == 10);
    for (bool bull : {true, false}) {
        const auto P = [bull](double p) { return bull ? p : 200 - p; };
        const auto M = [bull](std::vector<Candle> v) { return bull ? v : mirror(v); };
        {
            const std::vector<Candle> v = M(model10Bullish());
            Run r{all()};
            r.closeAll(v, 33);
            const Event *a = findModel(r, "armed", 10);
            CHECK(a != nullptr);
            if (a) {
                CHECK(a->setup.id == std::string("m10:") + (bull ? "bullish:" : "bearish:") + std::to_string(v[24].openTime));
                CHECK(std::string(zoneName(a->setup)) == "area of 2");
                CHECK(a->setup.zoneTime == v[27].openTime);
                NEAR(bull ? a->setup.zoneBottom : a->setup.zoneTop, P(102.6), 1e-9);
                NEAR(bull ? a->setup.zoneTop : a->setup.zoneBottom, P(103.4), 1e-9);
                NEAR(bull ? a->setup.gapBottom : a->setup.gapTop, P(101.6), 1e-9); // the previous PD array
                NEAR(bull ? a->setup.gapTop : a->setup.gapBottom, P(102.3), 1e-9);
            }
            // Just below the PD array's top (102.3) by the buffer, inside it.
            tradeOf(v, bull, 10, 39, 103.0, 107.2, 101.6, 102.3, r);
            CHECK(findModel(r, "entered", 71) == nullptr); // no support before the test: not 7A
        }
        // The mitigation: the test of the area of 2 before the BOS (30, its low
        // 103.0). After Level 3, 39 sweeps below it (102.9; not down to the PD
        // array at 102.3) and closes in the area of 2 (103.2): Model 10 trades,
        // the stop beyond the sweep, the area of 2 and Level 2 (102.6).
        {
            std::vector<Candle> v = model10Bullish();
            v[39] = bar(39, 103.7, 103.8, 102.9, 103.2);
            v[40] = bar(40, 103.2, 104.6, 103.1, 104.5);
            const std::vector<Candle> w = M(v);
            Run r{all()};
            r.closeAll(w, 33);
            const Event *a = findModel(r, "armed", 10);
            CHECK(a != nullptr);
            if (a)
                NEAR(a->setup.mitigation, P(103.0), 1e-9);
            r.closeAll(w, 40);
            const Event *trig = findModel(r, "triggered", 10);
            CHECK(trig != nullptr);
            if (trig) {
                CHECK(trig->setup.swept && !trig->setup.pdTouched);
                NEAR(trig->setup.sweepExtreme, P(102.9), 1e-9);
                CHECK(trig->setup.retest.time == w[39].openTime);
                NEAR(trig->setup.target, P(107.2), 1e-9);
                NEAR(trig->setup.target, level3BodyOf(w, trig->setup), 1e-9);
                CHECK(bull ? trig->setup.stop < 102.6 && trig->setup.stop > 101.9
                           : trig->setup.stop > 200 - 102.6 && trig->setup.stop < 200 - 101.9);
            }
            r.closeAll(w, w.size());
            const Event *in = findModel(r, "entered", 10);
            CHECK(in != nullptr);
            if (in)
                NEAR(in->setup.entry, P(103.2), 1e-9);
            CHECK(findModel(r, "target", 10) != nullptr);
        }
        // No sweep: 39 stays above the mitigation (103.1) and closes in the area:
        // neither the PD array nor the mitigation, so it waits.
        {
            std::vector<Candle> v = model10Bullish();
            v[39] = bar(39, 103.7, 103.8, 103.1, 103.2);
            v[40] = bar(40, 103.2, 104.6, 103.1, 104.5);
            Run r{all()};
            r.closeAll(M(v), 41);
            CHECK(findModel(r, "triggered", 10) == nullptr);
        }
        // The 2nd condition: 39 closes below the area of 2, 40 closes back in it.
        {
            std::vector<Candle> v = model10Bullish();
            v[39] = bar(39, 103.7, 103.8, 102.0, 102.4);
            v[40] = bar(40, 102.4, 103.2, 102.2, 103.0); // back in the area of 2
            v[41] = bar(41, 103.0, 104.6, 102.9, 104.5); // entry at its open
            v.push_back(bar(42, 104.5, 107.7, 104.4, 107.6));
            const std::vector<Candle> w = M(v);
            Run r{all()};
            r.closeAll(w, 40);
            CHECK(findModel(r, "triggered", 10) == nullptr); // closed below the area: wait
            Run q{all()};
            tradeOf(w, bull, 10, 40, 103.0, 107.2, 101.6, 102.3, q);
        }
        // A close below the PD array ends it.
        {
            std::vector<Candle> v = model10Bullish();
            v[39] = bar(39, 103.7, 103.8, 101.0, 101.4);
            Run r{all()};
            r.closeAll(M(v), v.size());
            CHECK(invalidNote(r, 10) == (bull ? "a candle closed below the previous PD array" : "a candle closed above the previous PD array"));
            CHECK(findModel(r, "entered", 10) == nullptr);
        }
        // An inducement (a support above the area of 2) ends it: 7A's setup.
        {
            std::vector<Candle> v = model10Bullish();
            v[37] = bar(37, 105.2, 106.8, 105.1, 106.6); // closes above 36's high: a support at 105.0
            v[38] = bar(38, 106.6, 106.7, 103.6, 103.7);
            Run r{all()};
            r.closeAll(M(v), v.size());
            CHECK(invalidNote(r, 10) == (bull ? "a support formed above the area of 2: an inducement (Model 7)"
                                              : "a resistance formed below the area of 2: an inducement (Model 7)"));
            CHECK(findModel(r, "entered", 10) == nullptr);
        }
        // No PD array tested at or overlapping the area of 2: no setup.
        {
            std::vector<Candle> v = model10Bullish();
            v[23] = bar(23, 103.4, 104.6, 102.5, 104.4); // no gap over the area of 2 (21's high 102.6)
            v[29] = bar(29, 103.8, 104.2, 103.4, 104.0); // no gap over it (27's high 103.4)
            v[30] = bar(30, 104.0, 104.1, 103.5, 103.7); // not back in the area of 2
            v[31] = bar(31, 103.7, 104.8, 103.6, 104.6);
            Run r{all()};
            r.closeAll(M(v), 41); // (41 closes above Level 3: a new structure)
            CHECK(findModel(r, "armed", 10) == nullptr);
            CHECK(findModel(r, "armed", 1) != nullptr || findModel(r, "armed", 4) != nullptr);
        }
        // Switched off.
        {
            Settings off = all();
            off.model10 = false;
            Run r(off);
            r.closeAll(M(model10Bullish()), 42);
            CHECK(findModel(r, "armed", 10) == nullptr);
        }
    }
}

// The trader's conditions when Models 1 to 5 do not apply.
static void testConditions()
{
    for (bool bull : {true, false}) {
        const auto M = [bull](std::vector<Candle> v) { return bull ? v : mirror(v); };
        const auto noteOf = [](const Run &r, int model, const std::string &kind) {
            const Event *e = findModel(r, kind, model);
            return e ? e->setup.note : std::string("(none)");
        };
        Settings off = all();
        off.conditions = false;
        // 1. The PD array already mitigated: Model 7A's chart, whose area of 2
        // (Model 1's zone) was tested again before the BOS.
        {
            Run r{all()};
            r.closeAll(M(model7aBullish()), 40); // (40 closes above Level 3: a new structure)
            CHECK(findModel(r, "armed", 1) == nullptr);
            CHECK(noteOf(r, 1, "invalidated") == "the Level 2 zone was already tested before the BOS (mitigated)");
            // Model 7A is the one for it; Model 4's MCOB gives the identical
            // trade, which is opened once (one trade per structure).
            CHECK(findModel(r, "entered", 71) != nullptr || noteOf(r, 71, "skipped").find("the same trade as SBT Model") == 0);
            Settings noFour = off;
            noFour.model4 = false; // (Model 4 takes this structure otherwise)
            Run q(noFour);
            q.closeAll(M(model7aBullish()), 41);
            CHECK(findModel(q, "armed", 1) != nullptr);
        }
        // 1. The MCOB tested again before the BOS (28 dips back into it).
        {
            std::vector<Candle> v = model4Bullish();
            v.resize(28);
            v.push_back(bar(28, 102.7, 103.0, 101.3, 102.9)); // back in the MCOB, no close above Level 1
            v.push_back(bar(29, 102.9, 104.6, 102.8, 104.4)); // BOS
            v.push_back(bar(30, 104.4, 106.0, 104.2, 105.8));
            Run r{all()};
            r.closeAll(M(v), v.size());
            CHECK(findModel(r, "armed", 4) == nullptr);
            CHECK(noteOf(r, 4, "invalidated") == "the MCOB zone was already tested before the BOS (mitigated)");
            Run q(off);
            q.closeAll(M(v), v.size());
            CHECK(findModel(q, "armed", 4) != nullptr);
        }
        // 3. A second test: 29 reached the zone while making a new high (the
        // first test); the test at 34 is the second one.
        {
            std::vector<Candle> v = bullish();
            v[29] = bar(29, 104.4, 106.0, 101.3, 105.8);
            Run r{modelOne()};
            r.closeAll(M(v), v.size());
            CHECK(findModel(r, "triggered", 1) == nullptr);
            CHECK(noteOf(r, 1, "invalidated") == "the market came back to the Level 2 zone a second time");
            Settings one = modelOne();
            one.conditions = false;
            Run q(one);
            q.closeAll(M(v), v.size());
            CHECK(findModel(q, "triggered", 1) != nullptr);
        }
        // 4. The old area of 1 becomes the new area of 2: after Model 1's
        // structure (area of 1 103.2..103.5, Level 3 at 30), the pullback's
        // lowest bearish candle at 33 (103.1..103.8) overlaps it, then the
        // BOS above 30 at 36.
        {
            std::vector<Candle> v = bullish();
            v.resize(32);
            v.push_back(bar(32, 104.2, 104.4, 103.4, 103.6));
            v.push_back(bar(33, 103.6, 103.8, 103.1, 103.3)); // the new area of 2
            v.push_back(bar(34, 103.3, 104.8, 103.2, 104.6));
            v.push_back(bar(35, 104.6, 106.0, 104.5, 105.8));
            v.push_back(bar(36, 105.8, 107.4, 105.7, 107.2)); // BOS above 106.5
            Run r{modelOne()};
            r.closeAll(M(v), v.size());
            const std::string second = std::string(bull ? "bullish:" : "bearish:") + std::to_string(v[30].openTime);
            bool found = false;
            for (const Event &e : r.events) {
                if (e.setup.model == 1 && e.setup.id == second) {
                    found = true;
                    CHECK(e.kind == "invalidated");
                    CHECK(e.setup.note == "the area of 2 overlaps the previous structure's area of 1");
                }
            }
            CHECK(found);
            Settings one = modelOne();
            one.conditions = false;
            Run q(one);
            q.closeAll(M(v), v.size());
            bool armed = false;
            for (const Event &e : q.events)
                armed = armed || (e.kind == "armed" && e.setup.id == second);
            CHECK(armed);
        }
    }
}

// ---- THE SHARED VALIDATION ---------------------------------------------------

// A candle with no time of its own (the pattern tests read only prices).
static Candle k(double o, double h, double l, double c) { return bar(0, o, h, l, c); }

static std::vector<Candle> mirrorAll(std::vector<Candle> v)
{
    return mirror(v);
}

// The structure filter: a pullback must reach minCorrectionAtr ATRs (1 by
// default) before the high it comes from is a Level 1; a smaller dip inside
// the move is ignored and the leg goes on to the next high.
static void testMinCorrection()
{
    for (bool bull : {true, false}) {
        const auto M = [bull](std::vector<Candle> v) { return bull ? v : mirror(v); };
        const auto P = [bull](double p) { return bull ? p : 200 - p; };
        const Direction d = bull ? Direction::Bullish : Direction::Bearish;
        std::vector<Candle> v = bullish();
        v.resize(30);                                       // the BOS at 28, the leg from it
        v.push_back(bar(30, 105.8, 106.5, 105.7, 106.3));   // a high
        v.push_back(bar(31, 106.3, 106.4, 105.6, 105.65));  // closes under 30's low: a dip of 0.9
        v.push_back(bar(32, 105.65, 107.5, 105.6, 107.3));  // the move goes on: a new high
        v.push_back(bar(33, 107.3, 107.4, 105.0, 105.2));   // a real pullback, 2.5 deep
        const std::vector<Candle> w = M(v);
        {
            Run r{all()};
            r.closeAll(w, 32);
            CHECK(r.engine.atr() > 0.9);                    // the dip is under 1 ATR
            CHECK(r.engine.leg(d).index >= 0);              // still the same leg: no Level 1 at 106.5
            NEAR(r.engine.leg(d).price, P(106.5), 1e-9);
            r.closeAll(w, 33);
            NEAR(r.engine.leg(d).price, P(107.5), 1e-9);    // the leg went on
            Run q{all()};
            q.closeAll(w, 34);
            CHECK(q.engine.leg(d).index < 0);
            NEAR(q.engine.candidate(d).price, P(107.5), 1e-9); // the deeper pullback makes it a Level 1
        }
        {
            Settings any = all();
            any.minCorrectionAtr = 0;                       // the old reading: any close under the candle
            Run r(any);
            r.closeAll(w, 32);
            CHECK(r.engine.leg(d).index < 0);
            NEAR(r.engine.candidate(d).price, P(106.5), 1e-9);
        }
    }
}

static void testImpulseCorrectionPatterns()
{
    for (bool bull : {true, false}) {
        const auto M = [bull](std::vector<Candle> v) { return bull ? v : mirrorAll(v); };
        // Pattern 1: one correction candle, one impulse candle closing above its high.
        {
            const std::vector<Candle> v = M({k(10, 10.5, 9, 9.2), k(9.2, 10.8, 9.1, 10.7)});
            CHECK(impulseCorrection(v, 0, 1, bull) == 1);
            // The impulse closing under the correction's high: not yet.
            const std::vector<Candle> w = M({k(10, 10.5, 9, 9.2), k(9.2, 10.4, 9.1, 10.3)});
            CHECK(impulseCorrection(w, 0, 1, bull) == 0);
        }
        // Pattern 1 with a longer impulse: one correction candle, then three
        // candles until one closes above its high (by the BOS).
        {
            const std::vector<Candle> v = M({k(9.5, 10.5, 9.4, 10.4), k(10.4, 10.5, 9.0, 9.2), k(9.2, 9.9, 9.1, 9.8),
                                             k(9.8, 10.4, 9.7, 10.3), k(10.3, 10.9, 10.2, 10.8)});
            // strict: no 1 + 1; but 2 and 3 are inside 1 (merged), and 4 closes
            // above the mother candle's high: the inside bar rule.
            CHECK(impulseCorrection(v, 1, 4, bull) == 3);
            CHECK(impulseCorrection(v, 1, 4, bull, false) == 1); // flexible: the impulse may take 3 candles
            // The impulse must close above it no later than 'last' (the BOS).
            CHECK(impulseCorrection(v, 1, 3, bull, false) == 0);
            // The turn candle going with the trend (a hammer at the low): the
            // correction is the candle before it.
            const std::vector<Candle> h = M({k(9.5, 10.5, 9.4, 10.4), k(10.4, 10.5, 9.4, 9.5), k(9.5, 9.9, 9.0, 9.8),
                                             k(9.8, 10.7, 9.7, 10.6)});
            CHECK(impulseCorrection(h, 2, 3, bull) == 0);        // strict: the hammer is the impulse and closes under 10.5
            CHECK(impulseCorrection(h, 2, 3, bull, false) == 1);
        }
        // Pattern 2: two correction candles, then the impulse closing above
        // the higher of their highs (10.5), here on its second candle.
        {
            const std::vector<Candle> v = M({k(9.6, 10.4, 9.4, 10.3), k(10.3, 10.5, 9.5, 9.6), k(9.6, 9.8, 9.0, 9.1),
                                             k(9.1, 9.7, 9.05, 9.6), k(9.6, 10.7, 9.5, 10.6)});
            CHECK(impulseCorrection(v, 2, 4, bull) == 2);
            // Closing above the second candle's high (9.8) only: not beyond the correction.
            std::vector<Candle> w = {k(9.6, 10.4, 9.4, 10.3), k(10.3, 10.5, 9.5, 9.6), k(9.6, 9.8, 9.0, 9.1),
                                     k(9.1, 9.85, 9.05, 9.7), k(9.7, 10.4, 9.5, 10.3)};
            CHECK(impulseCorrection(M(w), 2, 4, bull) == 0);
            CHECK(impulseCorrection(v, 2, 3, bull) == 0);
        }
        // Three correction candles in a row: none of the patterns.
        {
            const std::vector<Candle> v = M({k(10.4, 11.0, 10.3, 10.9), k(10.9, 11.0, 10.0, 10.2), k(10.2, 10.3, 9.5, 9.6),
                                             k(9.6, 9.8, 9.0, 9.1), k(9.1, 11.5, 9.05, 11.4)});
            CHECK(impulseCorrection(v, 3, 4, bull) == 0);
        }
        // Pattern 3, the inside bar rule: three bearish candles, the last
        // inside the one before it (merged into it): a correction of two.
        {
            const std::vector<Candle> v = M({k(10.4, 11.0, 10.3, 10.9), k(10.9, 11.0, 10.0, 10.2), k(10.2, 10.3, 9.0, 9.2),
                                             k(9.8, 10.0, 9.1, 9.3), k(9.3, 11.5, 9.2, 11.4)});
            CHECK(impulseCorrection(v, 2, 4, bull) == 3);
            // Not inside (its low under the mother's): three candles, none.
            const std::vector<Candle> w = M({k(10.4, 11.0, 10.3, 10.9), k(10.9, 11.0, 10.0, 10.2), k(10.2, 10.3, 9.0, 9.2),
                                             k(9.8, 10.0, 8.9, 9.3), k(9.3, 11.5, 9.2, 11.4)});
            CHECK(impulseCorrection(w, 3, 4, bull) == 0);
        }
        // Nothing against the trend at the turn: none of the three.
        {
            const std::vector<Candle> v = M({k(9, 9.6, 8.9, 9.5), k(9.5, 10.0, 9.4, 9.9), k(9.9, 10.5, 9.8, 10.4)});
            CHECK(impulseCorrection(v, 0, 2, bull) == 0);
        }
    }
}

// An earlier bullish structure in front of a chart (at 95-98: Level 1 98.0,
// Level 2 96.2, the BOS 98.5), rising into the chart's warm-up at 100: the
// chart's own structure then has a higher low.
static std::vector<Candle> trended(const std::vector<Candle> &v)
{
    std::vector<Candle> out;
    for (int i = 0; i < 6; ++i)
        out.push_back(i % 2 == 0 ? bar(i, 95.0, 95.6, 94.6, 95.3) : bar(i, 95.3, 95.6, 94.6, 95.0));
    out.push_back(bar(6, 95.0, 96.6, 94.9, 96.5));
    out.push_back(bar(7, 96.5, 97.5, 96.4, 97.3));
    out.push_back(bar(8, 97.3, 98.0, 97.1, 97.6));  // 1
    out.push_back(bar(9, 97.6, 97.7, 96.8, 97.0));  // the pullback
    out.push_back(bar(10, 97.0, 97.1, 96.2, 96.4)); // 2
    out.push_back(bar(11, 96.4, 97.6, 96.3, 97.5)); // the impulse
    out.push_back(bar(12, 97.5, 98.6, 97.4, 98.5)); // BOS
    out.push_back(bar(13, 98.5, 99.6, 98.4, 99.5));
    out.push_back(bar(14, 99.5, 100.6, 99.4, 100.3));
    const int shift = int(out.size());
    for (const Candle &c : v) {
        Candle m = c;
        m.openTime += shift * 60000LL;
        out.push_back(m);
    }
    return out;
}

// The order of the models: one trade at a time on a structure, the models
// read in line (1, 2, 3, 4, 5, 7A, 7B, 8A, 8B, 9, 10): the first one whose
// entry comes takes it; a stop hands it on to the next one at once, a target
// closes it.
static void testModelOrder()
{
    CHECK(modelPlace(1) == 0 && modelPlace(2) == 1 && modelPlace(3) == 2 && modelPlace(4) == 3 && modelPlace(5) == 4);
    CHECK(modelPlace(71) == 5 && modelPlace(72) == 6 && modelPlace(81) == 7 && modelPlace(82) == 8);
    CHECK(modelPlace(9) == 9 && modelPlace(10) == 10 && modelPlace(6) == 11);
    CHECK(Settings().modelOrder); // on by default
    Settings on = all();
    on.modelOrder = true;
    const std::string trading = " is trading the structure (if its stop is hit, this model carries on)";
    for (bool bull : {true, false}) {
        const auto M = [bull](std::vector<Candle> v) { return bull ? v : mirror(v); };
        const auto modelSetup = [](const Run &r, int model) -> const Setup * {
            for (const Setup &s : r.engine.setups()) {
                if (s.model == model)
                    return &s;
            }
            return nullptr;
        };
        // The model's event carried on from another model (its last one of that kind).
        const auto carried = [](const Run &r, const std::string &kind, int model) -> const Event * {
            const Event *found = nullptr;
            for (const Event &e : r.events) {
                if (e.kind == kind && e.setup.model == model && e.setup.shiftedFrom != 0)
                    found = &e;
            }
            return found;
        };
        // Model 2's chart: Models 1, 2, 3 and 5 are armed side by side (none
        // waits for another while they are only armed). Candle 36 tests 2, 3
        // and 5: Model 2, first in line, takes the structure; the others wait
        // behind its trade, and its target closes them.
        {
            const std::vector<Candle> v = M(model2Bullish());
            Run r(on);
            r.closeAll(v, 36);
            CHECK(findModel(r, "armed", 1) && findModel(r, "armed", 2) && findModel(r, "armed", 3) && findModel(r, "armed", 5));
            r.closeAll(v, 37);
            CHECK(findModel(r, "triggered", 2) != nullptr);
            CHECK(findModel(r, "triggered", 3) == nullptr && findModel(r, "triggered", 5) == nullptr);
            const Setup *waiting = modelSetup(r, 1);
            CHECK(waiting && waiting->standby && waiting->leftFor == 2 && waiting->note == "SBT Model 2" + trading);
            // 3 and 5 were tested on that candle too: their first test is gone with Model 2's trade.
            for (int m : {3, 5}) {
                const Setup *held = modelSetup(r, m);
                CHECK(held && !held->standby && held->leftFor == 2
                      && held->note == "its zone was tested while SBT Model 2 was trading the structure (only the first test counts)");
            }
            if (const Setup *one = modelSetup(r, 1))
                CHECK(afterInvalidation(*one)
                      == "Held back while SBT Model 2 trades the structure: if its stop is hit, it carries on as SBT Model 1; "
                         "at its target, it is closed.");
            r.closeAll(v, v.size());
            CHECK(findModel(r, "target", 2) != nullptr && r.count("entered") == 1);
            const Setup *one = modelSetup(r, 1);
            CHECK(one && !one->standby && one->note == "SBT Model 2 traded the structure first");
            if (one)
                CHECK(afterInvalidation(*one) == "Closed: the bot waits for the market to make a new structure.");
            const Setup *three = modelSetup(r, 3);
            CHECK(three && !three->standby
                  && three->note == "its zone was tested while SBT Model 2 was trading the structure (only the first test counts)");
            // Without the order, Model 3 takes the retest too, beside Model 2:
            // the same zone and the same stop (at the same previous PD array)
            // make it the same trade, not taken twice.
            Run off(all());
            off.closeAll(v, v.size());
            CHECK(findModel(off, "entered", 2) && findModel(off, "triggered", 3));
            const Event *twin = findModel(off, "skipped", 3);
            CHECK(twin && twin->setup.note == "the same trade as SBT Model 2 (one trade per structure)");
        }
        // Model 4's chart: Model 3 trades it first (its test at 32) and is
        // stopped out at 33. Model 4, held back behind it, carries on at once,
        // and its test at 34 trades it to Level 3.
        {
            const std::vector<Candle> v = M(model4Bullish());
            Run r(on);
            r.closeAll(v, 33);
            const Setup *four = modelSetup(r, 4);
            CHECK(four && four->standby && four->leftFor == 3 && four->note == "SBT Model 3" + trading);
            r.closeAll(v, 34);
            const Event *stop = findModel(r, "stopped", 3);
            CHECK(stop && stop->setup.handedTo == 4);
            const Event *armed = carried(r, "armed", 4);
            CHECK(armed != nullptr);
            if (armed) {
                CHECK(armed->setup.shiftedFrom == 3 && armed->setup.shiftedOnStop);
                CHECK(armed->setup.leftFor == 0 && !armed->setup.standby && armed->setup.note.empty());
                CHECK(armed->setup.updated == v[33].openTime);
            }
            r.closeAll(v, v.size());
            const Event *trig = findModel(r, "triggered", 4);
            CHECK(trig && trig->setup.retest.time == v[34].openTime && trig->setup.shiftedOnStop);
            CHECK(findModel(r, "target", 4) != nullptr && r.count("entered") == 2);
        }
        // Model 10's chart: Model 3 stopped out at 37 hands the structure to
        // Model 4 (tested on that candle), Model 4 stopped out at 39 to Model 10
        // (its 1st condition on that candle), which reaches Level 3. One trade
        // at a time: 3, then 4, then 10.
        {
            const std::vector<Candle> v = M(model10Bullish());
            Run r(on);
            r.closeAll(v, v.size());
            const Event *four = carried(r, "triggered", 4);
            CHECK(four && four->setup.shiftedFrom == 3 && four->setup.shiftedOnStop && four->setup.retest.time == v[37].openTime);
            const Event *ten = carried(r, "triggered", 10);
            CHECK(ten && ten->setup.shiftedFrom == 4 && ten->setup.shiftedOnStop && ten->setup.retest.time == v[39].openTime);
            const Event *three = findModel(r, "stopped", 3);
            CHECK(three && three->setup.handedTo == 4);
            const Event *fourOut = findModel(r, "stopped", 4);
            CHECK(fourOut && fourOut->setup.handedTo == 10);
            CHECK(findModel(r, "target", 10) != nullptr && r.count("entered") == 3);
            // 7A, held back too, was ended by its own rules meanwhile: its card says so.
            const Setup *sevenA = modelSetup(r, 71);
            CHECK(sevenA && !sevenA->standby
                  && sevenA->note
                      == (bull ? "the area of 2 was tested before a support formed above it"
                               : "the area of 2 was tested before a resistance formed above it"));
        }
        // Live, with the first touch (touchEntry): the forming candle 36 of
        // Model 2's chart touches the area of 1. Model 2, first in line, opens
        // the trade; Models 3 and 5 (the same touch) do not.
        {
            Settings touch = on;
            touch.touchEntry = true;
            const std::vector<Candle> v = M(model2Bullish());
            Run r(touch);
            r.closeAll(v, 36);
            Candle forming = v[36];
            forming.closed = false;
            r.form(forming);
            CHECK(findModel(r, "entered", 2) != nullptr);
            CHECK(findModel(r, "entered", 3) == nullptr && findModel(r, "entered", 5) == nullptr);
            r.closeAll(v, v.size());
            CHECK(r.count("entered") == 1 && findModel(r, "target", 2) != nullptr);
        }
    }
}

// Only one model on, the shared validation on.
static Settings only(int model)
{
    Settings s;
    s.model1 = model == 1;
    s.model2 = model == 2;
    s.model3 = model == 3;
    s.model4 = model == 4;
    s.model5 = model == 5;
    s.model7a = model == 71;
    s.model7b = model == 72;
    s.model8a = model == 81;
    s.model8b = model == 82;
    s.model9 = model == 9;
    s.model10 = model == 10;
    return s;
}

static int waits(const Run &r)
{
    int n = 0;
    for (const Event &e : r.events)
        n += e.kind == "wait";
    return n;
}

// THE STOP OF EVERY MODEL: just below the previous PD array's top (bearish:
// just above its bottom), the nearest unbroken one of the setup's side beyond
// its zone; without one, beyond the zone as before.
static void testStopAtPreviousPdArray()
{
    // Each model's own chart, alone: the previous PD array below its zone
    // (bullish; 0 0: none) and the stop just below its top by the buffer
    // (a quarter ATR, about 0.3 here). Models 1, 4, 7A and 7B find none below
    // the area of 2 on their charts: their stop stays beyond the zone and
    // Level 2 (100.0).
    const struct { int model; std::vector<Candle> chart; double bottom, top; } charts[] = {
        {2, model2Bullish(), 102.8, 102.9}, {3, model3Bullish(), 101.6, 102.6}, {5, model5Bullish(), 101.6, 102.6},
        {81, model8aBullish(), 101.4, 102.8}, {82, model8bBullish(), 101.4, 102.8}, {9, model9Bullish(), 101.4, 102.8},
        {10, model10Bullish(), 101.6, 102.3}, {1, bullish(), 0, 0}, {4, model4Bullish(), 0, 0},
        {71, model7aBullish(), 0, 0}, {72, model7bBullish(), 0, 0}};
    for (bool bull : {true, false}) {
        const auto M = [bull](std::vector<Candle> v) { return bull ? v : mirror(v); };
        const auto P = [bull](double p) { return bull ? p : 200 - p; };
        for (const auto &c : charts) {
            Settings x = only(c.model);
            x.validation = false; // the chart alone (no earlier structure in front)
            Run r(x);
            const std::vector<Candle> v = M(c.chart);
            r.closeAll(v, v.size());
            const Event *in = findModel(r, "entered", c.model);
            CHECK(in != nullptr);
            if (!in)
                continue;
            const Setup &s = in->setup;
            if (c.top == 0) {
                CHECK(s.previousTop == 0 && s.previousBottom == 0);
                CHECK(bull ? s.stop < 100.0 && s.stop > 99.5 : s.stop > 100.0 && s.stop < 100.5);
                continue;
            }
            NEAR(bull ? s.previousBottom : s.previousTop, P(c.bottom), 1e-9);
            NEAR(bull ? s.previousTop : s.previousBottom, P(c.top), 1e-9);
            CHECK(bull ? s.previousTop < s.zoneBottom : s.previousBottom > s.zoneTop); // beyond the zone
            CHECK(bull ? s.stop < c.top && s.stop > c.top - 0.5 : s.stop > 200 - c.top && s.stop < 200 - c.top + 0.5);
            if (c.model == 9 || c.model == 10) // the PD array they wait for
                CHECK(s.previousTop == s.gapTop && s.previousBottom == s.gapBottom && s.previousTime == s.gapTime);
        }
    }
    // A fixed stop in pips still wins over it.
    {
        Settings x = only(2);
        x.validation = false;
        x.fixedStop = 1.0;
        Run r(x);
        const std::vector<Candle> v = model2Bullish();
        r.closeAll(v, v.size());
        const Event *in = findModel(r, "entered", 2);
        CHECK(in != nullptr);
        if (in)
            NEAR(in->setup.stop, in->setup.entry - 1.0, 1e-9);
    }
}

static void testSharedValidation()
{
    const std::vector<std::pair<int, std::vector<Candle>>> charts = {
        {1, bullish()}, {2, model2Bullish()}, {3, model3Bullish()}, {4, model4Bullish()}, {5, model5Bullish()},
        {71, model7aBullish()}, {72, model7bBullish()}, {81, model8aBullish()}, {82, model8bBullish()},
        {9, model9Bullish()}, {10, model10Bullish()}};
    const std::string shiftUp = "WAIT: momentum shift: the bearish trend is broken (a close above its last lower high); "
                                "not traded, the next bullish BOS is";
    const std::string shiftDown = "WAIT: momentum shift: the bullish trend is broken (a close below its last higher low); "
                                  "not traded, the next bearish BOS is";
    for (bool bull : {true, false}) {
        const auto M = [bull](std::vector<Candle> v) { return bull ? v : mirror(v); };
        for (const auto &chart : charts) {
            const int model = chart.first;
            // Models 7A, 7B and 10 test the area of 2 BEFORE the BOS: the move
            // from Level 2 is no 1 + 1 or 2 + 2 impulse, so they need the
            // flexible impulse (the strict one is a WAIT on their charts).
            const bool slow = model == 71 || model == 72 || model == 10;
            // 1. The earlier structure in front is the momentum shift (not
            // traded); 2-4. this chart's BOS follows it with a higher low and a
            // valid impulse-correction; 5. the model trades by its own rules.
            {
                Settings s = only(model);
                s.strictImpulse = !slow;
                Run r(s);
                const std::vector<Candle> v = M(trended(chart.second));
                r.closeAll(v, v.size());
                const Event *first = nullptr;
                for (const Event &e : r.events)
                    first = !first && e.kind == "wait" ? &e : first;
                CHECK(first != nullptr);
                if (first)
                    CHECK(first->setup.note == (bull ? shiftUp : shiftDown));
                const Event *in = findModel(r, "entered", model);
                CHECK(in != nullptr);
                CHECK(findModel(r, "target", model) != nullptr);
                // The same entry, stop and target as the model's own run.
                Run plain{[model] { Settings x = only(model); x.validation = false; return x; }()};
                const std::vector<Candle> u = M(chart.second);
                plain.closeAll(u, u.size());
                const Event *own = findModel(plain, "entered", model);
                CHECK(own != nullptr);
                if (in && own) {
                    NEAR(in->setup.entry, own->setup.entry, 1e-9);
                    NEAR(in->setup.target, own->setup.target, 1e-9);
                    // The same stop (the ATR of the longer chart differs a little),
                    // unless the earlier structure in front left a previous PD
                    // array beyond the zone where the chart alone has none (the
                    // models of the area of 2 without their own: 1, 4, 7A and 7B,
                    // its PD array 98.6..99.4): then just below that one's top
                    // (bearish: above its bottom).
                    const bool same = in->setup.previousTop == own->setup.previousTop
                        && in->setup.previousBottom == own->setup.previousBottom;
                    const bool areaOf2 = model == 1 || model == 4 || model == 71 || model == 72;
                    CHECK(same != areaOf2);
                    if (areaOf2)
                        NEAR(bull ? in->setup.previousTop : 200 - in->setup.previousBottom, 99.4, 1e-9);
                    if (same)
                        NEAR(in->setup.stop, own->setup.stop, 0.05);
                    else
                        CHECK(bull ? in->setup.stop < in->setup.previousTop && in->setup.stop > in->setup.previousTop - 1
                                   : in->setup.stop > in->setup.previousBottom && in->setup.stop < in->setup.previousBottom + 1);
                    CHECK(in->setup.zoneTop == own->setup.zoneTop && in->setup.zoneBottom == own->setup.zoneBottom);
                }
                if (slow) {
                    Run strict{only(model)};
                    strict.closeAll(v, v.size());
                    CHECK(findModel(strict, "entered", model) == nullptr);
                }
            }
            // Without the earlier structure, this chart's break is the momentum
            // shift itself: WAIT, no model armed on it.
            {
                Run r{only(model)};
                const std::vector<Candle> v = M(chart.second);
                r.closeAll(v, v.size());
                const Event *wait = nullptr;
                for (const Event &e : r.events)
                    wait = !wait && e.kind == "wait" ? &e : wait;
                CHECK(wait != nullptr);
                if (wait) {
                    CHECK(wait->setup.note == (bull ? shiftUp : shiftDown));
                    for (const Event &e : r.events)
                        CHECK(!(e.kind == "armed" && e.setup.bos.time == wait->setup.bos.time));
                }
            }
        }
        // The momentum shift with every model on: one WAIT, nothing armed.
        {
            Settings every;
            Run r(every);
            const std::vector<Candle> v = M(bullish());
            r.closeAll(v, 29);
            CHECK(waits(r) == 1);
            for (const Event &e : r.events)
                CHECK(e.kind == "wait" || e.setup.model == 0);
            const Validation &check = r.engine.validation();
            CHECK(!check.passed && check.momentumShift);
            CHECK(check.reason == (bull ? shiftUp : shiftDown).substr(6));
            NEAR(check.msHigh, bull ? 103.5 : 200 - 103.5, 1e-9); // the broken lower high (Level 1)
            NEAR(check.msLow, bull ? 100.0 : 200 - 100.0, 1e-9);  // the bottom of the old trend (Level 2)
            // The turn itself was valid: 23 is inside 22 (merged into it), so
            // the correction is 24-25, the inside bar rule.
            CHECK(check.pattern == 3);
        }
        // After the momentum shift (96.2) the result is shared by all of them.
        {
            Settings every;
            Run r(every);
            const std::vector<Candle> v = M(trended(bullish()));
            r.closeAll(v, 15 + 29);
            const Validation &check = r.engine.validation();
            CHECK(check.passed && check.trend && check.pattern == 3 && !check.momentumShift);
            NEAR(check.previousLevel2, bull ? 96.2 : 200 - 96.2, 1e-9);
            NEAR(check.msLow, bull ? 96.2 : 200 - 96.2, 1e-9);
            NEAR(check.msHigh, bull ? 98.0 : 200 - 98.0, 1e-9);
            CHECK(check.direction == (bull ? Direction::Bullish : Direction::Bearish));
            int armed = 0;
            for (const Event &e : r.events)
                armed += e.kind == "armed" && e.setup.bos.time == check.time;
            CHECK(armed >= 2); // several models on the one validated structure
        }
        // Invalid formation at Level 2: none of the three patterns -> WAIT.
        {
            std::vector<Candle> v = bullish();
            v[26] = bar(26, 100.3, 101.3, 100.2, 101.2);  // inside 25, closing under its high
            v[27] = bar(27, 101.2, 101.5, 100.8, 100.9);  // against the move again (not inside 25)
            v[28] = bar(28, 100.9, 104.6, 100.8, 104.4);  // BOS
            Run r{only(1)};
            const std::vector<Candle> w = M(trended(v));
            r.closeAll(w, 15 + 29);
            CHECK(r.engine.validation().passed == false);
            CHECK(r.engine.validation().pattern == 0);
            CHECK(r.engine.validation().reason == "no valid impulse-correction at Level 2 (none of the three patterns)");
            CHECK(findModel(r, "armed", 1) == nullptr);
            // The same with 27 an impulse candle closing above 25's high: the
            // inside bar rule (Pattern 3) lets it pass.
            v[27] = bar(27, 101.2, 101.6, 101.1, 101.5);
            Run q{only(1)};
            const std::vector<Candle> x = M(trended(v));
            q.closeAll(x, 15 + 29);
            CHECK(q.engine.validation().passed);
            CHECK(q.engine.validation().pattern == 3);
            CHECK(findModel(q, "armed", 1) != nullptr);
        }
        // Not a higher low: in the bullish trend, after the chart's structure
        // (Level 2 100.0), a pullback wicks to 99.5 without closing below
        // 100.0 (no bearish break), then a valid 2 + 2 impulse and a close
        // above Level 3 (106.5): Level 2 99.5 is lower -> WAIT.
        {
            std::vector<Candle> v = trended(bullish());
            const int base = 15;
            v.resize(size_t(base + 37));
            const auto t = [&](int i, double o, double h, double l, double c) { return bar(base + i, o, h, l, c); };
            v.push_back(t(37, 106.2, 106.3, 104.5, 104.7));
            v.push_back(t(38, 104.7, 105.0, 104.0, 104.9));
            v.push_back(t(39, 104.9, 105.0, 101.0, 101.2));  // the correction: 39 and 40
            v.push_back(t(40, 101.2, 101.3, 99.5, 100.4));   // Level 2 99.5, closing above 100.0
            v.push_back(t(41, 100.4, 103.0, 100.3, 102.9));
            v.push_back(t(42, 102.9, 105.2, 102.8, 105.1));  // the impulse closes above 105.0
            v.push_back(t(43, 105.1, 106.8, 105.0, 106.7));  // closes above 106.5: a bullish BOS
            Settings every;
            Run r(every);
            const std::vector<Candle> w = M(v);
            r.closeAll(w, w.size());
            const Validation &check = r.engine.validation();
            CHECK(check.time == w.back().openTime);
            CHECK(!check.momentumShift);
            CHECK(!check.passed && check.pattern != 0 && !check.trend);
            CHECK(check.reason == (bull ? "Level 2 is not a higher low" : "Level 2 is not a lower high"));
            for (const Event &e : r.events)
                CHECK(!(e.kind == "armed" && e.setup.bos.time == check.time));
        }
        // Switched off: the models' own rules alone (as before the layer).
        {
            Settings off;
            off.validation = false;
            off.modelOrder = false; // each model's own rules
            Run r(off);
            r.closeAll(M(bullish()), 37);
            CHECK(waits(r) == 0);
            CHECK(findModel(r, "armed", 4) != nullptr);
        }
    }
}

// Models 1 and 4 alone (the hand-over's tests), or with Model 3.
static Settings oneAndFour()
{
    Settings s = modelOne();
    s.model4 = true;
    return s;
}

static const Event *lastModel(const Run &r, const std::string &kind, int model)
{
    for (auto it = r.events.rbegin(); it != r.events.rend(); ++it) {
        if (it->kind == kind && it->setup.model == model)
            return &*it;
    }
    return nullptr;
}

static int countModel(const Run &r, const std::string &kind, int model)
{
    int n = 0;
    for (const Event &e : r.events)
        n += e.kind == kind && e.setup.model == model;
    return n;
}

static const Setup *setupOf(const Run &r, const std::string &id)
{
    for (const Setup &s : r.engine.setups()) {
        if (s.id == id)
            return &s;
    }
    return nullptr;
}

// The hand-over (bullish): Level 1 at 22 (103.5), the Level 2 zone at 25
// (100.0..101.4), the MCOB at 27 (101.8..102.5) above it, the BOS at 28
// (close 104.4) and the gap after the MCOB complete at 29 (27's high 102.5
// to 29's low 104.2): Model 1, armed at the BOS, leaves the structure to
// Model 4 when 29 closes and is held back. Level 3 at 30 (106.5), confirmed
// by 31's close under 30's low; 32 comes down, not yet at the MCOB.
static std::vector<Candle> handOverBullish()
{
    std::vector<Candle> v = bullish();
    v.resize(31);
    v[26] = bar(26, 100.3, 102.6, 100.2, 102.4);
    v[27] = bar(27, 102.4, 102.5, 101.8, 101.9); // the MCOB
    v[28] = bar(28, 101.9, 104.6, 101.8, 104.4); // BOS
    v.push_back(bar(31, 105.2, 105.6, 104.0, 104.2));
    v.push_back(bar(32, 104.2, 104.4, 103.0, 103.2));
    return v;
}

static void testHandOverToModelOne()
{
    for (bool bull : {true, false}) {
        const auto P = [bull](double p) { return bull ? p : 200 - p; };
        const auto side = [bull](std::vector<Candle> v) { return bull ? v : mirror(v); };
        const std::string oneId = std::string(bull ? "bullish:" : "bearish:") + std::to_string(bullish()[22].openTime);
        // Held back: Model 4 has the structure, Model 1 follows it.
        {
            Run r{oneAndFour()};
            r.closeAll(side(handOverBullish()), 30);
            CHECK(findModel(r, "armed", 1) != nullptr); // at the BOS
            CHECK(findModel(r, "armed", 4) != nullptr); // when 29 closed
            const Event *left = findModel(r, "invalidated", 1);
            CHECK(left != nullptr && left->setup.note == "Model 4's structure: a fair value gap followed the MCOB");
            const Setup *one = setupOf(r, oneId);
            CHECK(one != nullptr && one->status == Status::Invalidated && one->standby);
        }
        // 1. Model 4 invalidated (33 closes under the MCOB, above the Level 2
        // zone): the structure carries on as Model 1, armed; 34 retests the
        // Level 2 zone, 35 opens the trade, 36 reaches Level 3.
        {
            std::vector<Candle> v = handOverBullish();
            v.push_back(bar(33, 103.2, 103.4, 101.5, 101.6));
            v.push_back(bar(34, 101.6, 101.7, 101.2, 101.3));
            v.push_back(bar(35, 101.3, 103.0, 101.2, 102.9));
            v.push_back(bar(36, 102.9, 106.6, 102.8, 106.2));
            v = side(v);
            Run r{oneAndFour()};
            r.closeAll(v, 34);
            const Event *four = lastModel(r, "invalidated", 4);
            CHECK(four != nullptr && four->setup.handedTo == 1);
            if (four)
                CHECK(four->setup.note == (bull ? "a candle closed below the MCOB zone" : "a candle closed above the MCOB zone"));
            const Event *taken = lastModel(r, "armed", 1);
            CHECK(taken != nullptr && taken->setup.shiftedFrom == 4 && taken->setup.id == oneId);
            if (taken) {
                CHECK(taken->setup.note.empty());
                CHECK(taken->setup.level3Confirmed); // it followed the market while held back
                NEAR(taken->setup.level3.price, P(106.5), 1e-9);
                CHECK(taken->setup.updated == v[33].openTime);
            }
            CHECK(countModel(r, "armed", 1) == 2);
            const Setup *one = setupOf(r, oneId);
            CHECK(one != nullptr && one->status == Status::Armed && !one->standby);
            r.closeAll(v, 35);
            const Event *trig = findModel(r, "triggered", 1);
            CHECK(trig != nullptr && trig->setup.retest.time == v[34].openTime);
            r.closeAll(v, v.size());
            const Event *in = findModel(r, "entered", 1);
            CHECK(in != nullptr && in->setup.shiftedFrom == 4);
            if (in)
                NEAR(in->setup.entry, P(101.3), 1e-9);
            CHECK(findModel(r, "target", 1) != nullptr);
            CHECK(findModel(r, "entered", 4) == nullptr);
        }
        // 2. The candle that invalidates Model 4 closes in the Level 2 zone:
        // it is Model 1's retest at once; the trade opens at 34.
        {
            std::vector<Candle> v = handOverBullish();
            v.push_back(bar(33, 103.2, 103.4, 101.0, 101.2));
            v.push_back(bar(34, 101.2, 103.0, 101.1, 102.9));
            v.push_back(bar(35, 102.9, 106.6, 102.8, 106.2));
            v = side(v);
            Run r{oneAndFour()};
            r.closeAll(v, 34);
            CHECK(lastModel(r, "invalidated", 4) != nullptr && lastModel(r, "invalidated", 4)->setup.handedTo == 1);
            CHECK(countModel(r, "armed", 1) == 1); // the BOS's only: taken over triggered
            const Event *trig = findModel(r, "triggered", 1);
            CHECK(trig != nullptr && trig->setup.shiftedFrom == 4);
            if (trig) {
                CHECK(trig->setup.retest.time == v[33].openTime);
                NEAR(trig->setup.target, P(105.8), 1e-9);
                NEAR(trig->setup.target, level3BodyOf(v, trig->setup), 1e-9);
                CHECK(bull ? trig->setup.stop < 100.0 : trig->setup.stop > 100.0);
            }
            r.closeAll(v, v.size());
            const Event *in = findModel(r, "entered", 1);
            CHECK(in != nullptr);
            if (in)
                NEAR(in->setup.entry, P(101.2), 1e-9);
            CHECK(findModel(r, "target", 1) != nullptr);
        }
        // 3. Model 4 trades the structure (33 closes in the MCOB zone): Model
        // 1 never takes it, even when 34 closes in its zone.
        {
            std::vector<Candle> v = handOverBullish();
            v.push_back(bar(33, 103.2, 103.4, 101.3, 102.0));
            v.push_back(bar(34, 102.0, 102.1, 101.0, 101.2));
            v = side(v);
            Run r{oneAndFour()};
            r.closeAll(v, v.size());
            CHECK(findModel(r, "triggered", 4) != nullptr);
            CHECK(findModel(r, "entered", 4) != nullptr);
            CHECK(countModel(r, "armed", 1) == 1);
            CHECK(findModel(r, "triggered", 1) == nullptr);
            const Setup *one = setupOf(r, oneId);
            CHECK(one != nullptr && one->status == Status::Invalidated && !one->standby);
        }
        // 4. 33 closes through the Level 2 zone as well: both are over, the
        // structure is closed (no hand-over).
        {
            std::vector<Candle> v = handOverBullish();
            v.push_back(bar(33, 103.2, 103.4, 99.7, 99.8));
            v = side(v);
            Run r{oneAndFour()};
            r.closeAll(v, v.size());
            const Event *four = lastModel(r, "invalidated", 4);
            CHECK(four != nullptr && four->setup.handedTo == 0);
            CHECK(countModel(r, "armed", 1) == 1);
            const Setup *one = setupOf(r, oneId);
            CHECK(one != nullptr && one->status == Status::Invalidated && !one->standby);
        }
        // 5. The gap after the MCOB complete at the BOS (MCOB 27, BOS 29):
        // Model 1 is held back from the start and armed when 33 invalidates
        // Model 4.
        {
            std::vector<Candle> v = handOverBullish();
            v.resize(28);
            v.push_back(bar(28, 101.9, 103.4, 101.8, 103.3)); // under Level 1: no BOS yet
            v.push_back(bar(29, 103.3, 105.0, 102.9, 104.8)); // BOS; the gap 102.5..102.9 complete
            v.push_back(bar(30, 104.8, 106.5, 104.6, 105.2));
            v.push_back(bar(31, 105.2, 105.6, 104.0, 104.2));
            v.push_back(bar(32, 104.2, 104.4, 103.0, 103.2));
            v.push_back(bar(33, 103.2, 103.4, 101.5, 101.6));
            v = side(v);
            Run r{oneAndFour()};
            r.closeAll(v, 30);
            CHECK(findModel(r, "armed", 4) != nullptr);
            CHECK(findModel(r, "armed", 1) == nullptr);
            const Event *left = findModel(r, "invalidated", 1);
            CHECK(left != nullptr && left->setup.standby);
            r.closeAll(v, v.size());
            const Event *taken = lastModel(r, "armed", 1);
            CHECK(taken != nullptr && taken->setup.shiftedFrom == 4);
            CHECK(lastModel(r, "invalidated", 4) != nullptr && lastModel(r, "invalidated", 4)->setup.handedTo == 1);
        }
        // 6. A newer break of structure while Model 4 has it: the structure is
        // gone, Model 1 is never armed again.
        {
            std::vector<Candle> v = handOverBullish();
            v.push_back(bar(33, 103.2, 107.2, 103.1, 107.0)); // closes above Level 3 (106.5): a new BOS
            v.push_back(bar(34, 107.0, 107.1, 101.5, 101.6));
            v = side(v);
            Run r{oneAndFour()};
            r.closeAll(v, v.size());
            const Event *four = findModel(r, "invalidated", 4);
            CHECK(four != nullptr && four->setup.note == "a newer break of structure replaced its structure");
            CHECK(four != nullptr && four->setup.handedTo == 0);
            for (const Event &e : r.events)
                CHECK(!(e.kind == "armed" && e.setup.id == oneId && e.setup.shiftedFrom == 4));
        }
        // 7. Model 3 invalidated (34 closes under the area of 1) while Model 1
        // is armed on the same structure: it carries on as Model 1, which
        // takes the retest at 35 and the trade at 36.
        {
            Settings s = modelOne();
            s.model3 = true;
            std::vector<Candle> v = model3Bullish();
            v.resize(34);
            v.push_back(bar(34, 103.8, 103.9, 102.6, 102.7));
            v.push_back(bar(35, 102.7, 102.8, 101.2, 101.3));
            v.push_back(bar(36, 101.3, 103.0, 101.2, 102.9));
            v = side(v);
            Run r{s};
            r.closeAll(v, 35);
            const Event *three = findModel(r, "invalidated", 3);
            CHECK(three != nullptr && three->setup.handedTo == 1);
            const Setup *one = setupOf(r, oneId);
            CHECK(one != nullptr && one->status == Status::Armed && one->shiftedFrom == 3);
            r.closeAll(v, v.size());
            const Event *in = findModel(r, "entered", 1);
            CHECK(in != nullptr && in->setup.shiftedFrom == 3);
        }
        // 8. Model 1 off: nothing carries the structure on.
        {
            Settings s = modelOne();
            s.model1 = false;
            s.model3 = true;
            std::vector<Candle> v = model3Bullish();
            v.resize(34);
            v.push_back(bar(34, 103.8, 103.9, 102.6, 102.7));
            Run r{s};
            r.closeAll(side(v), v.size());
            const Event *three = findModel(r, "invalidated", 3);
            CHECK(three != nullptr && three->setup.handedTo == 0);
        }
        // What the log says after each invalidation.
        {
            Setup s;
            s.status = Status::Invalidated;
            s.note = "a candle closed below the area of 1";
            s.model = 2;
            s.handedTo = 1;
            CHECK(afterInvalidation(s) == "The structure carries on as SBT Model 1 (the Level 2 zone).");
            s.handedTo = 0;
            CHECK(afterInvalidation(s).rfind("SBT Model 1 cannot take it over", 0) == 0);
            for (int m : {71, 72, 81, 82, 9, 10, 1}) {
                s.model = m;
                CHECK(afterInvalidation(s) == "Closed: the bot waits for the market to make a new structure.");
            }
            s.model = 1;
            s.standby = true;
            CHECK(afterInvalidation(s) == "Held back: if SBT Model 4 is invalidated, the structure carries on as SBT Model 1.");
            s.model = 4;
            s.standby = false;
            s.note = "a newer break of structure replaced its structure";
            CHECK(afterInvalidation(s).empty());
        }
        // Every model at once: only Models 2 to 5 are ever handed on, and only
        // Model 1 takes a structure over.
        {
            Run r{all()};
            r.closeAll(side(handOverBullish()), 33);
            r.closeAll(side(bullish()), 37);
            for (const Event &e : r.events) {
                if (e.setup.handedTo)
                    CHECK(e.kind == "invalidated" && e.setup.model >= 2 && e.setup.model <= 5);
                if (e.setup.shiftedFrom)
                    CHECK(e.setup.model == 1);
            }
        }
    }
}

// The entry on the first touch of the zone (Settings::touchEntry, the
// default): bullish(), the Level 2 zone 100.0..101.4, Level 3 at 30 (106.5),
// confirmed at 31; 34 comes down to the zone's top.
static void testTouchEntry()
{
    for (bool bull : {true, false}) {
        const auto P = [bull](double p) { return bull ? p : 200 - p; };
        const auto side = [bull](std::vector<Candle> v) { return bull ? v : mirror(v); };
        Settings touch = modelOne();
        touch.touchEntry = true;
        // On a closed candle: the trade opens at the zone's top (101.4), not at the next open.
        {
            std::vector<Candle> v = side(bullish());
            Run r{touch};
            r.closeAll(v, 35);
            CHECK(r.find("triggered") == nullptr);
            const Event *in = r.find("entered");
            CHECK(in != nullptr);
            if (in) {
                NEAR(in->setup.entry, P(101.4), 1e-9);
                CHECK(in->setup.entryTime == v[34].openTime);
                CHECK(in->setup.retest.time == v[34].openTime);
                NEAR(in->setup.target, P(105.8), 1e-9);
                NEAR(in->setup.target, level3BodyOf(v, in->setup), 1e-9);
                CHECK(bull ? in->setup.stop < 100.0 : in->setup.stop > 100.0); // beyond the zone and Level 2
                CHECK(bull ? in->setup.stop > 99.0 : in->setup.stop < 101.0);
                CHECK(in->live && !in->setup.historical);
            }
            r.closeAll(v, v.size());
            CHECK(r.find("target") != nullptr);
            CHECK(r.find("stopped") == nullptr);
        }
        // On live prices: the forming candle reaches the zone; the trade opens now.
        {
            std::vector<Candle> v = side(bullish());
            Run r{touch};
            r.closeAll(v, 34);
            Candle f = v[34];
            f.closed = false;
            f.high = bull ? 102.3 : 200 - 101.35;
            f.low = bull ? 101.35 : 200 - 102.3;
            f.close = bull ? 101.5 : 200 - 101.5;
            if (bull) f.open = 102.2; else f.open = 200 - 102.2;
            r.form(f);
            const Event *in = r.find("entered");
            CHECK(in != nullptr);
            if (in) {
                NEAR(in->setup.entry, P(101.4), 1e-9);
                CHECK(in->setup.entryTime == v[34].openTime);
            }
            r.closeAll(v, v.size()); // the candle closes; later ones reach Level 3
            CHECK(r.count("entered") == 1);
            CHECK(r.find("target") != nullptr);
        }
        // A candle that opens inside the zone already: the trade opens at its open.
        {
            std::vector<Candle> v = bullish();
            v[33] = bar(33, 103.2, 103.4, 101.8, 101.9);
            v[34] = bar(34, 101.0, 101.2, 100.5, 100.8);
            v = side(v);
            Run r{touch};
            r.closeAll(v, 35);
            const Event *in = r.find("entered");
            CHECK(in != nullptr);
            if (in)
                NEAR(in->setup.entry, P(101.0), 1e-9);
        }
        // It touches, then the same candle runs through the zone to the stop: the trade
        // was open, so it is stopped (not invalidated).
        {
            std::vector<Candle> v = bullish();
            v[34] = bar(34, 102.2, 102.3, 99.0, 99.2);
            v = side(v);
            Run r{touch};
            r.closeAll(v, 35);
            CHECK(r.find("entered") != nullptr);
            const Event *out = r.find("stopped");
            CHECK(out != nullptr);
            if (out)
                CHECK(out->setup.outcomeTime == v[34].openTime);
            CHECK(r.find("invalidated") == nullptr);
        }
        // Only the first test counts: 29 reached the zone while making a new high.
        {
            std::vector<Candle> v = bullish();
            v[29] = bar(29, 104.4, 106.0, 101.3, 105.8);
            v = side(v);
            Run r{touch};
            r.closeAll(v, v.size());
            CHECK(r.find("entered") == nullptr);
            const Event *e = r.find("invalidated");
            CHECK(e != nullptr && e->setup.note == "the market came back to the Level 2 zone a second time");
        }
        // A candle that reaches the zone but also makes a new extreme is not the entry.
        {
            std::vector<Candle> v = bullish();
            v.resize(30);
            v.push_back(bar(30, 105.8, 106.8, 101.3, 106.5)); // a new high (106.8 > 106.0) and down into the zone
            v = side(v);
            Run r{touch};
            r.closeAll(v, v.size());
            CHECK(r.find("entered") == nullptr);
        }
        // Off: the close rule as before (a candle closes inside the zone, entry at the next open).
        {
            std::vector<Candle> v = side(bullish());
            Run r{modelOne()};
            r.closeAll(v, 36);
            CHECK(r.find("triggered") != nullptr);
            const Event *in = r.find("entered");
            CHECK(in != nullptr);
            if (in)
                NEAR(in->setup.entry, P(101.3), 1e-9);
        }
    }
    // Models 7A to 8B: the touch before the inducement ends the setup, as the close did.
    CHECK(Settings().touchEntry); // the default
}

int main()
{
    testExternalStructure();
    testModel2Rules();
    testModel3Rules();
    testModel4Rules();
    testModel5Rules();
    testHandOverToModelOne();
    testTouchEntry();
    testModels7and8and9();
    testModel10();
    testConditions();
    testModelOrder();
    testStopAtPreviousPdArray();
    testImpulseCorrectionPatterns();
    testMinCorrection();
    testSharedValidation();
    testOwnersCharts();
    testBullish();
    testBearish();
    testCloseThroughTheZoneInvalidates();
    testWickBelowButCloseInsideIsARetest();
    testAnEarlyRetestCounts();
    testStopIsBeyondLevel2();
    testIdsCarryThePrefix();
    testOutcomeNeverFromBeforeTheEntry();
    testLevel3FollowsANewHighBeforeTheRetest();
    testANewerBosReplacesTheStructure();
    testTheTestCandleClosesInsideTheZone();
    testModel1StopPastTheRetestWick();
    testFixedExits();
    testNoBosWithoutAClose();
    testRewardRiskAndPdRequirement();
    testHistoryIsNotTraded();
    testExpiry();
    testNoBearishCandleAtLevel2();
    testPdArrays();
    testOldAndRepeatedCandlesAreIgnored();
    testLongRun();
    std::printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
