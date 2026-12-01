// SPDX-License-Identifier: GPL-3.0-or-later
// The trade report: every trade as a CSV file, and the full story of one
// trade (where it came from, the timeframe, each point it went through, with
// times) for the detail view.
#include "tradingengine.h"

#include "tradingconfig.h"

#include <QDateTime>
#include <QDir>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QSaveFile>
#include <QStandardPaths>
#include <QUrl>

#include <algorithm>
#include <cmath>

using namespace Trading;

namespace {

QString qs(const std::string &s)
{
    return QString::fromStdString(s);
}

// Local time with its offset ("2026-12-01T21:05:00+05:00"); empty for none.
QString when(qint64 ms)
{
    if (ms <= 0)
        return {};
    const QDateTime local = QDateTime::fromMSecsSinceEpoch(ms);
    return local.toOffsetFromUtc(local.offsetFromUtc()).toString(Qt::ISODate);
}

// "7A" from a trade's reasoning "[SBT Model 7A] …"; empty when it has none.
QString modelOfReasoning(const std::string &reasoning)
{
    static const std::string tag = "[SBT Model ";
    const size_t end = reasoning.find(']');
    if (reasoning.rfind(tag, 0) != 0 || end == std::string::npos || end <= tag.size())
        return {};
    return qs(reasoning.substr(tag.size(), end - tag.size()));
}

QString number(double v, int decimals = -1)
{
    if (!std::isfinite(v) || v == 0)
        return {};
    return decimals < 0 ? QString::number(v, 'g', 12) : QString::number(v, 'f', decimals);
}

QString csvField(QString s)
{
    // Spreadsheets run a cell that starts with = + - @ as a formula: text
    // (the reasoning, a symbol) never does.
    if (!s.isEmpty() && QStringLiteral("=+-@").contains(s.front()) && !s.front().isDigit()) {
        bool numeric = false;
        s.toDouble(&numeric);
        if (!numeric)
            s.prepend(QLatin1Char('\''));
    }
    if (s.contains(QLatin1Char(',')) || s.contains(QLatin1Char('"')) || s.contains(QLatin1Char('\n'))
        || s.contains(QLatin1Char('\r'))) {
        s.replace(QLatin1Char('"'), QStringLiteral("\"\""));
        s = QLatin1Char('"') + s + QLatin1Char('"');
    }
    return s;
}

struct Point
{
    double price = 0;
    qint64 time = 0;
};

Point pointOf(const QJsonObject &setup, const char *key)
{
    const QJsonObject o = setup.value(QLatin1String(key)).toObject();
    return {o.value(QLatin1String("price")).toDouble(), qint64(o.value(QLatin1String("time")).toDouble())};
}

Point pointOf(const Sbt::Point &p)
{
    return p.index < 0 && p.time == 0 ? Point() : Point{p.price, p.time};
}

// One trade, open or closed, as the report reads it.
struct Story
{
    QString source = QStringLiteral("paper");
    qint64 id = 0;
    QString symbol;
    QString name;
    QString interval;
    QString model;              // "7A"; empty: not from the strategy
    bool isLong = true;
    bool open = false;
    QString status;             // open | closed | target | stop
    double quantity = 0;
    double entry = 0;
    double exit = 0;            // or the price now while open
    double stop = 0;
    double target = 0;
    qint64 openedAt = 0;
    qint64 closedAt = 0;
    double fees = 0;
    double pnl = 0;
    double pnlPct = 0;
    double r = 0;
    bool hasR = false;
    QString reason;
    double high = 0;
    double low = 0;
    qint64 highAt = 0;
    qint64 lowAt = 0;
    QString lead;
    double confidence = 0;
    QString reasoning;
    // What the strategy saw.
    QString direction;
    Point level1, level2, bos, level3, retest, inducement;
    double zoneTop = 0, zoneBottom = 0;
    qint64 zoneTime = 0;
    QString zoneName;
    Point gap;                  // its time and top (bottom below)
    double gapBottom = 0;
    Point demand;               // its time and high (low below)
    double demandLow = 0;
    int pattern = 0;
    QStringList pdArrays;
    qint64 signalTime = 0;
    qint64 setupCandle = 0;     // the open time of the candle the order went in on
};

void readSetup(Story &s, const std::string &text)
{
    const QJsonObject o = QJsonDocument::fromJson(QByteArray::fromStdString(text)).object();
    if (o.isEmpty())
        return;
    s.direction = o.value(QLatin1String("direction")).toString();
    s.level1 = pointOf(o, "level1");
    s.level2 = pointOf(o, "level2");
    s.bos = pointOf(o, "bos");
    s.level3 = pointOf(o, "level3");
    s.retest = pointOf(o, "retest");
    const QJsonObject zone = o.value(QLatin1String("zone")).toObject();
    s.zoneTop = zone.value(QLatin1String("top")).toDouble();
    s.zoneBottom = zone.value(QLatin1String("bottom")).toDouble();
    s.zoneTime = qint64(zone.value(QLatin1String("time")).toDouble());
    s.zoneName = o.value(QLatin1String("zoneName")).toString();
    const QJsonObject gap = o.value(QLatin1String("gap")).toObject();
    s.gap = {gap.value(QLatin1String("top")).toDouble(), qint64(gap.value(QLatin1String("time")).toDouble())};
    s.gapBottom = gap.value(QLatin1String("bottom")).toDouble();
    const QJsonObject demand = o.value(QLatin1String("demand")).toObject();
    s.demand = {demand.value(QLatin1String("high")).toDouble(), qint64(demand.value(QLatin1String("time")).toDouble())};
    s.demandLow = demand.value(QLatin1String("low")).toDouble();
    const QJsonObject inducement = o.value(QLatin1String("inducement")).toObject();
    s.inducement = {inducement.value(QLatin1String("price")).toDouble(),
                    qint64(inducement.value(QLatin1String("time")).toDouble())};
    s.pattern = o.value(QLatin1String("pattern")).toInt();
    const QJsonArray pd = o.value(QLatin1String("confirmations")).toArray();
    for (const QJsonValue &v : pd)
        s.pdArrays.append(v.toObject().value(QLatin1String("kind")).toString());
    s.signalTime = qint64(o.value(QLatin1String("signalTime")).toDouble());
    s.setupCandle = qint64(o.value(QLatin1String("candleTime")).toDouble());
    if (s.model.isEmpty())
        s.model = o.value(QLatin1String("label")).toString();
}

void finish(Story &s)
{
    const double risk = std::abs(s.entry - s.stop);
    if (!s.hasR && s.stop > 0 && risk > 0 && s.exit > 0) {
        s.r = (s.isLong ? s.exit - s.entry : s.entry - s.exit) / risk;
        s.hasR = true;
    }
}

Story storyOf(const Trade &t, const QString &name)
{
    Story s;
    s.id = t.id;
    s.symbol = qs(t.symbol);
    s.name = name;
    s.interval = qs(t.interval);
    s.model = modelOfReasoning(t.reasoning);
    s.isLong = t.isLong;
    s.status = QStringLiteral("closed");
    s.quantity = t.quantity;
    s.entry = t.entry;
    s.exit = t.exit;
    s.stop = t.stop;
    s.target = t.takeProfit;
    s.openedAt = t.openedAt;
    s.closedAt = t.closedAt;
    s.fees = t.fees;
    s.pnl = t.pnl;
    s.pnlPct = t.pnlPct;
    s.reason = qs(t.reason);
    s.high = t.high;
    s.low = t.low;
    s.highAt = t.highAt;
    s.lowAt = t.lowAt;
    s.lead = qs(t.lead);
    s.confidence = t.confidence;
    s.reasoning = qs(t.reasoning);
    readSetup(s, t.setup);
    finish(s);
    return s;
}

Story storyOf(const Position &p, const QString &name)
{
    Story s;
    s.id = p.id;
    s.symbol = qs(p.symbol);
    s.name = name;
    s.interval = qs(p.interval);
    s.model = modelOfReasoning(p.reasoning);
    s.isLong = p.isLong;
    s.open = true;
    s.status = QStringLiteral("open");
    s.quantity = p.quantity;
    s.entry = p.entry;
    s.exit = p.lastPrice > 0 ? p.lastPrice : p.entry;
    s.stop = p.stop;
    s.target = p.takeProfit;
    s.openedAt = p.openedAt;
    s.fees = p.openFee;
    s.pnl = moveValue(p.inverse, p.entry, s.exit, p.quantity) * (p.isLong ? 1 : -1);
    const double value = notionalOf(p.inverse, p.entry, p.quantity);
    s.pnlPct = value > 0 ? s.pnl / value * 100.0 : 0;
    s.high = p.high;
    s.low = p.low;
    s.highAt = p.highAt;
    s.lowAt = p.lowAt;
    s.lead = qs(p.lead);
    s.confidence = p.confidence;
    s.reasoning = qs(p.reasoning);
    readSetup(s, p.setup);
    finish(s);
    return s;
}

// A past entry of the strategy on the chart that is open (its own history,
// not a paper trade).
Story storyOf(const Sbt::Setup &x, const QString &symbol, const QString &name, const QString &interval, double price)
{
    Story s;
    s.source = QStringLiteral("strategy history");
    s.symbol = symbol;
    s.name = name;
    s.interval = interval;
    s.model = qs(Sbt::modelLabel(x.model));
    s.isLong = x.direction == Sbt::Direction::Bullish;
    s.direction = QLatin1String(Sbt::directionName(x.direction));
    s.entry = x.entry;
    s.stop = x.stop;
    s.target = x.target > 0 ? x.target : x.level3.price;
    s.openedAt = x.entryTime;
    if (x.status == Sbt::Status::Target) {
        s.status = QStringLiteral("target");
        s.exit = s.target;
        s.closedAt = x.outcomeTime;
        s.reason = QStringLiteral("take_profit");
    } else if (x.status == Sbt::Status::Stopped) {
        s.status = QStringLiteral("stop");
        s.exit = s.stop;
        s.closedAt = x.outcomeTime;
        s.reason = QStringLiteral("stop_loss");
    } else {
        s.status = QStringLiteral("open");
        s.open = true;
        s.exit = price;
    }
    s.level1 = pointOf(x.level1);
    s.level2 = pointOf(x.level2);
    s.bos = pointOf(x.bos);
    s.level3 = pointOf(x.level3);
    s.retest = pointOf(x.retest);
    s.zoneTop = x.zoneTop;
    s.zoneBottom = x.zoneBottom;
    s.zoneTime = x.zoneTime;
    s.zoneName = QString::fromLatin1(Sbt::zoneName(x));
    if (x.gapTime > 0) {
        s.gap = {x.gapTop, x.gapTime};
        s.gapBottom = x.gapBottom;
    }
    if (x.demand.time > 0) {
        s.demand = {x.demandHigh, x.demand.time};
        s.demandLow = x.demandLow;
    }
    if (x.induced)
        s.inducement = pointOf(x.inducement);
    for (const Sbt::PdArray &a : x.confirmations)
        s.pdArrays.append(QLatin1String(Sbt::pdName(a.kind, a.bullish)));
    finish(s);
    return s;
}

QString closeReasonText(const QString &reason)
{
    if (reason == QLatin1String("take_profit"))
        return QStringLiteral("target reached");
    if (reason == QLatin1String("stop_loss"))
        return QStringLiteral("stop reached");
    if (reason == QLatin1String("manual"))
        return QStringLiteral("closed by hand");
    if (reason == QLatin1String("signal_flip"))
        return QStringLiteral("closed for a trade the other way");
    if (reason == QLatin1String("risk_halt"))
        return QStringLiteral("closed by the risk halt");
    return reason;
}

// The points the trade went through, oldest first.
QVariantList eventsOf(const Story &s)
{
    struct Event
    {
        qint64 time;
        int order;
        QVariantMap map;
    };
    std::vector<Event> list;
    const auto add = [&list](qint64 time, int order, const QString &kind, const QString &title, double price,
                             const QString &detail) {
        if (time <= 0)
            return;
        list.push_back({time, order, QVariantMap{{QStringLiteral("time"), double(time)}, {QStringLiteral("kind"), kind},
                                                 {QStringLiteral("title"), title}, {QStringLiteral("price"), price},
                                                 {QStringLiteral("detail"), detail}}});
    };
    const bool bull = s.isLong;
    add(s.level1.time, 1, QStringLiteral("level1"), QStringLiteral("Level 1"), s.level1.price,
        bull ? QStringLiteral("The external high the structure had to break")
             : QStringLiteral("The external low the structure had to break"));
    add(s.level2.time, 2, QStringLiteral("level2"), QStringLiteral("Level 2"), s.level2.price,
        (bull ? QStringLiteral("The pullback's low") : QStringLiteral("The pullback's high"))
            + (s.pattern > 0 ? QStringLiteral(", impulse-correction pattern %1").arg(s.pattern) : QString()));
    if (s.zoneTime > 0 && (s.zoneTop > 0 || s.zoneBottom > 0))
        add(s.zoneTime, 3, QStringLiteral("zone"),
            s.zoneName.isEmpty() ? QStringLiteral("Zone") : s.zoneName.left(1).toUpper() + s.zoneName.mid(1),
            bull ? s.zoneTop : s.zoneBottom,
            QStringLiteral("From %1 to %2").arg(number(s.zoneBottom), number(s.zoneTop)));
    add(s.demand.time, 4, QStringLiteral("demand"),
        s.model == QLatin1String("4") ? QStringLiteral("MCOB") : s.model == QLatin1String("5") ? QStringLiteral("SCOB")
                                       : bull ? QStringLiteral("Demand candle") : QStringLiteral("Supply candle"),
        s.demand.price, QStringLiteral("From %1 to %2").arg(number(s.demandLow), number(s.demand.price)));
    add(s.bos.time, 5, QStringLiteral("bos"), QStringLiteral("Break of structure"), s.bos.price,
        bull ? QStringLiteral("A candle closed above Level 1") : QStringLiteral("A candle closed below Level 1"));
    add(s.gap.time, 6, QStringLiteral("gap"),
        s.model == QLatin1String("9") || s.model == QLatin1String("10") ? QStringLiteral("Next PD array")
                                                                          : QStringLiteral("Fair value gap"),
        s.gap.price, QStringLiteral("From %1 to %2").arg(number(s.gapBottom), number(s.gap.price)));
    add(s.level3.time, 7, QStringLiteral("level3"), QStringLiteral("Level 3"), s.level3.price,
        QStringLiteral("The target"));
    add(s.inducement.time, 8, QStringLiteral("inducement"), QStringLiteral("Inducement"), s.inducement.price,
        QStringLiteral("The early entries it was meant to catch"));
    add(s.retest.time, 9, QStringLiteral("retest"), QStringLiteral("Retest"), s.retest.price,
        QStringLiteral("The market came back to the %1").arg(s.zoneName.isEmpty() ? QStringLiteral("zone") : s.zoneName));
    add(s.openedAt, 10, QStringLiteral("entry"), bull ? QStringLiteral("Entry: BUY") : QStringLiteral("Entry: SELL"),
        s.entry,
        QStringLiteral("Stop %1, target %2").arg(s.stop > 0 ? number(s.stop) : QStringLiteral("none"),
                                                 s.target > 0 ? number(s.target) : QStringLiteral("none")));
    if (s.high > 0 && s.low > 0) {
        add(s.highAt, 11, bull ? QStringLiteral("best") : QStringLiteral("worst"), QStringLiteral("Highest price"),
            s.high, bull ? QStringLiteral("%1 in profit at most").arg(number(s.high - s.entry))
                         : QStringLiteral("%1 against the trade at most").arg(number(s.high - s.entry)));
        add(s.lowAt, 11, bull ? QStringLiteral("worst") : QStringLiteral("best"), QStringLiteral("Lowest price"), s.low,
            bull ? QStringLiteral("%1 against the trade at most").arg(number(s.entry - s.low))
                 : QStringLiteral("%1 in profit at most").arg(number(s.entry - s.low)));
    }
    if (!s.open)
        add(s.closedAt, 12, QStringLiteral("exit"), QStringLiteral("Exit"), s.exit,
            closeReasonText(s.reason)
                + (s.hasR ? QStringLiteral(", %1R").arg(QString::number(s.r, 'f', 2)) : QString()));
    std::stable_sort(list.begin(), list.end(), [](const Event &a, const Event &b) {
        return a.time != b.time ? a.time < b.time : a.order < b.order;
    });
    QVariantList out;
    for (const Event &e : list)
        out.append(e.map);
    return out;
}

QVariantMap mapOf(const Story &s)
{
    return {
        {QStringLiteral("source"), s.source},
        {QStringLiteral("id"), qlonglong(s.id)},
        {QStringLiteral("symbol"), s.symbol},
        {QStringLiteral("name"), s.name},
        {QStringLiteral("interval"), s.interval},
        {QStringLiteral("model"), s.model},
        {QStringLiteral("side"), s.isLong ? QStringLiteral("buy") : QStringLiteral("sell")},
        {QStringLiteral("open"), s.open},
        {QStringLiteral("status"), s.status},
        {QStringLiteral("quantity"), s.quantity},
        {QStringLiteral("entry"), s.entry},
        {QStringLiteral("exit"), s.exit},
        {QStringLiteral("stop"), s.stop},
        {QStringLiteral("target"), s.target},
        {QStringLiteral("openedAt"), double(s.openedAt)},
        {QStringLiteral("closedAt"), double(s.closedAt)},
        {QStringLiteral("durationMinutes"),
         s.openedAt > 0 && s.closedAt > s.openedAt ? double(s.closedAt - s.openedAt) / 60000.0 : 0.0},
        {QStringLiteral("fees"), s.fees},
        {QStringLiteral("pnl"), s.pnl},
        {QStringLiteral("pnlPct"), s.pnlPct},
        {QStringLiteral("r"), s.hasR ? QVariant(s.r) : QVariant()},
        {QStringLiteral("reason"), s.reason},
        {QStringLiteral("high"), s.high},
        {QStringLiteral("low"), s.low},
        {QStringLiteral("highAt"), double(s.highAt)},
        {QStringLiteral("lowAt"), double(s.lowAt)},
        {QStringLiteral("lead"), s.lead},
        {QStringLiteral("confidence"), s.confidence},
        {QStringLiteral("reasoning"), s.reasoning},
        {QStringLiteral("pattern"), s.pattern},
        {QStringLiteral("pdArrays"), s.pdArrays.join(QStringLiteral(", "))},
        {QStringLiteral("zoneName"), s.zoneName},
        {QStringLiteral("zoneTop"), s.zoneTop},
        {QStringLiteral("zoneBottom"), s.zoneBottom},
        {QStringLiteral("hasSetup"), s.level1.time > 0},
        {QStringLiteral("events"), eventsOf(s)},
    };
}

} // namespace

QVariantMap TradingEngine::tradeDetails(qlonglong id) const
{
    for (const Position &p : m_account.positions()) {
        if (p.id == id)
            return mapOf(storyOf(p, displayName(qs(p.symbol))));
    }
    for (const Trade &t : m_account.trades()) {
        if (t.id == id)
            return mapOf(storyOf(t, displayName(qs(t.symbol))));
    }
    return {};
}

QVariantMap TradingEngine::historyDetails(double entryTime, const QString &direction) const
{
    const QString symbol = m_config->symbol();
    const double price = m_candles.empty() ? 0 : m_candles.back().close;
    for (const Sbt::Setup &x : m_sbtHistory.setups()) {
        if (x.entryTime > 0 && Sbt::wasEntered(x.status) && double(x.entryTime) == entryTime
            && QLatin1String(Sbt::directionName(x.direction)) == direction)
            return mapOf(storyOf(x, symbol, displayName(symbol), m_config->interval(), price));
    }
    return {};
}

QString TradingEngine::reportFolder() const
{
    QString base = QStandardPaths::writableLocation(QStandardPaths::DocumentsLocation);
    if (base.isEmpty())
        base = QDir::homePath();
    return base + QStringLiteral("/Shadow Trading");
}

QVariantMap TradingEngine::exportReport(const QString &path) const
{
    QString file = path;
    if (file.isEmpty()) {
        const QString folder = reportFolder();
        if (!QDir().mkpath(folder))
            return {{QStringLiteral("ok"), false}, {QStringLiteral("error"), tr("Could not create %1.").arg(folder)}};
        file = folder + QStringLiteral("/trades-%1.csv").arg(QDateTime::currentDateTime().toString(
                                                              QStringLiteral("yyyy-MM-dd-HHmmss")));
    }

    std::vector<Story> rows;
    // The paper account: open positions, then closed trades, oldest first.
    for (const Trade &t : m_account.trades())
        rows.push_back(storyOf(t, displayName(qs(t.symbol))));
    for (const Position &p : m_account.positions())
        rows.push_back(storyOf(p, displayName(qs(p.symbol))));
    const int paper = int(rows.size());
    // The strategy's own past entries on the chart that is open.
    const QString symbol = m_config->symbol();
    const double price = m_candles.empty() ? 0 : m_candles.back().close;
    for (const Sbt::Setup &x : m_sbtHistory.setups()) {
        if (x.entryTime > 0 && Sbt::wasEntered(x.status))
            rows.push_back(storyOf(x, symbol, displayName(symbol), m_config->interval(), price));
    }
    const int history = int(rows.size()) - paper;

    static const char *const header[] = {
        "source", "trade_id", "symbol", "market", "timeframe", "model", "side", "status",
        "opened", "entry", "stop", "target", "closed", "exit", "close_reason", "duration_minutes",
        "quantity", "fees", "pnl", "pnl_pct", "r_multiple",
        "highest_price", "highest_time", "lowest_price", "lowest_time", "max_favourable", "max_adverse",
        "direction", "level1_price", "level1_time", "level2_price", "level2_time", "bos_price", "bos_time",
        "level3_price", "level3_time", "zone", "zone_top", "zone_bottom", "zone_time", "retest_price", "retest_time",
        "impulse_correction_pattern", "pd_arrays", "signal_time", "lead", "confidence", "reasoning"};
    QStringList lines;
    QStringList head;
    for (const char *h : header)
        head.append(QLatin1String(h));
    lines.append(head.join(QLatin1Char(',')));
    for (const Story &s : rows) {
        const bool range = s.high > 0 && s.low > 0;
        const double favourable = range ? (s.isLong ? s.high - s.entry : s.entry - s.low) : 0;
        const double adverse = range ? (s.isLong ? s.entry - s.low : s.high - s.entry) : 0;
        const QStringList cells = {
            s.source, s.id > 0 ? QString::number(s.id) : QString(), s.symbol, s.name, s.interval, s.model,
            s.isLong ? QStringLiteral("buy") : QStringLiteral("sell"), s.status,
            when(s.openedAt), number(s.entry), number(s.stop), number(s.target),
            when(s.closedAt), s.open ? QString() : number(s.exit), s.reason,
            s.openedAt > 0 && s.closedAt > s.openedAt ? number(double(s.closedAt - s.openedAt) / 60000.0, 1) : QString(),
            number(s.quantity), number(s.fees, 4), s.source == QLatin1String("paper") ? QString::number(s.pnl, 'f', 2) : QString(),
            s.source == QLatin1String("paper") ? QString::number(s.pnlPct, 'f', 3) : QString(),
            s.hasR ? QString::number(s.r, 'f', 2) : QString(),
            range ? number(s.high) : QString(), when(s.highAt), range ? number(s.low) : QString(), when(s.lowAt),
            range ? QString::number(favourable, 'g', 10) : QString(), range ? QString::number(adverse, 'g', 10) : QString(),
            s.direction, number(s.level1.price), when(s.level1.time), number(s.level2.price), when(s.level2.time),
            number(s.bos.price), when(s.bos.time), number(s.level3.price), when(s.level3.time),
            s.zoneName, number(s.zoneTop), number(s.zoneBottom), when(s.zoneTime),
            number(s.retest.price), when(s.retest.time),
            s.pattern > 0 ? QString::number(s.pattern) : QString(), s.pdArrays.join(QStringLiteral("; ")),
            when(s.signalTime), s.lead, s.confidence > 0 ? QString::number(s.confidence, 'f', 0) : QString(),
            s.reasoning};
        QStringList quoted;
        for (const QString &c : cells)
            quoted.append(csvField(c));
        lines.append(quoted.join(QLatin1Char(',')));
    }

    QSaveFile out(file);
    if (!out.open(QIODevice::WriteOnly))
        return {{QStringLiteral("ok"), false}, {QStringLiteral("error"), tr("Could not write %1: %2").arg(file, out.errorString())}};
    // A byte order mark, so spreadsheet programs read the file as UTF-8.
    out.write("\xEF\xBB\xBF");
    out.write(lines.join(QStringLiteral("\r\n")).toUtf8());
    out.write("\r\n");
    if (!out.commit())
        return {{QStringLiteral("ok"), false}, {QStringLiteral("error"), tr("Could not write %1: %2").arg(file, out.errorString())}};
    return {{QStringLiteral("ok"), true}, {QStringLiteral("path"), file},
            {QStringLiteral("folder"), QUrl::fromLocalFile(QFileInfo(file).absolutePath()).toString()},
            {QStringLiteral("paper"), paper}, {QStringLiteral("history"), history}};
}
