// SPDX-License-Identifier: GPL-3.0-or-later
//
// SBT Models 1–5, 7A, 7B, 8A, 8B, 9 and 10 in the trading engine: the trader's strategy is where every
// trade comes from. The candles of the selected market go to the SBT engine
// (core/sbt.h) as they close; its setups are reviewed by the AI team against
// the strategy's rules while they wait for their retest; an entry is placed
// on the paper account at the next candle's open when the rules are met and,
// unless switched off, the team confirmed the setup.
#include "tradingengine.h"

#include "modelclient.h"
#include "tradingconfig.h"

#include <QDateTime>
#include <QJsonArray>
#include <QJsonDocument>

#include <algorithm>
#include <cmath>

using namespace Trading;

namespace {

// An entry is traded while its candle is the one forming, or when the
// previous read of the market was in that candle and at most this long ago
// (the touch came between two reads). Later than that it is missed, never
// traded late (the website: LATE_ENTRY_MS in lib/bot.ts).
constexpr qint64 kLateEntryMs = 60000;

qint64 nowMs()
{
    return QDateTime::currentMSecsSinceEpoch();
}

QString qs(const std::string &s)
{
    return QString::fromStdString(s);
}

Action actionOf(const Sbt::Setup &s)
{
    return s.direction == Sbt::Direction::Bullish ? Action::Buy : Action::Sell;
}

bool open(const Sbt::Setup &s)
{
    return !Sbt::finished(s.status);
}

// "SBT Model 1", "SBT Model 7A".
QString modelName(const Sbt::Setup &s)
{
    return QStringLiteral("SBT Model %1").arg(qs(Sbt::modelLabel(s.model)));
}

// The model a paper trade came from: its reasoning starts "[SBT Model 7A]"
// (0: not from the strategy, or an older trade).
int modelOfTrade(const std::string &reasoning)
{
    static const std::string tag = "[SBT Model ";
    const size_t end = reasoning.find(']');
    if (reasoning.rfind(tag, 0) != 0 || end == std::string::npos || end <= tag.size())
        return 0;
    return Sbt::modelOfLabel(reasoning.substr(tag.size(), end - tag.size()));
}

// "Level 2 zone" or "area of 1".
QString zoneOf(const Sbt::Setup &s)
{
    return QString::fromLatin1(Sbt::zoneName(s));
}

} // namespace

const Sbt::Setup *TradingEngine::sbtSetup(const QString &id) const
{
    for (const Sbt::Setup &s : m_sbt.setups()) {
        if (qs(s.id) == id)
            return &s;
    }
    return nullptr;
}

// The setup the desk is about now: one that entered, then one waiting for its
// entry, then the newest one waiting for its retest, then the newest finished one.
const Sbt::Setup *TradingEngine::currentSetup() const
{
    const std::vector<Sbt::Setup> &all = m_sbt.setups();
    for (Sbt::Status want : {Sbt::Status::Entered, Sbt::Status::Triggered, Sbt::Status::Armed}) {
        const Sbt::Setup *found = nullptr;
        for (auto it = all.rbegin(); it != all.rend(); ++it) {
            if (it->status != want || (want == Sbt::Status::Entered && it->historical))
                continue;
            if (!found) {
                found = &*it;
                continue;
            }
            // Two models on the same structure, both waiting: the one whose
            // zone is nearer to the price is the one the market reaches first.
            if (want == Sbt::Status::Armed && it->level1.time == found->level1.time && it->direction == found->direction
                && !m_candles.empty()) {
                const double price = m_candles.back().close;
                const auto distance = [price](const Sbt::Setup &x) {
                    return price > x.zoneTop ? price - x.zoneTop : price < x.zoneBottom ? x.zoneBottom - price : 0.0;
                };
                if (distance(*it) < distance(*found))
                    found = &*it;
            }
        }
        if (found)
            return found;
    }
    // Nothing in play: the setup that changed last (a live trade that just
    // ended, or the newest structure), but never a trade made in the history
    // (only trades on live prices are shown).
    const Sbt::Setup *last = nullptr;
    long long lastTime = -1;
    for (auto it = all.rbegin(); it != all.rend(); ++it) {
        const long long t = std::max<long long>(it->updated, it->outcomeTime);
        if (!it->historical && t > lastTime) {
            last = &*it;
            lastTime = t;
        }
    }
    return last;
}

// The setup the AI team can be asked about: one that is still in play.
const Sbt::Setup *TradingEngine::reviewable() const
{
    const Sbt::Setup *s = currentSetup();
    return s && open(*s) && !s->historical ? s : nullptr;
}

bool TradingEngine::aiAvailable() const
{
    if (m_config->apiKey().isEmpty())
        return false;
    for (const TradingConfig::Member &m : m_config->panel()) {
        if (m.enabled && m_models->offered(m.model))
            return true;
    }
    return false;
}

void TradingEngine::feedSbt()
{
    if (m_candles.empty())
        return;
    std::vector<Sbt::Event> events;
    const QString key = m_config->symbol() + QLatin1Char(':') + m_config->interval();
    // Candles missing since the last one read (the computer slept, the
    // network was gone): what happened meanwhile is history, not a signal.
    const qint64 step = TradingConfig::intervalMs(m_config->interval());
    bool gap = false;
    if (key == m_sbtKey && m_sbt.lastTime() > 0) {
        for (const Candle &c : m_candles) {
            if (c.closed && c.openTime > m_sbt.lastTime()) {
                gap = c.openTime - m_sbt.lastTime() > step + step / 2;
                break;
            }
        }
    }
    const bool replay = key != m_sbtKey || gap;
    if (replay) {
        // Another market or interval (or a gap): its history is read once, as
        // history. Setup ids carry the market, and what was traded or
        // reviewed is kept, so reading a market again never enters a setup twice.
        m_sbt = Sbt::Engine(sbtRules());
        m_sbt.setIdPrefix((key + QLatin1Char(':')).toStdString());
        m_sbt.setLive(false);
        m_sbtKey = key;
        m_pendingEntries.clear();
        if (m_traded.size() > 2000) {
            m_traded.clear();
            m_placed.clear();
            m_outcomes.clear();
            m_reviews.clear();
        }
    }
    for (const Candle &c : m_candles) {
        if (c.closed && c.openTime > m_sbt.lastTime()) {
            const std::vector<Sbt::Event> e = m_sbt.close(c);
            events.insert(events.end(), e.begin(), e.end());
        }
    }
    if (replay) {
        m_sbt.setLive(true);
        if (gap)
            log(QStringLiteral("info"), tr("SBT: candles were missing on %1; what happened meanwhile was read "
                                           "as history and is not traded.").arg(symbolName()));
        else
            log(QStringLiteral("info"),
                tr("SBT read the price history of %1 %2 to find the present structure. Nothing in the history is "
                   "traded or listed: only setups made on live prices are.").arg(symbolName(), m_config->interval()));
    }
    const Candle &last = m_candles.back();
    if (!last.closed) {
        const std::vector<Sbt::Event> e = m_sbt.forming(last);
        events.insert(events.end(), e.begin(), e.end());
    }
    // The candle forming now (when the newest one has closed, the next one).
    m_sbtForming = last.closed ? last.openTime + step : last.openTime;
    handleSbt(events);
    m_sbtLookedAt = nowMs();
    updateSbtHistory();
    // Level 3 moving, the intrabar note… change the setup without an event:
    // the window is told whenever what it shows of the setup changed.
    const QString shown = sbtSignature();
    if (replay || !events.empty() || shown != m_sbtShown)
        refreshSignal();
}

QString TradingEngine::sbtSignature() const
{
    const Sbt::Setup *s = currentSetup();
    if (!s)
        return {};
    return QStringLiteral("%1|%2|%3|%4|%5|%6|%7").arg(QString::fromStdString(s->id))
        .arg(QLatin1String(Sbt::statusName(s->status))).arg(s->level3.price, 0, 'g', 12)
        .arg(s->level3Confirmed).arg(s->intrabar).arg(double(s->updated), 0, 'f', 0).arg(m_sbt.pdArrays().size());
}

bool TradingEngine::sbtSettingsDiffer() const
{
    const Sbt::Settings a = m_sbt.settings(), b = sbtRules();
    return a.swingStrength != b.swingStrength || a.zoneBody != b.zoneBody || a.stopBufferAtr != b.stopBufferAtr
        || a.requirePdArray != b.requirePdArray || a.touchEntry != b.touchEntry
        || a.pdDistanceAtr != b.pdDistanceAtr || a.maxArmedCandles != b.maxArmedCandles
        || a.minCorrectionAtr != b.minCorrectionAtr
        || a.model1 != b.model1 || a.model2 != b.model2 || a.model3 != b.model3 || a.model4 != b.model4
        || a.model5 != b.model5 || a.model7a != b.model7a || a.model7b != b.model7b || a.model8a != b.model8a
        || a.model8b != b.model8b || a.model9 != b.model9
        || a.model10 != b.model10 || a.conditions != b.conditions || a.modelOrder != b.modelOrder
        || a.validation != b.validation
        || a.strictImpulse != b.strictImpulse || a.fixedStop != b.fixedStop || a.fixedTarget != b.fixedTarget;
}

double TradingEngine::pipSize(const QString &symbol)
{
    if (symbol.startsWith(QLatin1String("XAU")) || symbol.startsWith(QLatin1String("PAXG")))
        return 0.1;     // gold: 100 pips = 10.00
    if (symbol == QLatin1String("NAS100") || symbol == QLatin1String("US30"))
        return 1.0;     // the indices: a pip is one index point
    if (symbol == QLatin1String("USOIL"))
        return 0.01;    // oil: one cent a barrel
    if (symbol.startsWith(QLatin1String("XAG")) || symbol.endsWith(QLatin1String("JPY")))
        return 0.01;    // silver, the yen pairs
    return 0.0001;      // EUR/USD and the other pairs
}

Sbt::Settings TradingEngine::sbtRules() const
{
    Sbt::Settings s = m_config->sbt();
    // Fixed exits on the forex markets (the markets the window offers); the
    // crypto markets only the test suite asks for have no pip: their models
    // keep their own levels.
    if (m_config->forex()) {
        const double pip = pipSize(m_config->symbol());
        s.fixedStop = m_config->sbtSlPips() * pip;
        s.fixedTarget = m_config->sbtTpPips() * pip;
    }
    return s;
}

void TradingEngine::handleSbt(const std::vector<Sbt::Event> &events)
{
    const QString name = symbolName() + QLatin1Char(' ') + m_config->interval();
    for (const Sbt::Event &e : events) {
        if (!e.live)
            continue; // history: shown, never acted on
        const Sbt::Setup &s = e.setup;
        const QString dir = s.direction == Sbt::Direction::Bullish ? tr("bullish") : tr("bearish");
        const QString id = qs(s.id);
        if (e.kind == "armed" && s.shiftedFrom > 0) {
            // Held back while another model had the structure (Model 4 for
            // Model 1; the model that traded it first for the others): that
            // model was stopped out, or invalidated, so this one carries on.
            log(QStringLiteral("signal"),
                (s.shiftedOnStop
                     ? tr("%1, %2 %3: SBT Model %4 was stopped out, so the structure carries on as SBT Model %9 at once. "
                          "Waiting for the retest of the %5 %6 – %7; target %8 (Level 3's body).")
                     : tr("%1, %2 %3: SBT Model %4 was invalidated, so the structure carries on as SBT Model %9. "
                          "Waiting for the retest of the %5 %6 – %7; target %8 (Level 3's body)."))
                    .arg(modelName(s), name, dir, qs(Sbt::modelLabel(s.shiftedFrom))).arg(zoneOf(s))
                    .arg(s.zoneBottom, 0, 'g', 8).arg(s.zoneTop, 0, 'g', 8).arg(Sbt::level3Target(s), 0, 'g', 8)
                    .arg(qs(Sbt::modelLabel(s.model))));
        } else if (e.kind == "armed") {
            log(QStringLiteral("signal"),
                tr("%1, %2 %3: Level 1 %4, Level 2 %5, BOS at %6. Waiting for the retest of the %7 %8 – %9.")
                    .arg(modelName(s), name, dir).arg(s.level1.price, 0, 'g', 8).arg(s.level2.price, 0, 'g', 8)
                    .arg(s.bos.price, 0, 'g', 8).arg(zoneOf(s)).arg(s.zoneBottom, 0, 'g', 8).arg(s.zoneTop, 0, 'g', 8));
            // Never sent to the AI on its own: the rules alone trade it, at
            // once. The team reviews a setup only when asked (Review setup now).
        } else if (e.kind == "wait") {
            // The shared validation stopped every model on this structure.
            log(QStringLiteral("info"), tr("%1 %2: break of structure, WAIT for every SBT model: %3.")
                                            .arg(name, dir, qs(s.note.rfind("WAIT: ", 0) == 0 ? s.note.substr(6) : s.note)));
        } else if (e.kind == "triggered") {
            log(QStringLiteral("signal"),
                tr("%1, %2 %3: the %4 was retested and the candle closed %5 it. Entry at the next "
                   "candle's open; target %6%7.")
                    .arg(modelName(s), name, dir, zoneOf(s), s.direction == Sbt::Direction::Bullish ? tr("above") : tr("below"))
                    .arg(s.target, 0, 'g', 8)
                    .arg(s.target == Sbt::level3Target(s) ? tr(" (Level 3's body)") : QString()));
        } else if (e.kind == "entered") {
            onSbtEntry(s);
        } else if (e.kind == "invalidated") {
            // Models 2 to 5 hand the structure to Model 1 when it can take
            // it; every other model is closed until the market makes a new one.
            m_pendingEntries.remove(id);
            const QString after = qs(Sbt::afterInvalidation(s));
            log(QStringLiteral("info"), tr("%1, %2 %3 setup invalidated: %4.%5")
                                            .arg(modelName(s), name, dir, qs(s.note),
                                                 after.isEmpty() ? QString() : QLatin1Char(' ') + after));
        } else if (e.kind == "skipped" || e.kind == "expired") {
            m_pendingEntries.remove(id);
            log(QStringLiteral("info"), tr("%1, %2 %3 setup %4: %5.")
                                            .arg(modelName(s), name, dir, e.kind == "skipped" ? tr("not taken") : tr("expired"),
                                                 qs(s.note)));
        } else if ((e.kind == "target" || e.kind == "stopped") && !s.historical) {
            log(QStringLiteral("info"),
                tr("%1, %2 %3 setup: %4.")
                    .arg(modelName(s), name, dir,
                         e.kind == "target" ? tr("the target was reached")
                         : s.handedTo > 0   ? tr("the stop was reached; the structure carries on as SBT Model %1")
                                                .arg(qs(Sbt::modelLabel(s.handedTo)))
                                            : tr("the stop was reached")));
        }
    }
}

void TradingEngine::onSbtEntry(const Sbt::Setup &s)
{
    const QString id = qs(s.id);
    if (m_traded.contains(id) || s.historical)
        return; // never twice for one setup
    // Only the strategy's own entry is a trade: in its candle, or just after
    // it (the previous read was in that candle, under a minute ago). An entry
    // whose candle closed before the market was read again is missed: a buy
    // now would be another trade at another price.
    const qint64 now = nowMs();
    const bool inTime = s.entryTime >= m_sbtForming
                        || (m_sbtLookedAt >= s.entryTime && now - m_sbtLookedAt <= kLateEntryMs);
    if (!inTime) {
        missedEntry(s);
        return;
    }
    // The setup the rules made is traded at once: no AI confirmation, no
    // confidence or reward/risk minimum (the AI team's view, when it has
    // one, is shown only).
    executeSbt(id);
}

// An entry the bot did not see in time: recorded, never traded late.
void TradingEngine::missedEntry(const Sbt::Setup &s)
{
    const QString id = qs(s.id);
    m_traded.insert(id);
    m_outcomes.insert(id, tr("Missed: its candle closed before the bot looked again, so it was not traded late."));
    const double price = m_candles.empty() ? 0.0 : m_candles.back().close;
    log(QStringLiteral("risk"),
        tr("%1 %2 on %3 %4: missed. The entry (%5) came in a candle that closed before the bot looked again. "
           "It is not traded late at %6: that would be another trade at another price. The bot reads the "
           "market only while the application runs.")
            .arg(modelName(s), s.direction == Sbt::Direction::Bullish ? tr("BUY") : tr("SELL"), symbolName(),
                 m_config->interval())
            .arg(s.entry, 0, 'g', 8).arg(price, 0, 'g', 8));
    save(); // handled setups survive a restart
    refreshSignal();
}

Signal TradingEngine::signalFor(const Sbt::Setup &s, bool rulesOnly) const
{
    Signal sig;
    const Review r = rulesOnly ? Review() : m_reviews.value(qs(s.id));
    const bool bull = s.direction == Sbt::Direction::Bullish;
    const bool signal = s.status == Sbt::Status::Triggered || s.status == Sbt::Status::Entered;
    sig.action = signal ? actionOf(s) : Action::Hold;
    sig.leaning = actionOf(s);
    // Before the retest the levels are the plan: entry at the zone, the stop
    // beyond it, the target at Level 3's body as it stands (not its wick).
    const double buffer = m_config->sbt().stopBufferAtr * m_sbt.atr();
    sig.stop = s.stop > 0 ? s.stop : Sbt::plannedStop(s, buffer);
    sig.takeProfit = s.target > 0 ? s.target : Sbt::level3Target(s);
    sig.entry = s.entry > 0 ? s.entry : s.retest.index >= 0 ? s.retest.price : (bull ? s.zoneTop : s.zoneBottom);
    // The fixed exits in pips: before the retest, measured from the planned entry.
    const Sbt::Settings &rules = m_sbt.settings();
    if (s.stop <= 0 && rules.fixedStop > 0)
        sig.stop = bull ? sig.entry - rules.fixedStop : sig.entry + rules.fixedStop;
    if (s.target <= 0 && rules.fixedTarget > 0)
        sig.takeProfit = bull ? sig.entry + rules.fixedTarget : sig.entry - rules.fixedTarget;
    sig.rewardRisk = rewardRisk(actionOf(s), sig.entry, sig.stop, sig.takeProfit);
    if (r.done) {
        // Counted against the setup's direction, whatever side the team's consensus took.
        sig.confidence = r.result.action == actionOf(s) ? r.result.confidence : 0;
        sig.voters = 0;
        sig.agreeing = sig.opposing = sig.holding = 0;
        for (const Verdict &v : r.result.verdicts) {
            if (!v.ok)
                continue;
            ++sig.voters;
            if (v.action == actionOf(s))
                ++sig.agreeing;
            else if (v.action == Action::Hold)
                ++sig.holding;
            else
                ++sig.opposing;
        }
        sig.verdicts = r.result.verdicts;
        sig.lead = r.result.lead;
        sig.reasoning = r.result.reasoning;
    } else {
        // The rules alone: the strategy itself is the one voter.
        sig.confidence = signal ? 100 : 0;
        sig.voters = 1;
        sig.agreeing = 1;
        sig.lead = "sbt";
    }
    if (sig.reasoning.empty()) {
        std::string pd;
        for (const Sbt::PdArray &a : s.confirmations)
            pd += std::string(pd.empty() ? "" : ", ") + Sbt::pdName(a.kind, a.bullish);
        const std::string zone = Sbt::zoneName(s);
        sig.reasoning = "SBT Model " + Sbt::modelLabel(s.model) + ", " + Sbt::directionName(s.direction)
            + ": 1-2-3 with a BOS beyond Level 1"
            + (s.model == 2 ? std::string(s.direction == Sbt::Direction::Bullish ? ", a demand candle" : ", a supply candle")
                                  + " whose body touches the area of 1, "
               : s.model == 3 ? std::string(", a fair value gap overlapping the area of 1, ")
               : s.model == 4 ? std::string(s.direction == Sbt::Direction::Bullish ? ", the last bearish candle before the BOS (the MCOB)"
                                                                               : ", the last bullish candle before the BOS (the MCOB)")
                                    + " with a fair value gap after it, "
               : s.model == 5 ? std::string(s.direction == Sbt::Direction::Bullish ? ", the last bearish candle on the area of 1 (the SCOB)"
                                                                               : ", the last bullish candle on the area of 1 (the SCOB)")
                                    + " with a fair value gap after it, "
               : s.model == 71 || s.model == 72
                   ? std::string(", the demand at the area of 2 tested before the BOS, ")
                         + (s.model == 71 ? (s.direction == Sbt::Direction::Bullish ? "a support above it" : "a resistance below it")
                                          : "an IDM order block above it")
                         + " to induce early entries, broken, "
               : s.model == 81 || s.model == 82
                   ? std::string(", no PD array on the area of 1, ")
                         + (s.model == 81 ? (s.direction == Sbt::Direction::Bullish ? "a support above it" : "a resistance below it")
                                          : "an IDM order block above it")
                         + " to induce early entries, broken, "
               : s.model == 9 ? std::string(", no PD array on the area of 1 and no inducement, the previous PD array tested and a close in the area of 1, ")
               : s.model == 10 ? std::string(", a PD array tested at the area of 2 and no inducement, ")
                                     + (s.retest.index >= 0 ? (s.pdTouched ? "the previous PD array tested" : "the mitigation swept")
                                        : s.mitigation <= 0 ? "the previous PD array tested"
                                        : s.gapTop > s.gapBottom ? "the previous PD array tested or the mitigation swept"
                                                                 : "the mitigation swept")
                                     + " and a close in the area of 2, "
                              : std::string(", "))
            + (s.retest.index >= 0 ? "the " + zone + " retested" : "waiting for the retest of the " + zone)
            + (pd.empty() ? std::string() : "; PD arrays: " + pd) + ".";
    }
    switch (s.status) {
    case Sbt::Status::Armed:
        sig.note = "Setup armed: waiting for the retest of the " + std::string(Sbt::zoneName(s)) + "."
            + (s.shiftedFrom > 0 ? " SBT Model " + Sbt::modelLabel(s.shiftedFrom)
                                       + (s.shiftedOnStop ? " was stopped out: the structure carries on as SBT Model "
                                                          : " was invalidated: the structure carries on as SBT Model ")
                                       + Sbt::modelLabel(s.model) + "."
                                 : std::string());
        break;
    case Sbt::Status::Triggered: sig.note = "Retest confirmed: entry at the next candle's open."; break;
    case Sbt::Status::Entered: break;
    case Sbt::Status::Target: sig.note = "The target was reached."; break;
    case Sbt::Status::Stopped: sig.note = "The stop was reached."; break;
    default: sig.note = s.note; break;
    }
    return sig;
}

// The risk rules for a trade of the strategy: no confidence, agreement or
// reward/risk minimum, no stop-distance limits and no cooldown after a loss;
// what still applies is what an order needs (a direction, a stop and target
// on the right sides, a size) and the account's own limits (one position
// per market, the number of open positions, the daily loss limit and the
// drawdown halt, all on the Risk page).
RiskSettings TradingEngine::sbtRisk() const
{
    RiskSettings r = m_config->risk();
    r.minConfidence = 0;
    r.minAgreeing = 0;
    r.minRewardRisk = 0;
    r.minStopPct = 0;
    r.maxStopPct = 1e9;
    r.cooldownMinutes = 0;
    return r;
}

void TradingEngine::executeSbt(const QString &id)
{
    const Sbt::Setup *found = sbtSetup(id);
    if (!found || m_traded.contains(id))
        return;
    const Sbt::Setup s = *found;
    m_traded.insert(id);
    if (s.status != Sbt::Status::Entered) {
        m_outcomes.insert(id, tr("Not traded: the setup is %1 by now.").arg(QLatin1String(Sbt::statusName(s.status))));
        log(QStringLiteral("risk"), m_outcomes.value(id));
        refreshSignal();
        return;
    }
    const qint64 now = nowMs();
    const RiskSettings risk = sbtRisk();
    m_analysisSymbol = m_config->symbol();
    m_analysisInterval = m_config->interval();
    // The strategy decides alone, whatever a review said.
    Signal signal = signalFor(s, true);
    // The order is filled at the price now: at the open when it goes in at once.
    const double price = m_candles.back().close;
    signal.entry = price;
    signal.rewardRisk = rewardRisk(signal.action, signal.entry, signal.stop, signal.takeProfit);
    QString outcome;
    bool traded = false;
    // An open position the other way is closed, but only for a trade the
    // rules allow: the check is made as if it were already closed.
    const Position *opposite = m_account.positionOn(m_analysisSymbol.toStdString());
    if (opposite && opposite->isLong == (signal.action == Action::Buy))
        opposite = nullptr;
    AccountView view = accountView(m_analysisSymbol, now);
    if (opposite) {
        view.positionOnSymbol = false;
        view.openPositions = std::max(0, view.openPositions - 1);
    }
    RiskDecision decision = evaluate(signal, view, risk, now);
    if (decision.allowed && opposite && m_config->autoTrade()) {
        Trade closed;
        if (m_account.close(opposite->id, price, now, "signal_flip", &closed)) {
            recordClosed({closed});
            afterAccountChange(true);
        }
        decision = evaluate(signal, accountView(m_analysisSymbol, now), risk, now);
    }
    log(QStringLiteral("signal"),
        tr("%1 %2 on %3 %4: entry %5, stop %6, target %7, reward/risk %8.")
            .arg(modelName(s), signal.action == Action::Buy ? tr("BUY") : tr("SELL"), symbolName(), m_analysisInterval)
            .arg(signal.entry, 0, 'g', 8).arg(signal.stop, 0, 'g', 8).arg(signal.takeProfit, 0, 'g', 8)
            .arg(signal.rewardRisk, 0, 'f', 2));
    if (!decision.allowed) {
        outcome = tr("Not traded. %1").arg(qs(decision.reason));
        log(QStringLiteral("risk"), outcome);
    } else if (m_config->autoTrade()) {
        // The trade remembers its model: the chart labels it BUY 1, SELL 2, ….
        Signal placed = signal;
        placed.reasoning = "[SBT Model " + Sbt::modelLabel(s.model) + "] " + signal.reasoning;
        const QString error = execute(placed, decision, &s);
        traded = error.isEmpty();
        outcome = traded ? tr("Placed on the paper account.") : tr("Not placed: %1").arg(error);
        if (traded)
            decision = evaluate(signal, accountView(m_analysisSymbol, now), risk, now);
    } else {
        outcome = tr("Passes the risk rules. Auto trade is off, so nothing was placed.");
        m_traded.remove(id); // it can still be placed by hand, once
    }
    m_lastSignal = signal;
    m_lastDecision = decision;
    m_lastDecisionFor = id;
    m_lastSignalAt = now;
    m_outcomes.insert(id, outcome);
    if (traded)
        m_placed.insert(id);
    save(); // handled setups survive a restart
    refreshSignal();
}

QVariantMap TradingEngine::setupMap(const Sbt::Setup &s) const
{
    const auto point = [](const Sbt::Point &p) {
        return p.index < 0 && p.time == 0 ? QVariantMap()
                                          : QVariantMap{{QStringLiteral("price"), p.price}, {QStringLiteral("time"), double(p.time)}};
    };
    QVariantList pd;
    for (const Sbt::PdArray &a : s.confirmations)
        pd.append(QVariantMap{{QStringLiteral("kind"), QLatin1String(Sbt::pdName(a.kind, a.bullish))},
                              {QStringLiteral("top"), a.top}, {QStringLiteral("bottom"), a.bottom},
                              {QStringLiteral("time"), double(a.time)}});
    const QString id = qs(s.id);
    const Review r = m_reviews.value(id);
    QVariantMap review{{QStringLiteral("running"), r.running}, {QStringLiteral("done"), r.done},
                       {QStringLiteral("confirmed"), r.confirmed}};
    if (r.done) {
        const Signal counted = signalFor(s);
        review.insert(QStringLiteral("agreeing"), counted.agreeing);
        review.insert(QStringLiteral("voters"), counted.voters);
        review.insert(QStringLiteral("confidence"), r.result.action == actionOf(s) ? r.result.confidence : 0.0);
        review.insert(QStringLiteral("time"), double(r.time));
    }
    return {
        {QStringLiteral("id"), id},
        {QStringLiteral("model"), s.model},
        {QStringLiteral("modelName"), modelName(s)},
        {QStringLiteral("zoneName"), zoneOf(s)},
        {QStringLiteral("label"), qs(Sbt::modelLabel(s.model))},
        {QStringLiteral("inducement"), s.induced ? QVariantMap{{QStringLiteral("time"), double(s.inducement.time)},
                                                               {QStringLiteral("price"), s.inducement.price},
                                                               {QStringLiteral("top"), s.inducementTop},
                                                               {QStringLiteral("bottom"), s.inducementBottom},
                                                               {QStringLiteral("orderBlock"), s.inducedByOb}} : QVariantMap()},
        {QStringLiteral("gap"), (s.model >= 3 && s.model <= 5) || s.model == 9 || s.model == 10 ? QVariantMap{{QStringLiteral("time"), double(s.gapTime)},
                                                            {QStringLiteral("top"), s.gapTop},
                                                            {QStringLiteral("bottom"), s.gapBottom}} : QVariantMap()},
        {QStringLiteral("demand"), s.model == 2 || s.model == 4 || s.model == 5 ? QVariantMap{{QStringLiteral("time"), double(s.demand.time)},
                                                               {QStringLiteral("low"), s.demandLow},
                                                               {QStringLiteral("high"), s.demandHigh}} : QVariantMap()},
        {QStringLiteral("direction"), QLatin1String(Sbt::directionName(s.direction))},
        {QStringLiteral("status"), QLatin1String(Sbt::statusName(s.status))},
        {QStringLiteral("note"), qs(s.note)},
        {QStringLiteral("shiftedFrom"), s.shiftedFrom > 0 ? qs(Sbt::modelLabel(s.shiftedFrom)) : QString()},
        {QStringLiteral("shiftedOnStop"), s.shiftedFrom > 0 && s.shiftedOnStop},
        {QStringLiteral("level1"), point(s.level1)},
        {QStringLiteral("level2"), point(s.level2)},
        {QStringLiteral("bos"), point(s.bos)},
        {QStringLiteral("level3"), point(s.level3)},
        {QStringLiteral("level3Body"), Sbt::level3Target(s)},
        {QStringLiteral("level3Confirmed"), s.level3Confirmed},
        {QStringLiteral("zone"), QVariantMap{{QStringLiteral("top"), s.zoneTop}, {QStringLiteral("bottom"), s.zoneBottom},
                                             {QStringLiteral("time"), double(s.zoneTime)}}},
        {QStringLiteral("retest"), point(s.retest)},
        {QStringLiteral("intrabar"), s.intrabar},
        {QStringLiteral("entry"), s.entry},
        {QStringLiteral("entryTime"), double(s.entryTime)},
        {QStringLiteral("stop"), s.stop},
        {QStringLiteral("target"), s.target > 0 ? s.target : Sbt::level3Target(s)},
        {QStringLiteral("rewardRisk"), s.rewardRisk},
        {QStringLiteral("historical"), s.historical},
        {QStringLiteral("confirmations"), pd},
        {QStringLiteral("review"), review},
        {QStringLiteral("traded"), m_placed.contains(id)},
        {QStringLiteral("pending"), m_pendingEntries.contains(id)},
        {QStringLiteral("outcome"), m_outcomes.value(id)},
        {QStringLiteral("updated"), double(s.updated)},
    };
}

QJsonObject TradingEngine::setupJson(const Sbt::Setup &s) const
{
    QJsonObject o = QJsonObject::fromVariantMap(setupMap(s));
    // What the models need, not the desk's bookkeeping.
    for (const char *key : {"review", "traded", "pending", "outcome", "historical", "updated", "id", "intrabar"})
        o.remove(QLatin1String(key));
    o.insert(QStringLiteral("strategy"), modelName(s));
    o.insert(QStringLiteral("atr"), m_sbt.atr());
    if (s.stop <= 0) {
        const Signal planned = signalFor(s);
        o.insert(QStringLiteral("planned_stop"), planned.stop);
        o.insert(QStringLiteral("planned_entry"), planned.entry);
    }
    return o;
}

QVariantMap TradingEngine::sbt() const
{
    QVariantList setups;
    const std::vector<Sbt::Setup> &all = m_sbt.setups();
    for (auto it = all.rbegin(); it != all.rend() && setups.size() < 10; ++it)
        setups.append(setupMap(*it));
    QVariantList arrays;
    for (const Sbt::PdArray &a : m_sbt.pdArrays()) {
        if (a.broken || (a.kind == Sbt::PdKind::FairValueGap && a.filled))
            continue;
        arrays.append(QVariantMap{{QStringLiteral("kind"), QLatin1String(Sbt::pdName(a.kind, a.bullish))},
                                  {QStringLiteral("bullish"), a.bullish}, {QStringLiteral("top"), a.top},
                                  {QStringLiteral("bottom"), a.bottom}, {QStringLiteral("time"), double(a.time)},
                                  {QStringLiteral("touched"), a.touched}});
    }
    const auto candidate = [this](Sbt::Direction d) {
        const Sbt::Point p = m_sbt.candidate(d);
        return p.index < 0 ? QVariantMap()
                           : QVariantMap{{QStringLiteral("price"), p.price}, {QStringLiteral("time"), double(p.time)}};
    };
    const Sbt::Setup *current = currentSetup();
    // The shared validation of the newest structure, as every model received it.
    const Sbt::Validation &check = m_sbt.validation();
    const QVariantMap validation{
        {QStringLiteral("enabled"), m_sbt.settings().validation},
        {QStringLiteral("time"), double(check.time)},
        {QStringLiteral("direction"), QLatin1String(Sbt::directionName(check.direction))},
        {QStringLiteral("passed"), check.passed},
        {QStringLiteral("pattern"), check.pattern},
        {QStringLiteral("trend"), check.trend},
        {QStringLiteral("previousLevel2"), check.previousLevel2},
        {QStringLiteral("momentumShift"), check.momentumShift},
        {QStringLiteral("msHigh"), check.msHigh},
        {QStringLiteral("msLow"), check.msLow},
        {QStringLiteral("strictImpulse"), m_sbt.settings().strictImpulse},
        {QStringLiteral("reason"), qs(check.reason)}};
    return {
        {QStringLiteral("strategy"), QStringLiteral("SBT Models 1–5, 7A, 7B, 8A, 8B, 9 and 10")},
        {QStringLiteral("validation"), validation},
        {QStringLiteral("market"), m_sbtKey},
        {QStringLiteral("candles"), m_sbt.closedCount()},
        {QStringLiteral("atr"), m_sbt.atr()},
        {QStringLiteral("current"), current ? setupMap(*current) : QVariantMap()},
        {QStringLiteral("setups"), setups},
        {QStringLiteral("pdArrays"), arrays},
        {QStringLiteral("watching"), QVariantMap{{QStringLiteral("bullish"), candidate(Sbt::Direction::Bullish)},
                                                 {QStringLiteral("bearish"), candidate(Sbt::Direction::Bearish)}}},
        {QStringLiteral("aiAvailable"), aiAvailable()},
    };
}

QVariantMap TradingEngine::sbtSettings() const
{
    const Sbt::Settings s = m_config->sbt();
    return {{QStringLiteral("require_pd_array"), s.requirePdArray},
            {QStringLiteral("touch_entry"), s.touchEntry},
            {QStringLiteral("zone"), s.zoneBody ? QStringLiteral("body") : QStringLiteral("wick")},
            {QStringLiteral("swing_strength"), s.swingStrength},
            {QStringLiteral("stop_buffer_atr"), s.stopBufferAtr},
            {QStringLiteral("pd_distance_atr"), s.pdDistanceAtr},
            {QStringLiteral("min_correction_atr"), s.minCorrectionAtr},
            {QStringLiteral("max_wait_candles"), s.maxArmedCandles},
            {QStringLiteral("model1"), s.model1},
            {QStringLiteral("model2"), s.model2},
            {QStringLiteral("model3"), s.model3},
            {QStringLiteral("model4"), s.model4},
            {QStringLiteral("model5"), s.model5},
            {QStringLiteral("model7a"), s.model7a},
            {QStringLiteral("model7b"), s.model7b},
            {QStringLiteral("model8a"), s.model8a},
            {QStringLiteral("model8b"), s.model8b},
            {QStringLiteral("model9"), s.model9},
            {QStringLiteral("model10"), s.model10},
            {QStringLiteral("conditions"), s.conditions},
            {QStringLiteral("model_order"), s.modelOrder},
            {QStringLiteral("validation"), s.validation},
            {QStringLiteral("strict_impulse"), s.strictImpulse},
            {QStringLiteral("sl_pips"), m_config->sbtSlPips()},
            {QStringLiteral("tp_pips"), m_config->sbtTpPips()},
            // Pips apply on the forex markets; this is one pip of the market on the chart.
            {QStringLiteral("pips"), m_config->forex()},
            {QStringLiteral("pip"), m_config->forex() ? pipSize(m_config->symbol()) : 0.0}};
}

bool TradingEngine::setSbtSetting(const QString &name, const QVariant &value)
{
    if (!m_config->setSbt(name, value))
        return false;
    // The detection rules changed: the history is read again with them.
    m_sbtKey.clear();
    feedSbt();
    refreshSignal();
    return true;
}

// The signal panel's data: the current SBT setup, the AI team's review of it,
// and the risk rules applied to it.
void TradingEngine::refreshSignal()
{
    const QVariantMap before = m_signal;
    const qint64 now = nowMs();
    const Sbt::Setup *s = currentSetup();
    QVariantMap map;
    if (!s) {
        Signal none;
        none.note = "No SBT setup yet: watching for a 1-2-3 with a break of structure.";
        map = signalMap(none, RiskDecision());
        map.insert(QStringLiteral("state"), m_sbtKey.isEmpty() ? QStringLiteral("none") : QStringLiteral("ready"));
    } else {
        const Signal sig = signalFor(*s);
        const QString id = qs(s->id);
        // The trade is decided by the rules alone (signalFor(…, true)) under
        // the strategy's risk rules; the team's view, if any, is shown.
        const RiskDecision decision = m_lastDecisionFor == id
            ? m_lastDecision
            : evaluate(signalFor(*s, true), accountView(m_config->symbol(), now), sbtRisk(), now);
        // Shown: the setup with the team's view (it may come after the
        // trade), and once traded, the order's own entry and levels.
        Signal shown = sig;
        if (m_lastDecisionFor == id) {
            shown.entry = m_lastSignal.entry;
            shown.stop = m_lastSignal.stop;
            shown.takeProfit = m_lastSignal.takeProfit;
            shown.rewardRisk = m_lastSignal.rewardRisk;
        }
        map = signalMap(shown, decision);
        map.insert(QStringLiteral("state"), QStringLiteral("ready"));
        map.insert(QStringLiteral("sbt"), setupMap(*s));
        const bool placed = m_placed.contains(id);
        map.insert(QStringLiteral("traded"), placed);
        map.insert(QStringLiteral("outcome"), m_outcomes.value(id));
        map.insert(QStringLiteral("placeable"), s->status == Sbt::Status::Entered && !placed && !m_traded.contains(id)
                                                    && m_lastDecisionFor == id && decision.allowed);
    }
    map.insert(QStringLiteral("strategy"), s ? modelName(*s) : QStringLiteral("SBT"));
    map.insert(QStringLiteral("time"), double(m_lastSignalAt > 0 ? m_lastSignalAt : now));
    map.insert(QStringLiteral("symbol"), m_config->symbol());
    map.insert(QStringLiteral("symbolName"), symbolName());
    map.insert(QStringLiteral("interval"), m_config->interval());
    if (m_analyzing) {
        map.insert(QStringLiteral("state"), QStringLiteral("analyzing"));
        for (const char *key : {"stage", "provisional"}) {
            if (before.contains(QLatin1String(key)))
                map.insert(QLatin1String(key), before.value(QLatin1String(key)));
        }
    }
    m_signal = map;
    m_sbtShown = sbtSignature();
    Q_EMIT signalChanged();
}

// ---- the paper account's trades on the chart -------------------------------------
// The strategy is not run over the price history to show past entries: only
// the trades made on live prices are listed (the bot is tested on live data).

void TradingEngine::updateSbtHistory()
{
    // Told only when what it shows changed.
    QString shown = m_config->symbol() + QLatin1Char(':') + m_config->interval();
    const std::string symbol = m_config->symbol().toStdString();
    for (const Trade &t : m_account.trades()) {
        if (t.symbol == symbol)
            shown += QLatin1Char('|') + QString::number(t.id);
    }
    for (const Position &p : m_account.positions()) {
        if (p.symbol == symbol)
            shown += QLatin1Char('#') + QString::number(p.id);
    }
    if (shown != m_sbtHistoryShown) {
        m_sbtHistoryShown = shown;
        m_sbtHistoryDirty = true;
        Q_EMIT sbtHistoryChanged();
    }
}

QVariantMap TradingEngine::sbtHistory() const
{
    if (!m_sbtHistoryDirty)
        return m_sbtHistoryCache;
    m_sbtHistoryCache = buildSbtHistory();
    m_sbtHistoryDirty = false;
    return m_sbtHistoryCache;
}

QVariantMap TradingEngine::buildSbtHistory() const
{
    // The paper account's own trades on this market: closed, and the open one.
    QVariantList trades;
    const std::string symbol = m_config->symbol().toStdString();
    for (const Trade &t : m_account.trades()) {
        if (t.symbol != symbol)
            continue;
        trades.append(QVariantMap{{QStringLiteral("side"), t.isLong ? QStringLiteral("buy") : QStringLiteral("sell")},
                                  {QStringLiteral("entry"), t.entry}, {QStringLiteral("entryTime"), double(t.openedAt)},
                                  {QStringLiteral("stop"), t.stop}, {QStringLiteral("target"), t.takeProfit},
                                  {QStringLiteral("exit"), t.exit}, {QStringLiteral("exitTime"), double(t.closedAt)},
                                  {QStringLiteral("pnl"), t.pnl}, {QStringLiteral("reason"), qs(t.reason)},
                                  {QStringLiteral("model"), modelOfTrade(t.reasoning)},
                                  {QStringLiteral("id"), qlonglong(t.id)},
                                  {QStringLiteral("open"), false}});
    }
    for (const Position &p : m_account.positions()) {
        if (p.symbol != symbol)
            continue;
        trades.append(QVariantMap{{QStringLiteral("side"), p.isLong ? QStringLiteral("buy") : QStringLiteral("sell")},
                                  {QStringLiteral("entry"), p.entry}, {QStringLiteral("entryTime"), double(p.openedAt)},
                                  {QStringLiteral("stop"), p.stop}, {QStringLiteral("target"), p.takeProfit},
                                  {QStringLiteral("model"), modelOfTrade(p.reasoning)},
                                  {QStringLiteral("id"), qlonglong(p.id)},
                                  {QStringLiteral("open"), true}});
    }
    return {{QStringLiteral("market"), m_config->symbol() + QLatin1Char(':') + m_config->interval()},
            {QStringLiteral("trades"), trades}};
}
