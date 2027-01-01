// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include <QJsonObject>
#include <QString>

// --speed-test: how soon each of the service's models answers from here, now.
// One request per model, a few at a time; one JSON line per model as it is
// done, then a "summary" line with the order the assistant will ask them in.
// What it finds is kept (ModelCatalog), so running it also tunes the
// assistant. The key and the replies are never printed.
namespace SpeedTest {

struct Options
{
    QString models = QStringLiteral("team"); // "team", "all" or ids separated by commas
    bool tools = false;                      // a request for an action, as the assistant sends it
    bool think = false;                      // let reasoning models think first
    QString ask;                             // this message instead of the built-in one; the replies are shown
    QJsonObject extra;                       // further fields for every request
    int timeoutMs = 20000;                   // per model
};

int run(const Options &options);

} // namespace SpeedTest
