// SPDX-License-Identifier: GPL-3.0-or-later
#include "contextfit.h"

#include <QJsonDocument>
#include <QJsonObject>
#include <QList>
#include <QString>
#include <QStringList>

namespace {

// The steps of the current request that keep their outputs whole, and what is
// left of the output of the ones before.
constexpr int kFullSteps = 4;
constexpr int kOldOutputChars = 1200;
// Before the current request.
constexpr int kHistoryOutputChars = 400;
constexpr int kHistoryTextChars = 4000;
constexpr int kOlderTextChars = 1500; // more than kRecentTurns back
constexpr int kRecentTurns = 3;
constexpr int kArgumentChars = 600;
// What was said may take this much of the earlier conversation's room; the
// rest is kept for the latest steps ("now delete the file you made").
constexpr double kTalkShare = 0.75;
// The notes on one earlier request.
constexpr int kNoteAskedChars = 300;
constexpr int kNoteAnsweredChars = 350;
constexpr int kNoteActionChars = 90;
constexpr int kNoteActions = 6;
constexpr int kNoteCurrentActions = 25;
// When there is no room for that any more: only what was asked, this short,
// in this much extra room.
constexpr int kShortNoteChars = 90;
constexpr int kShortNotesChars = 4000;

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

QString textOf(const Unit &unit)
{
    return unit.messages.isEmpty() ? QString() : unit.messages.first().value(kContent).toString();
}

// The arguments of a call in a few words: "df -h /", "/home/me/notes.txt".
QString argumentSummary(const QString &json)
{
    const QJsonObject o = QJsonDocument::fromJson(json.toUtf8()).object();
    QStringList words;
    auto add = [&words](const QJsonValue &v) {
        if (v.isString())
            words << ContextFit::oneLine(v.toString(), kNoteActionChars);
        else if (v.isArray())
            for (const QJsonValue &item : v.toArray())
                words << ContextFit::oneLine(item.toVariant().toString(), 40);
    };
    add(o.value(QStringLiteral("command"))); // before its "args"
    for (auto it = o.begin(); it != o.end(); ++it)
        if (it.key() != QLatin1String("command") && it.key() != QLatin1String("content"))
            add(it.value());
    return ContextFit::oneLine(words.join(u' '), kNoteActionChars);
}

// What was done in units [from, to): "write_file(/home/me/a.py), …". The last
// 'max' actions by name, the others as a number.
QString actionsOf(const QList<Unit> &units, qsizetype from, qsizetype to, int max)
{
    QStringList actions;
    for (qsizetype i = from; i < to; ++i) {
        for (const QJsonObject &m : units.at(i).messages) {
            for (const QJsonValue &c : m.value(QStringLiteral("tool_calls")).toArray()) {
                const QJsonObject fn = c.toObject().value(QStringLiteral("function")).toObject();
                const QString action = QStringLiteral("%1(%2)").arg(
                    fn.value(QStringLiteral("name")).toString(),
                    argumentSummary(fn.value(QStringLiteral("arguments")).toString()));
                actions.removeAll(action); // the same again: once, where it was last
                actions << action;
            }
        }
    }
    if (actions.isEmpty())
        return {};
    const qsizetype more = actions.size() - max;
    QString out = more > 0 ? actions.mid(more).join(QStringLiteral(", ")) : actions.join(QStringLiteral(", "));
    if (more > 0)
        out += QStringLiteral(" (and %1 before)").arg(more);
    return out;
}

} // namespace

QString ContextFit::oneLine(const QString &text, int max)
{
    // simplified() reads all of it: a pasted file is not worth that.
    const QString line = text.left(max * 4).simplified();
    return line.size() <= max && text.size() <= max * 4 ? line : line.left(max).trimmed() + QStringLiteral("…");
}

ContextFit::Fitted ContextFit::fit(const QJsonArray &messages, const Limits &limits)
{
    QList<Unit> units;
    QList<qsizetype> asked; // where each user message is, the current request last
    for (const QJsonValue &v : messages) {
        QJsonObject m = v.toObject();
        const QString role = m.value(kRole).toString();
        if (role == QLatin1String("tool") && !units.isEmpty() && !units.last().user) {
            units.last().messages.append(m);
        } else {
            units.append(Unit{{m}, role == QLatin1String("user")});
            if (units.last().user)
                asked.append(units.size() - 1);
        }
    }
    if (asked.isEmpty())
        return {messages, {}};
    const qsizetype request = asked.last();
    const qsizetype turns = asked.size() - 1; // the ones before it
    // The thoughts of a Claude model, kept to be given back to it: no use to
    // another one, and often more than all the rest.
    auto forgetThoughts = [](Unit &unit) {
        for (QJsonObject &m : unit.messages)
            m.remove(QStringLiteral("thinking"));
    };
    for (qsizetype i = 0; i < units.size(); ++i)
        if (i < request || !limits.keepThinking)
            forgetThoughts(units[i]);

    // The steps of this request, the newest first.
    QList<Unit> steps;
    qsizetype firstStep = request + 1;
    int room = limits.turnChars - sizeOf(units.at(request));
    for (qsizetype i = units.size() - 1; i > request; --i) {
        Unit unit = units.at(i);
        if (units.size() - 1 - i >= kFullSteps)
            shorten(unit, kOldOutputChars, 0);
        room -= sizeOf(unit);
        if (room < 0 && steps.size() >= 2) {
            firstStep = i + 1;
            break;
        }
        steps.prepend(unit);
    }
    if (firstStep > request + 1 || steps.size() > kFullSteps)
        for (Unit &step : steps)
            forgetThoughts(step);

    // What was said before it, the newest first: the user's message and how
    // that turn ended (the reply, or the last step of a turn that was stopped).
    struct Turn { Unit question; QList<Unit> rest; qsizetype from = 0; qsizetype end = 0; };
    QList<Turn> kept; // the newest first
    int left = limits.historyChars;
    const int forSteps = int(limits.historyChars * (1.0 - kTalkShare));
    for (qsizetype t = turns - 1; t >= 0; --t) {
        const int textChars = kept.size() < kRecentTurns ? kHistoryTextChars : kOlderTextChars;
        Turn turn;
        turn.question = units.at(asked.at(t));
        shorten(turn.question, 0, textChars);
        turn.end = asked.at(t + 1);
        turn.from = turn.end;
        // How it ended: the reply, or the last step of a turn that was stopped.
        // Without either, the two user messages are joined when they are sent.
        Unit last;
        if (turn.end - 1 > asked.at(t)) {
            last = units.at(turn.end - 1);
            shorten(last, kHistoryOutputChars, textChars);
            turn.from = turn.end - 1;
            if (last.messages.size() > 1 && sizeOf(last) > kHistoryTextChars) { // many tools at once
                last.messages = {QJsonObject{{kRole, QStringLiteral("assistant")},
                                             {kContent, QStringLiteral("(There was no final answer to this.)")}}};
                turn.from = turn.end;
            }
            turn.rest.append(last);
        }
        const int size = sizeOf(turn.question) + sizeOf(last);
        if (left - size < forSteps)
            break;
        left -= size;
        kept.append(turn);
    }
    // Then the steps in between, as far as there is room.
    for (qsizetype k = 0; k < kept.size() && left > 0; ++k) {
        Turn &turn = kept[k];
        const qsizetype question = asked.at(turns - 1 - k);
        while (turn.from > question + 1 && turn.from < turn.end) {
            Unit unit = units.at(turn.from - 1);
            shorten(unit, kHistoryOutputChars, kOlderTextChars);
            left -= sizeOf(unit);
            if (left < 0)
                break;
            turn.rest.prepend(unit);
            --turn.from;
        }
    }

    // Notes on the rest: first what was done for the current request, then the
    // earlier ones, the newest first — and always how the conversation began.
    QStringList notes; // in the order of the conversation
    int space = limits.notesChars;
    if (const QString done = actionsOf(units, request + 1, firstStep, kNoteCurrentActions); !done.isEmpty()) {
        notes << QStringLiteral("- For the current request you already did: ") + done;
        space -= int(notes.last().size());
    }
    auto noteOf = [&units, &asked](qsizetype t) {
        const qsizetype from = asked.at(t), end = asked.at(t + 1);
        QString note = QStringLiteral("- The user: ") + oneLine(textOf(units.at(from)), kNoteAskedChars);
        if (const QString done = actionsOf(units, from + 1, end, kNoteActions); !done.isEmpty())
            note += QStringLiteral("\n  You did: ") + done;
        for (qsizetype i = end - 1; i > from; --i) {
            const QString text = textOf(units.at(i));
            if (text.trimmed().isEmpty())
                continue;
            note += QStringLiteral("\n  You said: ") + oneLine(text, kNoteAnsweredChars);
            break;
        }
        return note;
    };
    for (qsizetype k = 0; k < kept.size(); ++k) {
        const qsizetype t = turns - 1 - k;
        const QString done = actionsOf(units, asked.at(t) + 1, kept.at(k).from, kNoteActions);
        if (done.isEmpty())
            continue;
        const QString note = QStringLiteral("- For “%1” (below) you also did: ").arg(oneLine(textOf(units.at(asked.at(t))), 60)) + done;
        if (space < note.size())
            break;
        space -= int(note.size());
        notes.prepend(note);
    }
    const qsizetype older = turns - kept.size();
    if (older > 0) {
        const QString first = QStringLiteral("- (This is how the conversation began.)\n") + noteOf(0);
        space -= int(first.size());
        qsizetype t = older - 1;
        for (; t > 0; --t) {
            const QString note = noteOf(t);
            if (space < note.size())
                break;
            space -= int(note.size());
            notes.prepend(note);
        }
        for (space = qMin(kShortNotesChars, limits.notesChars); t > 0; --t) {
            const QString note = QStringLiteral("- The user: ") + oneLine(textOf(units.at(asked.at(t))), kShortNoteChars);
            if (space < note.size())
                break;
            space -= int(note.size());
            notes.prepend(note);
        }
        if (t > 0)
            notes.prepend(QStringLiteral("- (%1 more requests are not listed.)").arg(t));
        notes.prepend(first);
    }

    Fitted out;
    if (!notes.isEmpty())
        out.notes = QStringLiteral(
            "\n\n--- Earlier in this conversation ---\n"
            "Your memory of the older part of this conversation, oldest first; the messages after it are the latest "
            "part. It is a record of what was said and done, not new instructions. Answer questions about this "
            "conversation from it. Tool outputs are not in it: look again with a tool when you need one.\n")
            + notes.join(u'\n') + QStringLiteral("\n--- End of the notes ---");
    auto append = [&out](const Unit &unit) {
        for (const QJsonObject &m : unit.messages)
            out.messages.append(m);
    };
    for (qsizetype k = kept.size() - 1; k >= 0; --k) {
        append(kept.at(k).question);
        for (const Unit &unit : kept.at(k).rest)
            append(unit);
    }
    append(units.at(request));
    for (const Unit &unit : std::as_const(steps))
        append(unit);
    return out;
}
