// SPDX-License-Identifier: GPL-3.0-or-later
#include "sbt.h"

#include <algorithm>
#include <cmath>
#include <cstdio>

namespace Trading::Sbt {

namespace {

const int kMinWindow = 400;   // closed candles kept at least
const int kMaxWindow = 3000;  // and at most
const size_t kMaxArrays = 80;
const int kAtrPeriod = 14;

bool bullishCandle(const Candle &c) { return c.close > c.open; }
bool bearishCandle(const Candle &c) { return c.close < c.open; }
double body(const Candle &c) { return std::fabs(c.close - c.open); }

std::string fixed(double v, int decimals)
{
    char buf[32];
    std::snprintf(buf, sizeof buf, "%.*f", decimals, v);
    return buf;
}

} // namespace

const char *directionName(Direction d)
{
    return d == Direction::Bullish ? "bullish" : "bearish";
}

const char *statusName(Status s)
{
    switch (s) {
    case Status::Armed: return "armed";
    case Status::Triggered: return "triggered";
    case Status::Entered: return "entered";
    case Status::Target: return "target";
    case Status::Stopped: return "stopped";
    case Status::Invalidated: return "invalidated";
    case Status::Skipped: return "skipped";
    case Status::Expired: return "expired";
    }
    return "armed";
}

bool finished(Status s)
{
    return s == Status::Target || s == Status::Stopped || s == Status::Invalidated || s == Status::Skipped
        || s == Status::Expired;
}

const char *pdName(PdKind kind, bool bullish)
{
    switch (kind) {
    case PdKind::FairValueGap: return "fvg";
    case PdKind::OrderBlock: return "order_block";
    case PdKind::Zone: return bullish ? "demand" : "supply";
    }
    return "fvg";
}

double plannedStop(const Setup &s, double buffer)
{
    const bool bull = s.direction == Direction::Bullish;
    if (s.model == 2)
        return bull ? std::min(s.zoneBottom, s.demandLow) - buffer : std::max(s.zoneTop, s.demandHigh) + buffer;
    if (s.model == 3)
        return bull ? std::min(s.zoneBottom, s.gapBottom) - buffer : std::max(s.zoneTop, s.gapTop) + buffer;
    if (s.model == 5)
        return bull ? s.zoneBottom - buffer : s.zoneTop + buffer;
    // Model 4 (and 1): beyond the zone (the MCOB) and Level 2.
    return bull ? std::min(s.zoneBottom, s.level2.price) - buffer : std::max(s.zoneTop, s.level2.price) + buffer;
}

const char *zoneName(const Setup &s)
{
    return s.model == 5 ? "SCOB zone" : s.model == 4 ? "MCOB zone" : s.model >= 2 ? "area of 1" : "Level 2 zone";
}

Engine::Engine(const Settings &settings)
    : m_settings(settings)
{
    m_settings.swingStrength = std::clamp(m_settings.swingStrength, 1, 10);
}

void Engine::reset()
{
    const Settings keep = m_settings;
    const bool live = m_live;
    *this = Engine(keep);
    m_live = live;
}

bool Engine::inWindow(int index) const
{
    return index >= m_first && index < m_first + int(m_window.size());
}

const Candle &Engine::at(int index) const
{
    return m_window[size_t(index - m_first)];
}

void Engine::updateAtr(const Candle &c)
{
    double tr = c.high - c.low;
    if (m_window.size() >= 2) {
        const Candle &prev = m_window[m_window.size() - 2];
        tr = std::max({tr, std::fabs(c.high - prev.close), std::fabs(c.low - prev.close)});
    }
    ++m_atrCount;
    if (m_atrCount <= kAtrPeriod)
        m_atr += (tr - m_atr) / m_atrCount; // the plain average while there are fewer than 14
    else
        m_atr = (m_atr * (kAtrPeriod - 1) + tr) / kAtrPeriod;
}

void Engine::emit(const std::string &kind, const Setup &s, std::vector<Event> *events) const
{
    events->push_back({kind, s, m_live});
}

std::vector<Event> Engine::close(const Candle &input)
{
    std::vector<Event> events;
    if (!m_window.empty() && input.openTime <= m_window.back().openTime)
        return events;
    Candle c = input;
    c.closed = true;
    const int n = m_count;
    m_window.push_back(c);
    ++m_count;
    updateAtr(c);

    for (Setup &s : m_setups) {
        if (s.status == Status::Triggered)
            enter(s, c, &events);        // no forming candle was seen: this one opened the trade
        else if (s.status == Status::Entered && c.openTime >= s.entryTime)
            outcome(s, c, true, &events); // never from a candle before the entry
        else if (s.status == Status::Armed && s.bos.index < n)
            advance(s, c, &events);
    }
    updateArrays(c);
    detectArrays();
    if (n == 0) {
        // The structure starts from the first candle's range; the first
        // break and the first valid pullbacks put the external points in place.
        m_extHigh = {c.openTime, c.high, 0};
        m_extLow = {c.openTime, c.low, 0};
        m_extHighReal = m_extLowReal = false;
    }
    updateLegs(c);
    // Model 3 structures waiting for the BOS candle's own gap: this candle completes it.
    if (!m_waitingGap.empty()) {
        std::vector<Setup> waiting;
        waiting.swap(m_waitingGap);
        for (Setup &m : waiting) {
            const bool bull = m.direction == Direction::Bullish;
            if (c.high > m.level3.price && bull)
                m.level3 = {c.openTime, c.high, n};
            else if (!bull && c.low < m.level3.price)
                m.level3 = {c.openTime, c.low, n};
            if (m.model == 4 || m.model == 5)
                armModel4(m, &events);
            else
                armModel3(m, n, n, &events);
        }
    }
    checkBos(c, &events);
    confirmSwing(&events);
    for (Setup &s : m_setups) {
        if (s.status == Status::Armed)
            s.intrabar = false;
    }
    trim();
    return events;
}

std::vector<Event> Engine::forming(const Candle &c)
{
    std::vector<Event> events;
    if (m_window.empty() || c.openTime <= m_window.back().openTime)
        return events;
    m_formingTime = c.openTime;
    for (Setup &s : m_setups) {
        if (s.status == Status::Triggered) {
            enter(s, c, &events);
        } else if (s.status == Status::Entered && c.openTime >= s.entryTime) {
            outcome(s, c, false, &events);
        } else if (s.status == Status::Armed) {
            // Shown only: a retest counts when the candle has closed.
            const bool bull = s.direction == Direction::Bullish;
            const bool in = bull ? c.low <= s.zoneTop : c.high >= s.zoneBottom;
            const bool newExtreme = bull ? c.high > s.level3.price : c.low < s.level3.price;
            s.intrabar = in && !newExtreme;
        }
    }
    return events;
}

// A swing point 'k' candles back, now that 'k' candles have closed after it.
// Recorded as context only: swing points of this size are internal
// structure and never Level 1, 2 or 3.
void Engine::confirmSwing(std::vector<Event> *events)
{
    (void)events;
    const int k = m_settings.swingStrength;
    const int p = m_count - 1 - k;
    if (p - k < m_first || p < 0)
        return;
    const Candle &mid = at(p);
    bool high = true, low = true;
    for (int i = 1; i <= k; ++i) {
        high = high && mid.high > at(p - i).high && mid.high >= at(p + i).high;
        low = low && mid.low < at(p - i).low && mid.low <= at(p + i).low;
    }
    if (high)
        m_swings.push_back({{mid.openTime, mid.high, p}, true});
    if (low)
        m_swings.push_back({{mid.openTime, mid.low, p}, false});
    if (m_swings.size() > 60)
        m_swings.erase(m_swings.begin(), m_swings.begin() + long(m_swings.size() - 60));
}

// The leg after a break follows new extremes; a valid pullback (a close
// beyond the far side of the candle that made the extreme) ends it, and its
// extreme becomes the external point.
void Engine::updateLegs(const Candle &c)
{
    const int n = m_count - 1;
    if (m_legHigh.index >= 0) {
        if (c.high > m_legHigh.price) {
            m_legHigh = {c.openTime, c.high, n};
        } else if (inWindow(m_legHigh.index) && c.close < at(m_legHigh.index).low) {
            m_extHigh = m_legHigh;
            m_extHighReal = true;
            m_legHigh = Point();
        }
    }
    if (m_legLow.index >= 0) {
        if (c.low < m_legLow.price) {
            m_legLow = {c.openTime, c.low, n};
        } else if (inWindow(m_legLow.index) && c.close > at(m_legLow.index).high) {
            m_extLow = m_legLow;
            m_extLowReal = true;
            m_legLow = Point();
        }
    }
}

void Engine::checkBos(const Candle &c, std::vector<Event> *events)
{
    const int n = m_count - 1;
    for (Direction d : {Direction::Bullish, Direction::Bearish}) {
        const bool bull = d == Direction::Bullish;
        Point &level1 = bull ? m_extHigh : m_extLow;
        if (level1.index < 0)
            continue;
        const bool broken = bull ? c.close > level1.price : c.close < level1.price;
        if (!broken)
            continue;
        const Point one = level1;
        const bool real = bull ? m_extHighReal : m_extLowReal;
        level1 = Point(); // broken once
        // Level 2: the extreme between Level 1 and the BOS. It is the new
        // external point on the other side; the leg after the break is
        // followed until its pullback. (Level 1 on the candle just before:
        // that candle's other end.)
        int l2 = -1;
        const int from = std::max(m_first, std::min(one.index + 1, n - 1));
        for (int i = from; i < n; ++i) {
            const Candle &x = at(i);
            if (l2 < 0 || (bull ? x.low < at(l2).low : x.high > at(l2).high))
                l2 = i;
        }
        if (l2 >= 0) {
            (bull ? m_extLow : m_extHigh) = Point{at(l2).openTime, bull ? at(l2).low : at(l2).high, l2};
            (bull ? m_extLowReal : m_extHighReal) = true;
        }
        (bull ? m_legHigh : m_legLow) = Point{c.openTime, bull ? c.high : c.low, n};
        (bull ? m_legLow : m_legHigh) = Point(); // a leg of the other side ends here
        if (!real || l2 < 0 || n - one.index < 2 || !inWindow(one.index) || l2 <= one.index)
            continue;
        Setup base;
        base.direction = d;
        base.level1 = one;
        base.bos = {c.openTime, c.close, n};
        base.updated = c.openTime;
        base.level2 = {at(l2).openTime, bull ? at(l2).low : at(l2).high, l2};
        base.level3 = {c.openTime, bull ? c.high : c.low, n};
        const auto known = [this](const std::string &id) {
            for (const Setup &other : m_setups) {
                if (other.id == id)
                    return true;
            }
            return false;
        };
        // SBT Model 2: the area of 1 (the Level 1 candle from its extreme to
        // its body) and the last opposite candle before the BOS whose body
        // touches it: a demand candle (bullish setup) or a supply candle.
        if (m_settings.model2) {
            // The area of 1: bullish, the Level 1 candle from its high down to
            // the top of its body; bearish, from its low up to the bottom of its body.
            const Candle &oc = at(one.index);
            const double areaTop = bull ? oc.high : std::min(oc.open, oc.close);
            const double areaBottom = bull ? std::max(oc.open, oc.close) : oc.low;
            int dc = -1;
            for (int i = n - 1; i > l2; --i) {
                const Candle &x = at(i);
                if (bull ? !bearishCandle(x) : !bullishCandle(x))
                    continue;
                // Its body touches the area of 1 (and so the candle overlaps it).
                if (std::max(x.open, x.close) >= areaBottom && std::min(x.open, x.close) <= areaTop) {
                    dc = i;
                    break;
                }
            }
            Setup m = base;
            m.model = 2;
            m.id = m_prefix + "m2:" + directionName(d) + ":" + std::to_string(one.time);
            if (dc >= 0 && !known(m.id)) {
                const Candle &x = at(dc);
                m.zoneTime = oc.openTime;
                m.zoneTop = areaTop;
                m.zoneBottom = areaBottom;
                m.demand = {x.openTime, bull ? x.low : x.high, dc};
                m.demandLow = x.low;
                m.demandHigh = x.high;
                m.status = Status::Armed;
                m_setups.push_back(m);
                emit("armed", m, events);
            }
        }
        // SBT Model 3: a fair value gap of the move through Level 1 that
        // overlaps the area of 1. Gaps complete by now are looked at here; the
        // BOS candle's own gap when the next candle closes.
        if (m_settings.model3) {
            const Candle &oc = at(one.index);
            Setup m = base;
            m.model = 3;
            m.id = m_prefix + "m3:" + directionName(d) + ":" + std::to_string(one.time);
            m.zoneTime = oc.openTime;
            m.zoneTop = bull ? oc.high : std::min(oc.open, oc.close);
            m.zoneBottom = bull ? std::max(oc.open, oc.close) : oc.low;
            if (!known(m.id) && !armModel3(m, std::max(m_first + 2, l2 + 2), n, events))
                m_waitingGap.push_back(m);
        }
        // SBT Model 4: the last bearish candle before the BOS (bearish: the last
        // bullish one) is the MCOB, and a fair value gap must follow it. When
        // the gap's third candle is the one after the BOS, it is checked then.
        // The area of 1 (Models 2, 3 and 5): bullish, the Level 1 candle from
        // its high down to the top of its body; bearish, from its low up to
        // the bottom of its body. A candle is on it when its range touches it.
        const Candle &oneCandle = at(one.index);
        const double oneTop = bull ? oneCandle.high : std::min(oneCandle.open, oneCandle.close);
        const double oneBottom = bull ? std::max(oneCandle.open, oneCandle.close) : oneCandle.low;
        const auto onArea = [&](const Candle &x) { return x.high >= oneBottom && x.low <= oneTop; };
        if (m_settings.model4) {
            int mc = -1;
            for (int i = n - 1; i > one.index; --i) {
                if (bull ? bearishCandle(at(i)) : bullishCandle(at(i))) {
                    mc = i;
                    break;
                }
            }
            // On the area of 1 the candle is a SCOB: Model 5's setup.
            if (mc >= 0 && m_settings.model5 && mc > l2 && onArea(at(mc)))
                mc = -1;
            Setup m = base;
            m.model = 4;
            m.id = m_prefix + "m4:" + directionName(d) + ":" + std::to_string(one.time);
            if (mc >= 0 && !known(m.id)) {
                const Candle &x = at(mc);
                m.demand = {x.openTime, bull ? x.low : x.high, mc};
                m.demandLow = x.low;
                m.demandHigh = x.high;
                m.zoneTime = x.openTime;
                m.zoneTop = x.high;
                m.zoneBottom = x.low;
                if (mc + 2 <= n)
                    armModel4(m, events);
                else
                    m_waitingGap.push_back(m);
            }
        }
        // SBT Model 5: the last bearish candle on the area of 1 before the BOS
        // (bearish: the last bullish one) is the SCOB, and a fair value gap
        // must follow it.
        if (m_settings.model5) {
            int sc = -1;
            for (int i = n - 1; i > l2; --i) {
                const Candle &x = at(i);
                if ((bull ? bearishCandle(x) : bullishCandle(x)) && onArea(x)) {
                    sc = i;
                    break;
                }
            }
            Setup m = base;
            m.model = 5;
            m.id = m_prefix + "m5:" + directionName(d) + ":" + std::to_string(one.time);
            if (sc >= 0 && !known(m.id)) {
                const Candle &x = at(sc);
                m.demand = {x.openTime, bull ? x.low : x.high, sc};
                m.demandLow = x.low;
                m.demandHigh = x.high;
                m.zoneTime = x.openTime;
                m.zoneTop = x.high;
                m.zoneBottom = x.low;
                if (sc + 2 <= n)
                    armModel4(m, events);
                else
                    m_waitingGap.push_back(m);
            }
        }
        if (!m_settings.model1)
            continue;
        Setup s = base;
        s.id = m_prefix + directionName(d) + ":" + std::to_string(one.time);
        if (known(s.id))
            continue;
        // The zone: the lowest bearish candle (bullish setup) or the highest
        // bullish candle (bearish setup) between Level 1 and the BOS.
        int z = -1;
        for (int i = one.index + 1; i < n; ++i) {
            const Candle &x = at(i);
            if (bull ? !bearishCandle(x) : !bullishCandle(x))
                continue;
            if (z < 0 || (bull ? x.low < at(z).low : x.high > at(z).high))
                z = i;
        }
        if (z < 0) {
            s.status = Status::Invalidated;
            s.note = bull ? "no bearish candle at Level 2" : "no bullish candle at Level 2";
            m_setups.push_back(s);
            emit("invalidated", s, events);
            continue;
        }
        const Candle &zc = at(z);
        s.zoneTime = zc.openTime;
        if (bull) {
            s.zoneBottom = zc.low;
            s.zoneTop = m_settings.zoneBody ? std::max(zc.open, zc.close) : zc.high;
        } else {
            s.zoneTop = zc.high;
            s.zoneBottom = m_settings.zoneBody ? std::min(zc.open, zc.close) : zc.low;
        }
        s.status = Status::Armed;
        m_setups.push_back(s);
        emit("armed", s, events);
    }
}

// Arms a Model 3 setup when a fair value gap whose third candle is one of
// 'from'..'to' (engine indexes) overlaps the area of 1. False when none does.
bool Engine::armModel3(Setup m, int from, int to, std::vector<Event> *events)
{
    const bool bull = m.direction == Direction::Bullish;
    const double minGap = m_settings.minGapAtr * m_atr;
    for (int i = to; i >= from; --i) {
        if (!inWindow(i - 2) || !inWindow(i))
            continue;
        const Candle &a = at(i - 2), &c = at(i);
        const double bottom = bull ? a.high : c.high;
        const double top = bull ? c.low : a.low;
        if (top - bottom <= std::max(minGap, 0.0) || top <= bottom)
            continue;
        if (top < m.zoneBottom || bottom > m.zoneTop)
            continue; // does not overlap the area of 1
        m.gapTop = top;
        m.gapBottom = bottom;
        m.gapTime = at(i - 1).openTime;
        m.status = Status::Armed;
        m.updated = c.openTime;
        m_setups.push_back(m);
        emit("armed", m, events);
        return true;
    }
    return false;
}

// Arms a Model 4 (5) setup when the MCOB (SCOB) is followed by a fair value gap: its
// high below the low of the candle two later (bearish: its low above the
// high two later). False when there is none.
bool Engine::armModel4(Setup m, std::vector<Event> *events)
{
    const bool bull = m.direction == Direction::Bullish;
    const int mc = m.demand.index;
    if (!inWindow(mc) || !inWindow(mc + 2))
        return false;
    const Candle &a = at(mc), &c = at(mc + 2);
    const double bottom = bull ? a.high : c.high;
    const double top = bull ? c.low : a.low;
    if (top <= bottom || top - bottom <= m_settings.minGapAtr * m_atr)
        return false;
    m.gapTop = top;
    m.gapBottom = bottom;
    m.gapTime = at(mc + 1).openTime;
    m.status = Status::Armed;
    m.updated = c.openTime;
    m_setups.push_back(m);
    emit("armed", m, events);
    return true;
}

void Engine::advance(Setup &s, const Candle &c, std::vector<Event> *events)
{
    const int n = m_count - 1;
    const bool bull = s.direction == Direction::Bullish;
    // Level 3 follows the leg after the BOS until a valid pullback confirms
    // it (a close beyond the far side of the candle that made it), the
    // external way. A candle that reaches the zone without a new extreme
    // confirms it too: the turn is plain.
    const bool newExtreme = bull ? c.high > s.level3.price : c.low < s.level3.price;
    const bool reached = bull ? c.low <= s.zoneTop : c.high >= s.zoneBottom;
    const bool pullback = inWindow(s.level3.index)
        && (bull ? c.close < at(s.level3.index).low : c.close > at(s.level3.index).high);
    if (newExtreme) {
        s.level3 = {c.openTime, bull ? c.high : c.low, n};
        s.level3Confirmed = false;
    } else if (!s.level3Confirmed && (pullback || reached)) {
        s.level3Confirmed = true;
    }
    s.updated = c.openTime;
    // A close through the zone ends it, retest or not.
    if (bull ? c.close < s.zoneBottom : c.close > s.zoneTop) {
        s.status = Status::Invalidated;
        s.note = std::string(bull ? "a candle closed below the " : "a candle closed above the ") + zoneName(s);
        s.outcomeTime = c.openTime;
        emit("invalidated", s, events);
        return;
    }
    if (s.level3Confirmed && reached && !newExtreme) {
        s.retest = {c.openTime, c.close, n};
        s.confirmations = confirmationsFor(s, c);
        s.target = s.level3.price;
        // Past the zone and Level 2 (a wick below the zone candle is part of the structure).
        s.stop = plannedStop(s, m_settings.stopBufferAtr * m_atr);
        const double risk = bull ? c.close - s.stop : s.stop - c.close;
        s.rewardRisk = risk > 0 ? (bull ? s.target - c.close : c.close - s.target) / risk : 0;
        if (m_settings.requirePdArray && s.confirmations.empty()) {
            s.status = Status::Skipped;
            s.note = bull ? "no PD array (FVG, order block, demand) at or below Level 2 confirms the retest"
                          : "no PD array (FVG, order block, supply) at or above Level 2 confirms the retest";
            s.outcomeTime = c.openTime;
            emit("skipped", s, events);
            return;
        }
        s.status = Status::Triggered;
        emit("triggered", s, events);
        return;
    }
    if (n - s.bos.index > m_settings.maxArmedCandles) {
        s.status = Status::Expired;
        s.note = "no retest within " + std::to_string(m_settings.maxArmedCandles) + " candles";
        s.outcomeTime = c.openTime;
        emit("expired", s, events);
    }
}

void Engine::enter(Setup &s, const Candle &e, std::vector<Event> *events)
{
    const bool bull = s.direction == Direction::Bullish;
    s.entry = e.open;
    s.entryTime = e.openTime;
    s.updated = e.openTime;
    s.intrabar = false;
    const double risk = bull ? s.entry - s.stop : s.stop - s.entry;
    const double reward = bull ? s.target - s.entry : s.entry - s.target;
    s.rewardRisk = risk > 0 && reward > 0 ? reward / risk : 0;
    std::string why;
    if (reward <= 0)
        why = "the entry candle opened at or beyond Level 3";
    else if (risk <= 0)
        why = "the entry candle opened beyond the stop";
    else if (s.rewardRisk + 1e-9 < m_settings.minRewardRisk)
        why = "reward/risk " + fixed(s.rewardRisk, 2) + " is below " + fixed(m_settings.minRewardRisk, 2);
    if (!why.empty()) {
        s.status = Status::Skipped;
        s.note = why;
        s.outcomeTime = e.openTime;
        emit("skipped", s, events);
        return;
    }
    s.status = Status::Entered;
    s.historical = !m_live;
    emit("entered", s, events);
    // A closed entry candle happened after the entry: its whole range counts.
    if (e.closed)
        outcome(s, e, true, events);
}

void Engine::outcome(Setup &s, const Candle &c, bool closed, std::vector<Event> *events)
{
    (void)closed;
    const bool bull = s.direction == Direction::Bullish;
    // Within one candle the order of high and low is unknown: the stop is
    // assumed to come first.
    const bool stop = bull ? c.low <= s.stop : c.high >= s.stop;
    const bool target = bull ? c.high >= s.target : c.low <= s.target;
    if (!stop && !target)
        return;
    s.status = stop ? Status::Stopped : Status::Target;
    s.outcomeTime = c.openTime;
    s.updated = c.openTime;
    emit(stop ? "stopped" : "target", s, events);
}

std::vector<PdArray> Engine::confirmationsFor(const Setup &s, const Candle &r) const
{
    std::vector<PdArray> found;
    const bool bull = s.direction == Direction::Bullish;
    const double reach = m_settings.pdDistanceAtr * m_atr;
    const double slack = 0.1 * m_atr;
    const int n = m_count - 1;
    for (const PdArray &a : m_arrays) {
        if (a.bullish != bull || a.formed >= n || a.broken)
            continue;
        if (a.time == s.zoneTime)
            continue; // the zone's own candle is not an additional confirmation
        if (a.kind == PdKind::FairValueGap && a.filled)
            continue;
        const bool overlap = a.top >= s.zoneBottom && a.bottom <= s.zoneTop;
        bool placed, reached;
        if (bull) {
            // At or below Level 2: its top no higher than the zone's, not too far under it.
            placed = a.top <= s.zoneTop + slack && a.top >= s.zoneBottom - reach;
            reached = r.low <= a.top || overlap;
            if (r.close < a.bottom)
                continue; // the retest closed through it
        } else {
            placed = a.bottom >= s.zoneBottom - slack && a.bottom <= s.zoneTop + reach;
            reached = r.high >= a.bottom || overlap;
            if (r.close > a.top)
                continue;
        }
        if (placed && reached)
            found.push_back(a);
    }
    // Nearest to the zone first; a few are enough.
    std::sort(found.begin(), found.end(), [&](const PdArray &x, const PdArray &y) {
        const double dx = bull ? s.zoneTop - x.top : x.bottom - s.zoneBottom;
        const double dy = bull ? s.zoneTop - y.top : y.bottom - s.zoneBottom;
        return std::fabs(dx) < std::fabs(dy);
    });
    if (found.size() > 4)
        found.resize(4);
    return found;
}

void Engine::detectArrays()
{
    if (m_atrCount < 5 || m_atr <= 0)
        return;
    const int n = m_count - 1;
    const Candle &c = at(n);
    const auto add = [&](PdArray a) {
        for (const PdArray &o : m_arrays) {
            if (o.kind == a.kind && o.bullish == a.bullish && o.index == a.index)
                return;
        }
        a.formed = n;
        m_arrays.push_back(a);
    };
    // Fair value gaps: candle n-1 left a gap between candles n-2 and n.
    if (n - 2 >= m_first) {
        const Candle &a = at(n - 2), &mid = at(n - 1);
        if (c.low > a.high && c.low - a.high >= m_settings.minGapAtr * m_atr)
            add({PdKind::FairValueGap, true, c.low, a.high, mid.openTime, n - 1});
        if (c.high < a.low && a.low - c.high >= m_settings.minGapAtr * m_atr)
            add({PdKind::FairValueGap, false, a.low, c.high, mid.openTime, n - 1});
    }
    // A displacement: a large body. Before it, an order block (the last
    // opposite candle) and a demand or supply zone (the small-bodied base).
    const bool up = bullishCandle(c) && body(c) >= m_settings.displacementAtr * m_atr;
    const bool down = bearishCandle(c) && body(c) >= m_settings.displacementAtr * m_atr;
    if (!up && !down)
        return;
    for (int j = n - 1; j >= n - 3 && j >= m_first; --j) {
        const Candle &x = at(j);
        if (up && bearishCandle(x) && c.close > x.high) {
            add({PdKind::OrderBlock, true, x.high, x.low, x.openTime, j});
            break;
        }
        if (down && bullishCandle(x) && c.close < x.low) {
            add({PdKind::OrderBlock, false, x.high, x.low, x.openTime, j});
            break;
        }
    }
    int base = 0;
    double low = 0, high = 0;
    long long time = 0;
    int first = n;
    for (int j = n - 1; j >= n - 3 && j >= m_first; --j) {
        const Candle &x = at(j);
        if (body(x) > 0.5 * m_atr)
            break;
        const double bodyHigh = std::max(x.open, x.close), bodyLow = std::min(x.open, x.close);
        if (base == 0) {
            low = up ? x.low : bodyLow;
            high = up ? bodyHigh : x.high;
        } else {
            low = std::min(low, up ? x.low : bodyLow);
            high = std::max(high, up ? bodyHigh : x.high);
        }
        ++base;
        time = x.openTime;
        first = j;
    }
    if (base > 0 && high > low)
        add({PdKind::Zone, up, high, low, time, first});
}

void Engine::updateArrays(const Candle &c)
{
    const int n = m_count - 1;
    for (PdArray &a : m_arrays) {
        if (a.formed >= n)
            continue;
        if (a.bullish) {
            a.broken = a.broken || c.close < a.bottom;
            a.touched = a.touched || c.low <= a.top;
            if (a.kind == PdKind::FairValueGap)
                a.filled = a.filled || c.low <= a.bottom;
        } else {
            a.broken = a.broken || c.close > a.top;
            a.touched = a.touched || c.high >= a.bottom;
            if (a.kind == PdKind::FairValueGap)
                a.filled = a.filled || c.high >= a.top;
        }
    }
}

void Engine::trim()
{
    const int n = m_count - 1;
    // PD arrays: the ones that can still matter.
    std::vector<PdArray> kept;
    for (const PdArray &a : m_arrays) {
        const bool dead = a.broken || (a.kind == PdKind::FairValueGap && a.filled);
        if (!(dead && n - a.formed > 50) && n - a.formed <= kMaxWindow)
            kept.push_back(a);
    }
    if (kept.size() > kMaxArrays)
        kept.erase(kept.begin(), kept.begin() + long(kept.size() - kMaxArrays));
    m_arrays = kept;
    // Setups: every open one, and the newest finished ones.
    size_t done = 0;
    for (const Setup &s : m_setups)
        done += finished(s.status) ? 1 : 0;
    const size_t keep = size_t(std::max(0, m_settings.keepFinished));
    if (done > keep) {
        size_t drop = done - keep;
        std::vector<Setup> next;
        for (const Setup &s : m_setups) {
            if (drop > 0 && finished(s.status)) {
                --drop;
                continue;
            }
            next.push_back(s);
        }
        m_setups = next;
    }
    // Candles: back to the oldest external point or leg still watched, and
    // the Level 3 candle of every open setup, within limits.
    int need = n - kMinWindow;
    for (const Point *p : {&m_extHigh, &m_extLow, &m_legHigh, &m_legLow}) {
        if (p->index >= 0)
            need = std::min(need, p->index - m_settings.swingStrength - 1);
    }
    for (const Setup &s : m_setups) {
        if (!finished(s.status) && s.level3.index >= 0)
            need = std::min(need, s.level3.index);
    }
    need = std::max(need, n - kMaxWindow);
    if (need > m_first) {
        m_window.erase(m_window.begin(), m_window.begin() + (need - m_first));
        m_first = need;
    }
    // An external point older than the window stays the structure; only a
    // setup cannot be drawn from it.
}

} // namespace Trading::Sbt
