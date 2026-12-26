// SPDX-License-Identifier: GPL-3.0-or-later
#include "contextfit.h"

#include <QJsonDocument>
#include <QJsonObject>
#include <QList>
#include <QString>

namespace {

// The steps of the current request that keep their outputs whole, and what is
// left of the output of the ones before.
constexpr int kFullSteps = 4;
constexpr int kOldOutputChars = 1200;
// Before the current request.
constexpr int kHistoryOutputChars = 400;
constexpr int kHistoryTextChars = 4000;
constexpr int kArgumentChars = 600;

const QString kRole = QStringLiteral("role");
const QString kContent = QStringLiteral("content");

// A user message, or a reply with the results of the tools it called.
struct Unit
{
    QList<QJsonObject> messages;
    bool user = false;
};

QString clip(const QString &text, int max)
{
    if (text.size() <= max)
        return text;
    // The end of an output is often what matters (an error, a summary).
    const int tail = max / 3;
    return text.left(max - tail) + QStringLiteral("\n[… %1 characters left out …]\n").arg(text.size() - max)
        + text.right(tail);
}

// The arguments stay a valid JSON object; only long texts in it are cut.
QString clipArguments(const QString &json)
{
    if (json.size() <= kArgumentChars)
        return json;
    QJsonObject o = QJsonDocument::fromJson(json.toUtf8()).object();
    if (o.isEmpty())
        return QStringLiteral("{}");
    for (auto it = o.begin(); it != o.end(); ++it) {
        if (it.value().isString())
            it.value() = clip(it.value().toString(), kArgumentChars / 2);
        else if (QJsonDocument(QJsonObject{{QStringLiteral("v"), it.value()}}).toJson(QJsonDocument::Compact).size() > kArgumentChars)
            it.value() = QStringLiteral("[left out]");
    }
    return QString::fromUtf8(QJsonDocument(o).toJson(QJsonDocument::Compact));
}

void shorten(Unit &unit, int outputChars, int textChars)
{
    for (QJsonObject &m : unit.messages) {
        const bool tool = m.value(kRole).toString() == QLatin1String("tool");
        const int max = tool ? outputChars : textChars;
        if (max > 0)
            m.insert(kContent, clip(m.value(kContent).toString(), max));
        QJsonArray calls = m.value(QStringLiteral("tool_calls")).toArray();
        if (calls.isEmpty())
            continue;
        for (qsizetype i = 0; i < calls.size(); ++i) {
            QJsonObject call = calls.at(i).toObject();
            QJsonObject fn = call.value(QStringLiteral("function")).toObject();
            fn.insert(QStringLiteral("arguments"), clipArguments(fn.value(QStringLiteral("arguments")).toString()));
            call.insert(QStringLiteral("function"), fn);
            calls.replace(i, call);
        }
        m.insert(QStringLiteral("tool_calls"), calls);
    }
}

int sizeOf(const Unit &unit)
{
    qsizetype n = 0;
    for (const QJsonObject &m : unit.messages) {
        n += m.value(kContent).toString().size() + 20;
        for (const QJsonValue &c : m.value(QStringLiteral("tool_calls")).toArray())
            n += c.toObject().value(QStringLiteral("function")).toObject().value(QStringLiteral("arguments")).toString().size() + 60;
    }
    return int(n);
}

} // namespace

QJsonArray ContextFit::fit(const QJsonArray &messages, const Limits &limits)
{
    QJsonArray head;
    QList<Unit> units;
    qsizetype request = -1; // the user message being worked on
    for (const QJsonValue &v : messages) {
        const QJsonObject m = v.toObject();
        const QString role = m.value(kRole).toString();
        if (role == QLatin1String("system")) {
            head.append(m);
        } else if (role == QLatin1String("tool") && !units.isEmpty() && !units.last().user) {
            units.last().messages.append(m);
        } else {
            units.append(Unit{{m}, role == QLatin1String("user")});
            if (units.last().user)
                request = units.size() - 1;
        }
    }
    if (request < 0)
        return messages;

    bool left = false;

    // The steps of this request, the newest first.
    QList<Unit> steps;
    int room = limits.turnChars - sizeOf(units.at(request));
    for (qsizetype i = units.size() - 1; i > request; --i) {
        Unit unit = units.at(i);
        if (units.size() - 1 - i >= kFullSteps)
            shorten(unit, kOldOutputChars, 0);
        room -= sizeOf(unit);
        if (room < 0 && steps.size() >= 2) {
            left = true;
            break;
        }
        steps.prepend(unit);
    }

    // What came before it, the newest first.
    QList<Unit> history;
    room = limits.historyChars;
    for (qsizetype i = request - 1; i >= 0; --i) {
        Unit unit = units.at(i);
        shorten(unit, kHistoryOutputChars, kHistoryTextChars);
        room -= sizeOf(unit);
        if (room < 0) {
            left = true;
            break;
        }
        history.prepend(unit);
    }
    // It has to begin with something the user said.
    while (!history.isEmpty() && !history.first().user) {
        history.removeFirst();
        left = true;
    }

    if (left && !head.isEmpty()) {
        QJsonObject system = head.last().toObject();
        system.insert(kContent, system.value(kContent).toString()
            + QStringLiteral("\n\n(This is a long conversation: its earlier parts, and earlier steps of the current "
                             "request, may be left out or shortened below. Ask, or look again with a tool, when "
                             "something from them is needed.)"));
        head.replace(head.size() - 1, system);
    }

    QJsonArray out = head;
    auto append = [&out](const Unit &unit) {
        for (const QJsonObject &m : unit.messages)
            out.append(m);
    };
    for (const Unit &unit : std::as_const(history))
        append(unit);
    append(units.at(request));
    for (const Unit &unit : std::as_const(steps))
        append(unit);
    return out;
}
