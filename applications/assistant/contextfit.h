// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include <QJsonArray>
#include <QString>

// A conversation cut to what a quick answer needs, without forgetting it.
//
// The whole chat used to go out with every request. After a few days of work
// that is a megabyte, and every model reads it all before its first word.
// What is sent instead: the request being worked on with its latest steps in
// full; of the earlier conversation what was SAID (the user's messages and
// the replies) before the outputs of the tools, which are nearly all of the
// bulk; and of everything that does not fit, a line or two of notes, so the
// model still knows what was asked, done and answered. The chat on screen and
// on disk is not touched.
namespace ContextFit {

struct Limits
{
    int turnChars = 90000;    // the current request and its steps
    int historyChars = 24000; // the messages before it
    int notesChars = 10000;   // the notes on what is in neither
    // Claude gets its thoughts on the current request back with the steps they
    // led to, as long as nothing in between was shortened (they count only
    // together with all that was before them).
    bool keepThinking = false;
};

struct Fitted
{
    QJsonArray messages;
    QString notes; // to be added to the instructions; empty when all of it fits
};

// 'messages' is the neutral (OpenAI-shaped) list without a system prompt. A
// tool call and its results stay or go together, so the list stays valid.
Fitted fit(const QJsonArray &messages, const Limits &limits = {});

// 'text' on one line, cut to 'max' characters.
QString oneLine(const QString &text, int max);

} // namespace ContextFit
