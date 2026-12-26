// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include <QJsonArray>

// A conversation cut to what a quick answer needs.
//
// The whole chat used to go out with every request. After a few days of work
// that is a megabyte, and every model reads it all before its first word.
// What is sent instead: the instructions, the request being worked on with
// its latest steps in full, older steps with their long outputs shortened,
// and as much of the earlier conversation as fits. The chat on screen and on
// disk is not touched.
namespace ContextFit {

struct Limits
{
    int turnChars = 90000;    // the current request and its steps
    int historyChars = 24000; // everything before it
};

// 'messages' is the neutral (OpenAI-shaped) list, the system prompt first. A
// tool call and its results stay or go together, so the list stays valid.
QJsonArray fit(const QJsonArray &messages, const Limits &limits = {});

} // namespace ContextFit
