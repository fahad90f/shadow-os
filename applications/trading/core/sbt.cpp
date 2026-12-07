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

double level3Target(const Setup &s)
{
    return s.level3Body > 0 ? s.level3Body : s.level3.price;
}

// The body edge of 'c' on the side of a leg: its top for a bullish one, its
// bottom for a bearish one.
static double bodyEdge(const Candle &c, bool bull)
{
    return bull ? std::max(c.open, c.close) : std::min(c.open, c.close);
}

double plannedStop(const Setup &s, double buffer)
{
    const bool bull = s.direction == Direction::Bullish;
    // Every model: just below the previous PD array's top (bearish: just above
    // its bottom), when there is one.
    if (s.previousTop > s.previousBottom)
        return bull ? s.previousTop - buffer : s.previousBottom + buffer;
    // None: beyond the zone.
    if (s.model == 2)
        return bull ? std::min(s.zoneBottom, s.demandLow) - buffer : std::max(s.zoneTop, s.demandHigh) + buffer;
    if (s.model == 3)
        return bull ? std::min(s.zoneBottom, s.gapBottom) - buffer : std::max(s.zoneTop, s.gapTop) + buffer;
    if (s.model == 5 || s.model == 81 || s.model == 82)
        return bull ? s.zoneBottom - buffer : s.zoneTop + buffer;
    // Models 4, 7A, 7B, 10 (and 1): beyond the zone and Level 2.
    return bull ? std::min(s.zoneBottom, s.level2.price) - buffer : std::max(s.zoneTop, s.level2.price) + buffer;
}

const char *zoneName(const Setup &s)
{
    switch (s.model) {
    case 1: return "Level 2 zone";
    case 4: return "MCOB zone";
    case 5: return "SCOB zone";
    case 71:
    case 72:
    case 10: return "area of 2";
    default: return "area of 1";
    }
}

namespace {

bool againstTrend(const Candle &x, bool bull) { return bull ? x.close < x.open : x.close > x.open; }

// Patterns 1 and 2 on 'c'. The correction is the run of candles against the
// trend at the turn (the turn candle, or the one before it when the turn
// candle itself goes with the trend, and the candles of the same kind next
// to it). The impulse is what follows: it may take any number of candles,
// until one closes beyond the correction's far end (bullish: above its
// highest high), no later than 'last'. A run of 1 candle is Pattern 1, of 2
// Pattern 2; a longer run, or no close beyond it, is neither (0).
int correctionImpulse(const std::vector<Candle> &c, int turn, int last, bool bull, bool strict)
{
    const int size = int(c.size());
    if (turn < 0 || turn >= size)
        return 0;
    int s = -1;
    if (againstTrend(c[size_t(turn)], bull))
        s = turn;
    else if (turn > 0 && againstTrend(c[size_t(turn - 1)], bull))
        s = turn - 1;
    if (s < 0)
        return 0;
    int e = s;
    while (s > 0 && againstTrend(c[size_t(s - 1)], bull))
        --s;
    while (e + 1 < size && e + 1 <= last && againstTrend(c[size_t(e + 1)], bull))
        ++e;
    const int run = e - s + 1;
    if (run > 2)
        return 0;
    double edge = bull ? c[size_t(s)].high : c[size_t(s)].low;
    for (int k = s + 1; k <= e; ++k)
        edge = bull ? std::max(edge, c[size_t(k)].high) : std::min(edge, c[size_t(k)].low);
    // The impulse: as many candles as the correction had (1 + 1, 2 + 2), one
    // of them closing beyond the correction, no later than 'last' (the BOS).
    for (int k = e + 1; (!strict || k <= e + run) && k <= last && k < size; ++k) {
        if (bull ? c[size_t(k)].close > edge : c[size_t(k)].close < edge)
            return run;
    }
    return 0;
}

} // namespace

int impulseCorrection(const std::vector<Candle> &c, int turn, int last, bool bullish, bool strict)
{
    if (turn < 0 || turn >= int(c.size()))
        return 0;
    last = std::min(last, int(c.size()) - 1);
    const int p = correctionImpulse(c, turn, last, bullish, strict);
    if (p != 0)
        return p;
    // Pattern 3, the inside bar rule: a candle within the previous candle's
    // range is merged into that mother candle; Pattern 1 or 2 is read on the
    // candles that are left.
    std::vector<Candle> merged;
    std::vector<int> at(c.size(), 0);
    bool inside = false;
    for (size_t i = 0; i < c.size(); ++i) {
        if (!merged.empty() && c[i].high <= merged.back().high && c[i].low >= merged.back().low) {
            inside = true;
        } else {
            merged.push_back(c[i]);
        }
        at[i] = int(merged.size()) - 1;
    }
    if (!inside)
        return 0;
    return correctionImpulse(merged, at[size_t(turn)], at[size_t(last)], bullish, strict) != 0 ? 3 : 0;
}

std::string modelLabel(int model)
{
    switch (model) {
    case 71: return "7A";
    case 72: return "7B";
    case 81: return "8A";
    case 82: return "8B";
    default: return std::to_string(model);
    }
}

int modelPlace(int model)
{
    static const int line[] = {1, 2, 3, 4, 5, 71, 72, 81, 82, 9, 10};
    for (int i = 0; i < int(sizeof line / sizeof line[0]); ++i) {
        if (line[i] == model)
            return i;
    }
    return int(sizeof line / sizeof line[0]);
}

int modelOfLabel(const std::string &label)
{
    for (int m : {1, 2, 3, 4, 5, 71, 72, 81, 82, 9, 10}) {
        if (modelLabel(m) == label)
            return m;
    }
    return 0;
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

    // With the order of the models, read in line: on one candle the first in
    // line takes the structure, and the others wait behind its trade.
    for (size_t i : inLine()) {
        Setup &s = m_setups[i];
        if (s.status == Status::Triggered) {
            enter(s, c, &events);        // no forming candle was seen: this one opened the trade
        } else if (s.status == Status::Entered && c.openTime >= s.entryTime) {
            outcome(s, c, true, &events); // never from a candle before the entry
        } else if (s.status == Status::Armed && s.bos.index < n) {
            const Setup *trade = m_settings.modelOrder ? tradeOn(s) : nullptr;
            if (trade) {
                holdBack(s, *trade, false, c, &events);
                follow(s, c);
            } else {
                advance(s, c, &events);
            }
        } else if (s.standby && s.bos.index < n) {
            follow(s, c);
        }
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
            // This candle completes the gap: it is part of the move away from
            // the area (its wick into the area of 1 is the gap's own edge),
            // not a return to it, so it only extends Level 3.
            const bool bull = m.direction == Direction::Bullish;
            if (c.high > m.level3.price && bull) {
                m.level3 = {c.openTime, c.high, n};
                m.level3Body = bodyEdge(c, true);
            } else if (!bull && c.low < m.level3.price) {
                m.level3 = {c.openTime, c.low, n};
                m.level3Body = bodyEdge(c, false);
            }
            if (m.model == 4) {
                // Model 1 and Model 4 never share a structure: one that Model 1
                // already traded (or is trading) is not Model 4's; once Model 4
                // is made, Model 1's setup on it is left.
                Setup *one = nullptr;
                const std::string oneId = m_prefix + directionName(m.direction) + ":" + std::to_string(m.level1.time);
                for (Setup &s : m_setups) {
                    if (s.id == oneId)
                        one = &s;
                }
                if (one && (one->status == Status::Triggered || one->status == Status::Entered
                            || one->status == Status::Target || one->status == Status::Stopped))
                    continue;
                if (armModel4(m, n, n, &events) && m_setups.back().status == Status::Armed) {
                    // (m_setups may have moved: look the setup up again.)
                    for (Setup &s : m_setups) {
                        if (s.id == oneId && s.status == Status::Armed) {
                            s.status = Status::Invalidated;
                            s.note = "Model 4's structure: a fair value gap followed the MCOB";
                            s.outcomeTime = c.openTime;
                            s.standby = true; // armed again if Model 4 is invalidated
                            emit("invalidated", s, &events);
                        }
                    }
                }
            } else {
                // The order of the models: a model completed a candle after
                // the BOS is not armed when another model already traded its
                // structure to the target (or skipped it); behind a trade
                // still open it is held back (order()), and after a stop it is
                // armed.
                bool taken = false;
                for (const Setup &s : m_setups) {
                    taken = taken
                        || (m_settings.modelOrder && s.direction == m.direction && s.level1.time == m.level1.time
                            && (s.status == Status::Target || s.status == Status::Skipped));
                }
                if (taken)
                    continue;
                if (m.model == 5)
                    armModel4(m, n, n, &events);
                else
                    armModel3(m, n, n, &events);
            }
        }
    }
    checkBos(c, &events);
    confirmSwing(&events);
    order(c, &events);
    handOver(c, &events);
    for (Setup &s : m_setups) {
        if (s.status == Status::Armed)
            s.intrabar = false;
    }
    trim();
    return events;
}

// A setup held back (Model 1 while Model 4 has its structure; with the order
// of the models, one while a model before it in line has the structure or
// another model trades it) follows the market as if it were armed, without
// trading: a close through its zone or the time limit ends its claim on the
// structure. A test of its zone is kept for the hand-over: on the candle that
// invalidates the model ahead of it (or stops its trade out), it is the held
// setup's retest; while that model still has the structure, the first test is
// gone with it.
void Engine::follow(Setup &s, const Candle &c)
{
    Setup next = s;
    next.status = Status::Armed;
    std::vector<Event> none;
    advance(next, c, &none);
    if (next.status == Status::Triggered || wasEntered(next.status)) { // tested (touchEntry: entered, maybe ended)
        m_heldTests.push_back(next);
        return;
    }
    if (next.status != Status::Armed) {
        s.standby = false;
        if (s.leftFor != 0 && !next.note.empty()) { // held back by the order of the models: its own rules ended it
            s.note = next.note;
            s.updated = c.openTime;
        }
        return;
    }
    next.status = s.status;
    next.note = s.note;
    next.outcomeTime = s.outcomeTime;
    next.updated = s.updated;
    s = next;
}

// The order of the models (see the header), once every rule of this candle
// has run and before the hand-over: an armed setup is held back while another
// model trades its structure (triggered or entered), and closed when another
// model traded it to its target (or skipped it). A trade stopped out holds
// nothing: the ones held back carry on (handOver). Model 1 held back behind
// Model 4 (its structure) waits for a trade on it too.
void Engine::order(const Candle &c, std::vector<Event> *events)
{
    if (!m_settings.modelOrder)
        return;
    for (Setup &s : m_setups) {
        if (s.status != Status::Armed && !(s.standby && s.leftFor == 0))
            continue;
        const Setup *by = nullptr;
        bool closed = false;
        for (const Setup &f : m_setups) {
            if (&f == &s || f.direction != s.direction || f.level1.time != s.level1.time)
                continue;
            if (f.status == Status::Target || f.status == Status::Skipped) {
                by = &f;
                closed = true;
                break;
            }
            if ((f.status == Status::Triggered || f.status == Status::Entered) && !by)
                by = &f;
        }
        if (by)
            holdBack(s, *by, closed, c, events);
    }
}

std::vector<size_t> Engine::inLine() const
{
    std::vector<size_t> line(m_setups.size());
    for (size_t i = 0; i < line.size(); ++i)
        line[i] = i;
    if (m_settings.modelOrder) {
        std::stable_sort(line.begin(), line.end(), [this](size_t a, size_t b) {
            return modelPlace(m_setups[a].model) < modelPlace(m_setups[b].model);
        });
    }
    return line;
}

const Setup *Engine::tradeOn(const Setup &s) const
{
    for (const Setup &f : m_setups) {
        if (&f != &s && f.direction == s.direction && f.level1.time == s.level1.time
            && (f.status == Status::Triggered || f.status == Status::Entered))
            return &f;
    }
    return nullptr;
}

void Engine::holdBack(Setup &s, const Setup &by, bool closed, const Candle &c, std::vector<Event> *events)
{
    const bool wasArmed = s.status == Status::Armed;
    if (wasArmed) {
        s.status = Status::Invalidated;
        s.outcomeTime = c.openTime;
        s.updated = c.openTime;
    }
    s.leftFor = by.model;
    s.standby = !closed;
    s.note = "SBT Model " + modelLabel(by.model)
        + (closed ? " traded the structure first" : " is trading the structure (if its stop is hit, this model carries on)");
    // Armed on this candle: it is shown as left, not as armed.
    bool shown = false;
    for (Event &e : *events) {
        if (e.setup.id == s.id && (e.kind == "armed" || e.kind == "invalidated")) {
            e.kind = "invalidated";
            e.setup = s;
            shown = true;
        }
    }
    if (!shown && wasArmed)
        emit("invalidated", s, events);
}

// The hand-over, once every rule of this candle has run. When a setup of
// Models 2 to 5 is invalidated, its structure carries on as SBT Model 1 (the
// Level 2 zone): the Model 1 setup armed on it goes on, and one held back
// while Model 4 had the structure is armed now. When Model 1 cannot take it
// (its own rules ended it, it is off, or it already traded), the structure
// is closed and the models wait for the market to make a new one. Models 7A
// to 10 are never handed on: invalidated, they are closed. With the order of
// the models, the ones held back behind a trade on the structure carry on at
// once when it is stopped out, read in line (the first one in line tested on
// that candle takes the structure).
void Engine::handOver(const Candle &c, std::vector<Event> *events)
{
    const auto modelOne = [this](const Setup &m) -> Setup * {
        const std::string id = m_prefix + directionName(m.direction) + ":" + std::to_string(m.level1.time);
        for (Setup &s : m_setups) {
            if (s.id == id)
                return &s;
        }
        return nullptr;
    };
    // A setup held back waits while a model ahead of it on its structure is
    // armed, held back itself or trading it (unless this candle tested its
    // zone: its first test is gone). Ahead of it: Model 4 for Model 1 (its
    // structure); with the order of the models, any other model trading the
    // structure. When the last of them is invalidated or stopped out on this
    // candle, it carries on, armed, or triggered when this candle was the
    // retest of its zone; anything else (one of them reached its target,
    // skipped it or ran out of time) ends its claim. Without the order, Model
    // 4 trading the structure ends Model 1's. Read in line: one carrying on
    // with a trade (its test on this candle) holds the next ones back.
    const bool line = m_settings.modelOrder;
    for (size_t i : inLine()) {
        Setup &held = m_setups[i];
        if (!held.standby)
            continue;
        const Setup *tested = nullptr;
        for (const Setup &s : m_heldTests) {
            if (s.id == held.id)
                tested = &s;
        }
        bool pending = false, over = false;
        Setup *from = nullptr;
        // For its card: the model still ahead of it (one trading before one
        // armed, before one held back), and the one that ended its claim (one
        // that traded before one skipped as the same trade, before one that
        // ran out of time).
        const Setup *ahead = nullptr, *took = nullptr;
        const auto rank = [](const Setup &x) {
            return x.status == Status::Triggered || wasEntered(x.status) ? 3 : x.status == Status::Skipped ? 2 : 1;
        };
        const auto rankAhead = [](const Setup &x) {
            return x.status == Status::Triggered || x.status == Status::Entered ? 3 : x.status == Status::Armed ? 2 : 1;
        };
        for (Setup &b : m_setups) {
            if (b.id == held.id || b.direction != held.direction || b.level1.time != held.level1.time)
                continue;
            const bool structure = held.model == 1 && b.model == 4;
            const bool trade = line && (b.status == Status::Triggered || wasEntered(b.status) || b.status == Status::Skipped);
            if (!structure && !trade)
                continue;
            if (b.standby || b.status == Status::Armed
                || (line && (b.status == Status::Triggered || b.status == Status::Entered))) {
                pending = true;
                if (!ahead || rankAhead(b) > rankAhead(*ahead))
                    ahead = &b;
            } else if (b.status == Status::Invalidated || (line && b.status == Status::Stopped)) {
                if (b.outcomeTime == c.openTime && b.leftFor == 0 && !from)
                    from = &b;
            } else {
                over = true;
                if (!took || rank(b) > rank(*took))
                    took = &b;
            }
        }
        if (pending && !tested)
            continue;
        held.standby = false;
        // Held back by the order of the models and not carrying on: its card says why.
        if (held.leftFor != 0 && (took || ahead)) {
            if (took && took->status == Status::Expired)
                held.note = "SBT Model " + modelLabel(took->model) + " had the structure until it ran out of time";
            else if (took)
                held.note = "SBT Model " + modelLabel(took->model) + " traded the structure first";
            else
                held.note = "its zone was tested while SBT Model " + modelLabel(ahead->model)
                    + (rankAhead(*ahead) == 3 ? " was trading the structure" : " had the structure")
                    + " (only the first test counts)";
            held.updated = c.openTime;
        }
        if (pending || over || !from)
            continue;
        const Status final = tested ? tested->status : Status::Armed;
        if (tested)
            held = *tested;
        else
            held.status = Status::Armed;
        held.standby = false;
        held.leftFor = 0;
        held.note.clear();
        held.updated = c.openTime;
        held.shiftedFrom = from->model;
        held.shiftedOnStop = from->status == Status::Stopped;
        // The model it carries on from says so in its log.
        if (from->handedTo == 0) {
            from->handedTo = held.model;
            for (Event &e : *events) {
                if ((e.kind == "invalidated" || e.kind == "stopped") && e.setup.id == from->id)
                    e.setup.handedTo = held.model;
            }
        }
        if (final == Status::Armed || final == Status::Triggered) {
            held.outcomeTime = 0;
            emit(final == Status::Armed ? "armed" : "triggered", held, events);
            continue;
        }
        // The touch opened the trade (touchEntry), and this candle may have ended it.
        Setup opened = held;
        opened.status = Status::Entered;
        opened.outcomeTime = 0;
        emit("entered", opened, events);
        if (final == Status::Entered)
            held = opened;
        else
            emit(statusName(final), held, events);
    }
    m_heldTests.clear();
    // Every setup of Models 2 to 5 invalidated on this candle (also one the
    // trader's conditions rule out at its BOS; not one held back or closed by
    // the order of the models): does Model 1 carry its structure on? Its
    // invalidation event says so too.
    for (size_t i = 0; i < events->size(); ++i) {
        Event &e = (*events)[i];
        if (e.kind != "invalidated" || e.setup.model < 2 || e.setup.model > 5 || e.setup.leftFor != 0)
            continue;
        Setup *one = modelOne(e.setup);
        if (!one || (one->status != Status::Armed && one->status != Status::Triggered))
            continue;
        e.setup.handedTo = 1;
        for (Setup &m : m_setups) {
            if (m.id == e.setup.id)
                m.handedTo = 1;
        }
        one->shiftedFrom = e.setup.model;
    }
}

std::string afterInvalidation(const Setup &s)
{
    if (s.note.rfind("a newer break of structure", 0) == 0)
        return {};
    if (s.standby && s.leftFor != 0)
        return "Held back while SBT Model " + modelLabel(s.leftFor) + " trades the structure: if its stop is hit, "
            "it carries on as SBT Model " + modelLabel(s.model) + "; at its target, it is closed.";
    if (s.model == 1 && s.standby)
        return "Held back: if SBT Model 4 is invalidated, the structure carries on as SBT Model 1.";
    if (s.leftFor != 0)
        return "Closed: the bot waits for the market to make a new structure.";
    if (s.handedTo == 1)
        return "The structure carries on as SBT Model 1 (the Level 2 zone).";
    if (s.handedTo != 0)
        return "The structure carries on as SBT Model " + modelLabel(s.handedTo) + ".";
    if (s.model >= 2 && s.model <= 5)
        return "SBT Model 1 cannot take it over (it is off, already over, or its own rules ended it): "
               "closed, the bot waits for the market to make a new structure.";
    return "Closed: the bot waits for the market to make a new structure.";
}

std::vector<Event> Engine::forming(const Candle &c)
{
    std::vector<Event> events;
    if (m_window.empty() || c.openTime <= m_window.back().openTime)
        return events;
    m_formingTime = c.openTime;
    for (size_t i : inLine()) {
        Setup &s = m_setups[i];
        if (s.status == Status::Triggered) {
            enter(s, c, &events);
        } else if (s.status == Status::Entered && c.openTime >= s.entryTime) {
            outcome(s, c, false, &events);
        } else if (s.status == Status::Armed) {
            const bool bull = s.direction == Direction::Bullish;
            const bool in = bull ? c.low <= s.zoneTop : c.high >= s.zoneBottom;
            const bool newExtreme = bull ? c.high > s.level3.price : c.low < s.level3.price;
            // With the order of the models, another model's trade on the
            // structure holds it back: no touch, until that trade is stopped out.
            const bool free = !m_settings.modelOrder || !tradeOn(s);
            // The first touch of the zone opens the trade now, on live prices
            // (touchEntry); Models 9 and 10 wait for their close.
            if (m_settings.touchEntry && s.model != 9 && s.model != 10 && in && !newExtreme && free) {
                s.level3Confirmed = true; // reached without a new extreme: Level 3 is plain (as advance())
                if (touch(s, c, m_count, false, &events))
                    continue;
            }
            // Shown only: with touchEntry off, a retest counts when the candle has closed.
            s.intrabar = in && !newExtreme && free;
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
    // A leg's extreme becomes a Level 1 once a candle closes beyond the far
    // side of the extreme candle and the pullback from the extreme is at
    // least minCorrectionAtr deep. A smaller dip inside a move does not make
    // a structure: when the move goes on to a new extreme, the leg simply
    // continues from there.
    const int n = m_count - 1;
    const double depth = std::max(0.0, m_settings.minCorrectionAtr);
    if (m_legHigh.index >= 0) {
        if (c.high > m_legHigh.price) {
            m_legHigh = {c.openTime, c.high, n};
            m_legHighAtr = m_atr;
            m_legHighDip = 0;
            m_legHighBroke = false;
        } else {
            m_legHighDip = std::max(m_legHighDip, m_legHigh.price - c.low);
            if (inWindow(m_legHigh.index) && c.close < at(m_legHigh.index).low)
                m_legHighBroke = true;
            if (m_legHighBroke && m_legHighDip >= depth * m_legHighAtr) {
                m_extHigh = m_legHigh;
                m_extHighReal = true;
                m_legHigh = Point();
            }
        }
    }
    if (m_legLow.index >= 0) {
        if (c.low < m_legLow.price) {
            m_legLow = {c.openTime, c.low, n};
            m_legLowAtr = m_atr;
            m_legLowDip = 0;
            m_legLowBroke = false;
        } else {
            m_legLowDip = std::max(m_legLowDip, c.high - m_legLow.price);
            if (inWindow(m_legLow.index) && c.close > at(m_legLow.index).high)
                m_legLowBroke = true;
            if (m_legLowBroke && m_legLowDip >= depth * m_legLowAtr) {
                m_extLow = m_legLow;
                m_extLowReal = true;
                m_legLow = Point();
            }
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
        // Every model trades only the present structure: a newer break of
        // structure (either way) replaces it, and a setup still waiting for
        // its test on an older one ends with it. (Model 10's 2nd condition is
        // a close below the area of 2, which is below Level 2: an opposite
        // break is part of that rule, and its own end is a close beyond its
        // previous PD array.)
        for (Setup &s : m_setups) {
            if (s.status == Status::Armed && s.bos.index < n && !(s.model == 10 && s.direction != d)) {
                s.status = Status::Invalidated;
                s.note = "a newer break of structure replaced its structure";
                s.outcomeTime = c.openTime;
                s.updated = c.openTime;
                emit("invalidated", s, events);
            }
            if (s.standby && s.bos.index < n) {
                s.standby = false; // its structure is gone: never handed on
                if (s.leftFor != 0) { // held back by the order of the models: its card says why it ended
                    s.note = "a newer break of structure replaced its structure";
                    s.updated = c.openTime;
                }
            }
        }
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
        m_legHighDip = m_legLowDip = 0;
        m_legHighBroke = m_legLowBroke = false;
        m_legHighAtr = m_legLowAtr = m_atr;
        if (!real || l2 < 0 || n - one.index < 2 || !inWindow(one.index) || l2 <= one.index)
            continue;
        // ---- THE SHARED VALIDATION, once for this structure, before every model.
        Validation check;
        check.direction = d;
        check.time = c.openTime;
        check.level1Time = one.time;
        {
            // 2-3. A valid impulse-correction at Level 2, any one of the three patterns.
            const int start = std::max(m_first, l2 - 8);
            std::vector<Candle> around;
            for (int i = start; i <= n; ++i)
                around.push_back(at(i));
            check.pattern = impulseCorrection(around, l2 - start, n - start, bull, m_settings.strictImpulse);
            // 5. HH and HL (bearish: LL and LH): Level 2 beyond the previous
            // structure's Level 2 on this side. (The BOS, 6, is this candle's
            // close beyond Level 1, the external point of 4.)
            Point &previous = bull ? m_previousTwoBull : m_previousTwoBear;
            const double two = bull ? at(l2).low : at(l2).high;
            const int dir = bull ? 1 : -1;
            if (m_trend != dir) {
                // 1. The momentum shift: the first close beyond the old
                // trend's last lower high (bearish: higher low). It switches
                // the trend and is not traded; the next BOS this way is, with
                // a Level 2 beyond this one (the bottom of the old trend).
                m_trend = dir;
                m_msHigh = one.price;
                m_msLow = two;
                check.momentumShift = true;
                check.trend = false;
                check.previousLevel2 = 0;
                previous = Point{at(l2).openTime, two, l2};
                (bull ? m_previousTwoBear : m_previousTwoBull) = Point();
                check.reason = bull ? "momentum shift: the bearish trend is broken (a close above its last lower high); "
                                      "not traded, the next bullish BOS is"
                                    : "momentum shift: the bullish trend is broken (a close below its last higher low); "
                                      "not traded, the next bearish BOS is";
                check.passed = false;
            } else {
                // 4. HH and HL (bearish: LL and LH): Level 2 beyond the
                // previous Level 2 of this trend (the momentum shift's at first).
                check.previousLevel2 = previous.index >= 0 ? previous.price : 0;
                check.trend = previous.index >= 0 && (bull ? two > previous.price : two < previous.price);
                previous = Point{at(l2).openTime, two, l2};
                if (check.pattern == 0)
                    check.reason = "no valid impulse-correction at Level 2 (none of the three patterns)";
                else if (!check.trend)
                    check.reason = bull ? "Level 2 is not a higher low" : "Level 2 is not a lower high";
                check.passed = check.pattern != 0 && check.trend;
            }
            check.msHigh = m_msHigh;
            check.msLow = m_msLow;
        }
        m_validation = check;
        if (m_settings.validation && !check.passed) {
            // WAIT: no model is armed on this structure.
            Setup wait;
            wait.model = 0;
            wait.direction = d;
            wait.level1 = one;
            wait.bos = {c.openTime, c.close, n};
            wait.level2 = {at(l2).openTime, bull ? at(l2).low : at(l2).high, l2};
            wait.status = Status::Invalidated;
            wait.note = "WAIT: " + check.reason;
            wait.updated = c.openTime;
            emit("wait", wait, events);
            // The structure is still the external one: Model 1-5's condition 4
            // compares the next one with this area of 1.
            const Candle &oc = at(one.index);
            (bull ? m_previousOneBull : m_previousOneBear)
                = Area{bull ? oc.high : std::min(oc.open, oc.close), bull ? std::max(oc.open, oc.close) : oc.low, true};
            continue;
        }
        Setup base;
        base.direction = d;
        base.level1 = one;
        base.bos = {c.openTime, c.close, n};
        base.updated = c.openTime;
        base.level2 = {at(l2).openTime, bull ? at(l2).low : at(l2).high, l2};
        base.level3 = {c.openTime, bull ? c.high : c.low, n};
        base.level3Body = bodyEdge(c, bull);
        const auto known = [this](const std::string &id) {
            for (const Setup &other : m_setups) {
                if (other.id == id)
                    return true;
            }
            return false;
        };
        // The area of 1 (Models 2, 3 and 5): bullish, the Level 1 candle from
        // its high down to the top of its body; bearish, from its low up to
        // the bottom of its body. A candle is on it when its range touches it.
        const Candle &oneCandle = at(one.index);
        const double oneTop = bull ? oneCandle.high : std::min(oneCandle.open, oneCandle.close);
        const double oneBottom = bull ? std::max(oneCandle.open, oneCandle.close) : oneCandle.low;
        const auto onArea = [&](const Candle &x) { return x.high >= oneBottom && x.low <= oneTop; };
        // The Level 2 zone (Model 1) and the area of 2 (Models 7A, 7B): the
        // lowest bearish candle (bullish setup) or the highest bullish candle
        // (bearish setup) between Level 1 and the BOS.
        int z = -1;
        for (int i = one.index + 1; i < n; ++i) {
            const Candle &x = at(i);
            if (bull ? !bearishCandle(x) : !bullishCandle(x))
                continue;
            if (z < 0 || (bull ? x.low < at(z).low : x.high > at(z).high))
                z = i;
        }
        double zTop = 0, zBottom = 0;
        if (z >= 0) {
            const Candle &zc = at(z);
            if (bull) {
                zBottom = zc.low;
                zTop = m_settings.zoneBody ? std::max(zc.open, zc.close) : zc.high;
            } else {
                zTop = zc.high;
                zBottom = m_settings.zoneBody ? std::min(zc.open, zc.close) : zc.low;
            }
        }
        // When Models 1 to 5 do not apply (the trader's conditions; Models
        // 7A to 10 are for these markets). 4: the area of 2 overlaps the
        // previous structure's area of 1 on the same side (the old area of 1
        // became the new area of 2: both demands overlap).
        Area &previous = bull ? m_previousOneBull : m_previousOneBear;
        const Area prev = previous;
        previous = Area{oneTop, oneBottom, true};
        const bool conditions = m_settings.conditions;
        std::string overlap;
        if (conditions && prev.valid && z >= 0 && zTop >= prev.bottom && zBottom <= prev.top)
            overlap = "the area of 2 overlaps the previous structure's area of 1";
        // 1: a zone already tested before the BOS (price left it and came
        // back into it) is mitigated.
        const auto mitigated = [&](int zoneIndex, double top, double bottom) {
            bool left = false;
            for (int i = zoneIndex + 1; i < n; ++i) {
                const bool in = bull ? at(i).low <= top : at(i).high >= bottom;
                if (!in)
                    left = true;
                else if (left)
                    return true;
            }
            return false;
        };
        const auto notApplied = [](Setup &m, const std::string &why) {
            if (!why.empty() && m.status != Status::Invalidated) {
                m.status = Status::Invalidated;
                m.note = why;
            }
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
                notApplied(m, overlap);
                add(m, events);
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
            notApplied(m, overlap);
            if (!known(m.id) && !armModel3(m, std::max(m_first + 2, l2 + 2), n, events))
                m_waitingGap.push_back(m);
        }
        // SBT Model 4: the last bearish candle before the BOS (bearish: the last
        // bullish one) is the MCOB, and a fair value gap must follow it: the
        // first one of the move after it, up to the BOS. When none is complete
        // yet, the BOS candle's own gap is checked when the next candle closes.
        // A structure Model 4 takes is not Model 1's (and the other way round).
        bool fourMade = false;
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
                notApplied(m, overlap);
                if (conditions && mitigated(mc, x.high, x.low))
                    notApplied(m, "the MCOB zone was already tested before the BOS (mitigated)");
                if (mc + 2 <= n && armModel4(m, mc + 2, n, events))
                    fourMade = m_setups.back().status == Status::Armed;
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
                notApplied(m, overlap);
                if (conditions && mitigated(sc, x.high, x.low))
                    notApplied(m, "the SCOB zone was already tested before the BOS (mitigated)");
                if (sc + 2 <= n)
                    armModel4(m, sc + 2, sc + 2, events);
                else
                    m_waitingGap.push_back(m);
            }
        }
        const auto arm = [&](Setup m) {
            m.status = Status::Armed;
            markPrevious(m);
            m_setups.push_back(m);
            emit("armed", m, events);
        };
        // SBT Models 7A and 7B: the area of 2, already tested before the BOS
        // (price left it and came back into it).
        if ((m_settings.model7a || m_settings.model7b || m_settings.model10) && z >= 0) {
            bool left = false, tested = false;
            for (int i = z + 1; i < n && !tested; ++i) {
                const bool in = bull ? at(i).low <= zTop : at(i).high >= zBottom;
                if (!in)
                    left = true;
                else if (left)
                    tested = true;
            }
            // Model 10's mitigation: that test, its lowest low (bearish: its
            // highest high) after the price had left the area.
            double mitigation = 0;
            {
                bool away = false;
                for (int i = z + 1; i < n; ++i) {
                    const Candle &x = at(i);
                    const bool in = bull ? x.low <= zTop : x.high >= zBottom;
                    if (!in)
                        away = true;
                    else if (away)
                        mitigation = mitigation == 0 ? (bull ? x.low : x.high)
                                                     : bull ? std::min(mitigation, x.low) : std::max(mitigation, x.high);
                }
            }
            Setup m = base;
            m.zoneTime = at(z).openTime;
            m.zoneTop = zTop;
            m.zoneBottom = zBottom;
            if (tested && m_settings.model7a) {
                m.model = 71;
                m.id = m_prefix + "m7a:" + directionName(d) + ":" + std::to_string(one.time);
                if (!known(m.id))
                    arm(m);
            }
            if (tested && m_settings.model7b) {
                // The IDM order block: an opposite candle above the area of 2,
                // before the BOS, whose high (bearish: low) a later candle
                // closed beyond; the one nearest the area.
                int ob = -1;
                for (int i = z + 1; i < n; ++i) {
                    const Candle &x = at(i);
                    if (bull ? !bearishCandle(x) : !bullishCandle(x))
                        continue;
                    if (bull ? x.low <= zTop : x.high >= zBottom)
                        continue;
                    bool taken = false;
                    for (int k = i + 1; k <= n && !taken; ++k)
                        taken = bull ? at(k).close > x.high : at(k).close < x.low;
                    if (taken && (ob < 0 || (bull ? x.low < at(ob).low : x.high > at(ob).high)))
                        ob = i;
                }
                m.model = 72;
                m.id = m_prefix + "m7b:" + directionName(d) + ":" + std::to_string(one.time);
                if (ob >= 0 && !known(m.id)) {
                    const Candle &x = at(ob);
                    m.induced = m.inducedByOb = true;
                    m.inducement = {x.openTime, bull ? x.low : x.high, ob};
                    m.inducementTop = x.high;
                    m.inducementBottom = x.low;
                    arm(m);
                }
            }
            // SBT Model 10: a PD array tested at the area of 2 (the test above)
            // or one of the setup's side overlapping it, and the previous PD array
            // below it (bearish: above), the nearest unbroken one.
            if (m_settings.model10) {
                bool pd = tested;
                const PdArray *next = nullptr;
                for (const PdArray &a : m_arrays) {
                    if (a.bullish != bull || a.broken)
                        continue;
                    if (a.top >= zBottom && a.bottom <= zTop)
                        pd = true;
                    if (a.kind == PdKind::FairValueGap && a.filled)
                        continue;
                    if (bull ? a.top >= zBottom : a.bottom <= zTop)
                        continue;
                    if (!next || (bull ? a.top > next->top : a.bottom < next->bottom))
                        next = &a;
                }
                Setup t = base;
                t.zoneTime = at(z).openTime;
                t.zoneTop = zTop;
                t.zoneBottom = zBottom;
                t.model = 10;
                t.id = m_prefix + "m10:" + directionName(d) + ":" + std::to_string(one.time);
                // It waits for the previous PD array, or for a sweep of the
                // mitigation (then it needs no previous PD array).
                if (pd && (next || mitigation > 0) && !known(t.id)) {
                    if (next) {
                        t.gapTop = next->top;
                        t.gapBottom = next->bottom;
                        t.gapTime = next->time;
                    }
                    t.mitigation = mitigation;
                    arm(t);
                }
            }
        }
        // SBT Models 8A, 8B and 9: the area of 1 with no PD array on it or
        // overlapping it: no fair value gap, order block or demand (supply)
        // zone of the setup's side from around Level 1 on, and no opposite
        // candle on it between Level 2 and the BOS (Models 2 and 5).
        if (m_settings.model8a || m_settings.model8b || m_settings.model9) {
            bool pd = false;
            for (const PdArray &a : m_arrays) {
                if (a.bullish == bull && !a.broken && a.index >= one.index - 2
                    && a.top >= oneBottom && a.bottom <= oneTop)
                    pd = true;
            }
            for (int i = l2 + 1; i < n && !pd; ++i)
                pd = (bull ? bearishCandle(at(i)) : bullishCandle(at(i))) && onArea(at(i));
            Setup m = base;
            m.zoneTime = oneCandle.openTime;
            m.zoneTop = oneTop;
            m.zoneBottom = oneBottom;
            if (!pd && m_settings.model8a) {
                m.model = 81;
                m.id = m_prefix + "m8a:" + directionName(d) + ":" + std::to_string(one.time);
                if (!known(m.id))
                    arm(m);
            }
            if (!pd && m_settings.model8b) {
                m.model = 82;
                m.id = m_prefix + "m8b:" + directionName(d) + ":" + std::to_string(one.time);
                if (!known(m.id))
                    arm(m);
            }
            if (!pd && m_settings.model9) {
                // The previous PD array: the nearest unbroken one of the setup's
                // side below the area of 1 (bearish: above), not beyond Level 2.
                const PdArray *next = nullptr;
                for (const PdArray &a : m_arrays) {
                    if (a.bullish != bull || a.broken || (a.kind == PdKind::FairValueGap && a.filled) || a.index < l2 - 3)
                        continue;
                    if (bull ? (a.top >= oneBottom || a.bottom < base.level2.price)
                             : (a.bottom <= oneTop || a.top > base.level2.price))
                        continue;
                    if (!next || (bull ? a.top > next->top : a.bottom < next->bottom))
                        next = &a;
                }
                m.model = 9;
                m.id = m_prefix + "m9:" + directionName(d) + ":" + std::to_string(one.time);
                if (next && !known(m.id)) {
                    m.gapTop = next->top;
                    m.gapBottom = next->bottom;
                    m.gapTime = next->time;
                    arm(m);
                }
            }
        }
        if (!m_settings.model1)
            continue;
        Setup s = base;
        s.id = m_prefix + directionName(d) + ":" + std::to_string(one.time);
        if (known(s.id))
            continue;
        if (z < 0) {
            s.status = Status::Invalidated;
            s.note = bull ? "no bearish candle at Level 2" : "no bullish candle at Level 2";
            m_setups.push_back(s);
            emit("invalidated", s, events);
            continue;
        }
        s.zoneTime = at(z).openTime;
        s.zoneTop = zTop;
        s.zoneBottom = zBottom;
        notApplied(s, overlap);
        if (conditions && mitigated(z, zTop, zBottom))
            notApplied(s, "the Level 2 zone was already tested before the BOS (mitigated)");
        if (fourMade && s.status != Status::Invalidated) {
            notApplied(s, "Model 4's structure: a fair value gap followed the MCOB");
            s.standby = true; // armed again if Model 4 is invalidated
        }
        add(s, events);
    }
}

// A setup found at a BOS: armed, or, when one of the trader's conditions
// says the model does not apply, recorded as invalidated with the reason.
void Engine::add(Setup m, std::vector<Event> *events)
{
    if (m.status != Status::Invalidated)
        m.status = Status::Armed;
    markPrevious(m);
    m_setups.push_back(m);
    emit(m.status == Status::Invalidated ? "invalidated" : "armed", m, events);
}

// The previous PD array of a setup, where its stop sits: Models 9 and 10 the
// one they wait for; every other model the nearest unbroken one of its side
// beyond its zone (bullish: below it; bearish: above it), a fair value gap
// not yet filled. None: the stop stays beyond the zone (plannedStop).
void Engine::markPrevious(Setup &s) const
{
    const bool bull = s.direction == Direction::Bullish;
    if (s.model == 9 || s.model == 10) {
        if (s.gapTop > s.gapBottom) {
            s.previousTop = s.gapTop;
            s.previousBottom = s.gapBottom;
            s.previousTime = s.gapTime;
        }
        return;
    }
    const PdArray *next = nullptr;
    for (const PdArray &a : m_arrays) {
        if (a.bullish != bull || a.broken || (a.kind == PdKind::FairValueGap && a.filled))
            continue;
        if (bull ? a.top >= s.zoneBottom : a.bottom <= s.zoneTop)
            continue;
        if (!next || (bull ? a.top > next->top : a.bottom < next->bottom))
            next = &a;
    }
    if (next) {
        s.previousTop = next->top;
        s.previousBottom = next->bottom;
        s.previousTime = next->time;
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
        m.updated = c.openTime;
        add(m, events);
        return true;
    }
    return false;
}

// Arms a Model 4 (5) setup when a fair value gap follows the MCOB (SCOB):
// the first gap, in the direction of the move, whose third candle is one of
// 'from'..'to' (engine indexes) and whose first candle is the MCOB or later
// (bullish: a candle's high below the low of the candle two later). Model 5
// asks for the gap right after its SCOB ('from' = 'to' = SCOB + 2). False
// when there is none.
bool Engine::armModel4(Setup m, int from, int to, std::vector<Event> *events)
{
    const bool bull = m.direction == Direction::Bullish;
    const int mc = m.demand.index;
    for (int i = std::max(from, mc + 2); i <= to; ++i) {
        if (!inWindow(i - 2) || !inWindow(i))
            continue;
        const Candle &a = at(i - 2), &c = at(i);
        const double bottom = bull ? a.high : c.high;
        const double top = bull ? c.low : a.low;
        if (top <= bottom || top - bottom <= m_settings.minGapAtr * m_atr)
            continue;
        m.gapTop = top;
        m.gapBottom = bottom;
        m.gapTime = at(i - 1).openTime;
        m.updated = c.openTime;
        add(m, events);
        return true;
    }
    return false;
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
    if (newExtreme && !s.level3Confirmed) {
        s.level3 = {c.openTime, bull ? c.high : c.low, n};
        s.level3Body = bodyEdge(c, bull);
        // 7A/8A: the support must come after Level 3; one made earlier in
        // the leg does not count once the leg makes a new extreme.
        if ((s.model == 71 || s.model == 81) && s.induced && !s.inducedByOb) {
            s.induced = false;
            s.inducement = Point();
            s.pullbackIndex = -1;
        }
    } else if (!s.level3Confirmed && (pullback || reached)) {
        // Once confirmed, Level 3 (the target) stays where it is.
        s.level3Confirmed = true;
    }
    s.updated = c.openTime;
    // Models 9 and 10 wait for the previous PD array.
    const bool nine = s.model == 9 || s.model == 10;
    const auto end = [&](Status status, const std::string &why) {
        s.status = status;
        s.note = why;
        s.outcomeTime = c.openTime;
        emit(statusName(status), s, events);
    };
    // Models 8A, 8B and 9: a fair value gap the BOS candle leaves on the area
    // of 1 is a PD array there (complete now, one candle after the BOS).
    if ((s.model == 81 || s.model == 82 || s.model == 9) && n == s.bos.index + 1 && inWindow(n - 2)) {
        const Candle &a = at(n - 2);
        const double bottom = bull ? a.high : c.high, top = bull ? c.low : a.low;
        if (top > bottom && top >= s.zoneBottom && bottom <= s.zoneTop) {
            end(Status::Invalidated, "a fair value gap is on the area of 1");
            return;
        }
    }
    // The inducement: a support (bearish: a resistance) the pullback makes
    // above the zone (7A, 8A), or an IDM order block above it in the leg to
    // Level 3 (8B). Model 9 watches for both: either one ends it. Only a
    // candle that does not reach the zone can confirm one.
    const bool wantSupport = s.model == 71 || s.model == 81 || nine;
    const bool wantOb = s.model == 82 || nine;
    const bool aboveZone = bull ? c.low > s.zoneTop : c.high < s.zoneBottom;
    if (!s.induced && wantSupport) {
        if (newExtreme) {
            s.pullbackIndex = -1;
        } else {
            if (s.pullbackIndex >= 0 && inWindow(s.pullbackIndex) && !reached) {
                const Candle &p = at(s.pullbackIndex);
                if (bull ? c.close > p.high : c.close < p.low) {
                    s.induced = true;
                    s.inducedByOb = false;
                    s.inducement = {p.openTime, bull ? p.low : p.high, s.pullbackIndex};
                    s.inducementTop = p.high;
                    s.inducementBottom = p.low;
                }
            }
            if (!s.induced && aboveZone
                && (s.pullbackIndex < 0 || !inWindow(s.pullbackIndex)
                    || (bull ? c.low < at(s.pullbackIndex).low : c.high > at(s.pullbackIndex).high)))
                s.pullbackIndex = n;
        }
    }
    if (!s.induced && wantOb) {
        if (s.obCandidate >= 0 && inWindow(s.obCandidate) && newExtreme) {
            const Candle &x = at(s.obCandidate);
            if (bull ? c.close > x.high : c.close < x.low) {
                s.induced = s.inducedByOb = true;
                s.inducement = {x.openTime, bull ? x.low : x.high, s.obCandidate};
                s.inducementTop = x.high;
                s.inducementBottom = x.low;
            }
        }
        if (!s.induced && aboveZone && (bull ? bearishCandle(c) : bullishCandle(c)))
            s.obCandidate = n;
    }
    if (nine) {
        if (s.induced) {
            end(Status::Invalidated, std::string(s.inducedByOb ? "an order block" : bull ? "a support" : "a resistance")
                                         + (bull ? " formed above the " : " formed below the ") + zoneName(s) + ": an inducement (Model "
                                         + (s.model == 10 ? "7" : "8") + ")");
            return;
        }
        const bool hasPd = s.gapTop > s.gapBottom;
        if (hasPd && (bull ? c.close < s.gapBottom : c.close > s.gapTop)) {
            end(Status::Invalidated, std::string(bull ? "a candle closed below" : "a candle closed above") + " the previous PD array");
            return;
        }
        const bool touch = hasPd && (bull ? c.low <= s.gapTop : c.high >= s.gapBottom);
        const bool outside = bull ? c.close < s.zoneBottom : c.close > s.zoneTop;
        // A close beyond the far edge of the area is not "within" it.
        const bool beyond = bull ? c.close > s.zoneTop : c.close < s.zoneBottom;
        if (s.level3Confirmed && !newExtreme) {
            s.pdTouched = s.pdTouched || touch;
            // Model 10: the price sweeps beyond the mitigation (the test of the
            // area of 2 before the BOS).
            if (s.model == 10 && s.mitigation > 0 && (bull ? c.low < s.mitigation : c.high > s.mitigation)) {
                s.swept = true;
                s.sweepExtreme = s.sweepExtreme == 0 ? (bull ? c.low : c.high)
                                                     : bull ? std::min(s.sweepExtreme, c.low) : std::max(s.sweepExtreme, c.high);
            }
            const bool byPd = s.pdTouched && (touch || s.closedOutside);
            if (outside) {
                s.closedOutside = true;
            } else if (!beyond && (byPd || s.swept)) {
                // 1st condition: the wick into the PD array closed within the
                // area of 1; 2nd: a close back in the area after closing beyond it;
                // Model 10 also: a close in the area of 2 after the mitigation was swept.
                s.retest = {c.openTime, c.close, n};
                s.confirmations = confirmationsFor(s, c);
                s.target = level3Target(s);
                s.stop = plannedStop(s, m_settings.stopBufferAtr * m_atr);
                if (!byPd) { // the sweep: beyond it, the area of 2 and Level 2
                    const double buffer = m_settings.stopBufferAtr * m_atr;
                    s.stop = bull ? std::min({s.zoneBottom, s.level2.price, s.sweepExtreme}) - buffer
                                  : std::max({s.zoneTop, s.level2.price, s.sweepExtreme}) + buffer;
                }
                const double risk = bull ? c.close - s.stop : s.stop - c.close;
                s.rewardRisk = risk > 0 ? (bull ? s.target - c.close : c.close - s.target) / risk : 0;
                fixedExits(s, c.close);
                s.status = Status::Triggered;
                emit("triggered", s, events);
                return;
            }
        }
        if (n - s.bos.index > m_settings.maxArmedCandles)
            end(Status::Expired, std::string(s.model == 10 && s.mitigation > 0
                                                 ? (hasPd ? "no test of the previous PD array or sweep of the mitigation"
                                                          : "no sweep of the mitigation")
                                                 : "no test of the previous PD array")
                                     + " within " + std::to_string(m_settings.maxArmedCandles) + " candles");
        return;
    }
    // Entry on the first touch of the zone (touchEntry): before the candle
    // closed, so a close through the zone after the touch is the open trade's
    // business (its stop), not an invalidation.
    if (m_settings.touchEntry && touch(s, c, n, newExtreme, events))
        return;
    // A close through the zone ends it, retest or not.
    if (bull ? c.close < s.zoneBottom : c.close > s.zoneTop) {
        s.status = Status::Invalidated;
        s.note = std::string(bull ? "a candle closed below the " : "a candle closed above the ") + zoneName(s);
        s.outcomeTime = c.openTime;
        emit("invalidated", s, events);
        return;
    }
    // The test is a candle that CLOSES inside the latest order block or fair
    // value gap of the setup: its zone, or for Models 3 to 5 also the gap. A
    // candle that only touches it and closes outside is waited past (it is
    // not the test); one that closes through the zone ended it above.
    const bool hasGap = s.model >= 3 && s.model <= 5 && s.gapTop > s.gapBottom;
    const bool closesIn = (bull ? c.close <= s.zoneTop : c.close >= s.zoneBottom)
        || (hasGap && c.close >= s.gapBottom && c.close <= s.gapTop);
    const bool tested = reached && closesIn;
    // Model 3: Level 3 is the leg after the break, a new extreme made after
    // the BOS candle. The area of 1 tested before there is one (the market
    // back at it right after the BOS candle) is not the model's test.
    if (s.model == 3 && tested && !newExtreme && s.level3.index <= s.bos.index) {
        end(Status::Invalidated, "the area of 1 was tested before Level 3 formed (no leg after the BOS)");
        return;
    }
    // Condition 3 (Models 1 to 5): only the first test of the zone counts. A
    // candle that reached it while still making a new extreme was that test.
    const bool upToFive = s.model >= 1 && s.model <= 5;
    if (upToFive && m_settings.conditions && reached && newExtreme)
        s.testedOnce = true;
    if (s.level3Confirmed && tested && !newExtreme) {
        if (upToFive && m_settings.conditions && s.testedOnce) {
            end(Status::Invalidated, std::string("the market came back to the ") + zoneName(s) + " a second time");
            return;
        }
        // Models 7 and 8: the zone is tested only after the inducement formed.
        if ((s.model == 71 || s.model == 72 || s.model == 81 || s.model == 82) && !s.induced) {
            end(Status::Invalidated, std::string("the ") + zoneName(s) + " was tested before "
                                         + (s.model == 72 || s.model == 82 ? "an order block"
                                            : bull ? "a support" : "a resistance")
                                         + " formed above it");
            return;
        }
        s.retest = {c.openTime, c.close, n};
        s.confirmations = confirmationsFor(s, c);
        s.target = level3Target(s);
        // Past the zone and Level 2 (a wick below the zone candle is part of the structure).
        s.stop = plannedStop(s, m_settings.stopBufferAtr * m_atr);
        // Model 1 without a previous PD array: also past the testing candle's
        // own wick (the trader's pictures put the stop beyond the whole retest).
        if (s.model == 1 && !(s.previousTop > s.previousBottom))
            s.stop = bull ? std::min(s.stop, c.low - m_settings.stopBufferAtr * m_atr)
                          : std::max(s.stop, c.high + m_settings.stopBufferAtr * m_atr);
        const double risk = bull ? c.close - s.stop : s.stop - c.close;
        s.rewardRisk = risk > 0 ? (bull ? s.target - c.close : c.close - s.target) / risk : 0;
        fixedExits(s, c.close);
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

// The first touch of the zone's near edge (Settings::touchEntry): the trade
// opens at that price, as a resting order would, or at the candle's open when
// it opened inside the zone already. The model's own conditions are checked at
// the touch: Level 3 confirmed and no new extreme, Model 3's leg after the
// BOS, only the first test (condition 3), Models 7 and 8 the inducement
// first. The stop sits beyond the zone and Level 2 (the touching candle's own
// wick is not known yet). False when the candle does not touch the zone.
bool Engine::touch(Setup &s, const Candle &c, int n, bool newExtreme, std::vector<Event> *events)
{
    const bool bull = s.direction == Direction::Bullish;
    const bool reached = bull ? c.low <= s.zoneTop : c.high >= s.zoneBottom;
    if (!reached || newExtreme || !s.level3Confirmed)
        return false;
    const auto end = [&](Status status, const std::string &why) {
        s.status = status;
        s.note = why;
        s.outcomeTime = c.openTime;
        s.updated = c.openTime;
        emit(statusName(status), s, events);
        return true;
    };
    if (s.model == 3 && s.level3.index <= s.bos.index)
        return end(Status::Invalidated, "the area of 1 was tested before Level 3 formed (no leg after the BOS)");
    const bool upToFive = s.model >= 1 && s.model <= 5;
    if (upToFive && m_settings.conditions && s.testedOnce)
        return end(Status::Invalidated, std::string("the market came back to the ") + zoneName(s) + " a second time");
    if ((s.model == 71 || s.model == 72 || s.model == 81 || s.model == 82) && !s.induced)
        return end(Status::Invalidated, std::string("the ") + zoneName(s) + " was tested before "
                                            + (s.model == 72 || s.model == 82 ? "an order block"
                                               : bull ? "a support" : "a resistance")
                                            + " formed above it");
    const double price = bull ? std::min(c.open, s.zoneTop) : std::max(c.open, s.zoneBottom);
    s.retest = {c.openTime, price, n};
    s.confirmations = confirmationsFor(s, c);
    s.target = level3Target(s);
    s.stop = plannedStop(s, m_settings.stopBufferAtr * m_atr);
    if (m_settings.requirePdArray && s.confirmations.empty())
        return end(Status::Skipped, bull ? "no PD array (FVG, order block, demand) at or below Level 2 confirms the retest"
                                         : "no PD array (FVG, order block, supply) at or above Level 2 confirms the retest");
    Candle at = c;
    at.open = price; // the entry
    enter(s, at, events);
    return true;
}

// The fixed exits (Settings::fixedStop, fixedTarget), measured from 'entry':
// the close of the retest for the plan, the next candle's open at the entry.
void Engine::fixedExits(Setup &s, double entry) const
{
    const bool bull = s.direction == Direction::Bullish;
    if (m_settings.fixedStop > 0)
        s.stop = bull ? entry - m_settings.fixedStop : entry + m_settings.fixedStop;
    if (m_settings.fixedTarget > 0)
        s.target = bull ? entry + m_settings.fixedTarget : entry - m_settings.fixedTarget;
    const double risk = bull ? entry - s.stop : s.stop - entry;
    s.rewardRisk = risk > 0 ? (bull ? s.target - entry : entry - s.target) / risk : 0;
}

void Engine::enter(Setup &s, const Candle &e, std::vector<Event> *events)
{
    const bool bull = s.direction == Direction::Bullish;
    s.entry = e.open;
    fixedExits(s, s.entry);
    s.entryTime = e.openTime;
    s.updated = e.openTime;
    s.intrabar = false;
    const double risk = bull ? s.entry - s.stop : s.stop - s.entry;
    const double reward = bull ? s.target - s.entry : s.entry - s.target;
    s.rewardRisk = risk > 0 && reward > 0 ? reward / risk : 0;
    std::string why;
    if (reward <= 0)
        why = "the entry candle opened at or beyond the target (Level 3's body)";
    else if (risk <= 0)
        why = "the entry candle opened beyond the stop";
    // No reward/risk minimum: a setup the rules made is entered whatever its
    // reward/risk (only an entry already beyond the target or the stop,
    // which cannot be a trade, is skipped).
    if (!why.empty()) {
        s.status = Status::Skipped;
        s.note = why;
        s.outcomeTime = e.openTime;
        emit("skipped", s, events);
        return;
    }
    // One trade per structure: another model already entered the identical
    // trade (the same entry candle, stop and target) on it.
    for (const Setup &o : m_setups) {
        if (&o != &s && o.direction == s.direction && o.entryTime == s.entryTime && wasEntered(o.status)
            && std::fabs(o.stop - s.stop) < 1e-9 && std::fabs(o.target - s.target) < 1e-9) {
            s.status = Status::Skipped;
            s.note = "the same trade as SBT Model " + modelLabel(o.model) + " (one trade per structure)";
            s.outcomeTime = e.openTime;
            emit("skipped", s, events);
            return;
        }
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
    // (A Model 1 setup held back for a hand-over is still open.)
    const auto over = [](const Setup &s) { return finished(s.status) && !s.standby; };
    size_t done = 0;
    for (const Setup &s : m_setups)
        done += over(s) ? 1 : 0;
    const size_t keep = size_t(std::max(0, m_settings.keepFinished));
    if (done > keep) {
        size_t drop = done - keep;
        std::vector<Setup> next;
        for (const Setup &s : m_setups) {
            if (drop > 0 && over(s)) {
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
        if (over(s) || s.level3.index < 0)
            continue;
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
