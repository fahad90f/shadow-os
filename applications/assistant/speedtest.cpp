// SPDX-License-Identifier: GPL-3.0-or-later
#include "speedtest.h"

#include "assistant.h"
#include "assistantconfig.h"
#include "chatclient.h"
#include "modelcatalog.h"

#include <QElapsedTimer>
#include <QEventLoop>
#include <QJsonArray>
#include <QJsonDocument>
#include <QNetworkAccessManager>
#include <QTimer>

#include <cstdio>
#include <functional>
#include <memory>

namespace {

// How many are asked at a time: a crowd would slow itself down, and the
// service counts requests per minute.
constexpr int kAtOnce = 4;

void line(const QJsonObject &o)
{
    const QByteArray out = QJsonDocument(o).toJson(QJsonDocument::Compact) + '\n';
    std::fwrite(out.constData(), 1, size_t(out.size()), stdout);
    std::fflush(stdout);
}

struct Probe
{
    QElapsedTimer clock;
    qint64 firstSign = -1, firstWord = -1;
    qsizetype chars = 0;
    QString text;
    bool tool = false;
};

} // namespace

int SpeedTest::run(const Options &options)
{
    Assistant agent;
    AssistantConfig *config = agent.config();
    ModelCatalog *catalog = agent.catalog();
    if (!config->nvidia()) {
        std::fprintf(stderr, "the speed test is for NVIDIA's models; %s is in use\n", qPrintable(config->providerName()));
        return 2;
    }
    if (config->apiKey().isEmpty()) {
        std::fprintf(stderr, "no API key is set\n");
        return 2;
    }
    catalog->refreshSync(15000);

    QStringList ids;
    if (options.models == QLatin1String("all")) {
        ids = catalog->ids();
    } else if (options.models == QLatin1String("team") || options.models.isEmpty()) {
        for (const char *kind : {"agents", "chat", "coding"})
            for (const QString &id : catalog->candidates(QLatin1String(kind)))
                if (!ids.contains(id))
                    ids << id;
    } else {
        ids = options.models.split(u',', Qt::SkipEmptyParts);
    }

    const QString system = options.tools ? agent.instructions()
                                         : QStringLiteral("You are a helpful assistant. Answer briefly.");
    const QString ask = !options.ask.isEmpty() ? options.ask
                      : options.tools ? QStringLiteral("Use your shell tool to run the command: uname -r")
                                      : QStringLiteral("What is the capital of Japan? Answer in one word.");
    const QJsonArray messages{
        QJsonObject{{QStringLiteral("role"), QStringLiteral("system")}, {QStringLiteral("content"), system}},
        QJsonObject{{QStringLiteral("role"), QStringLiteral("user")}, {QStringLiteral("content"), ask}}};
    // Nothing is run: the calls are only counted.
    const QJsonArray tools = options.tools ? agent.toolsForRequests() : QJsonArray{};
    line({{QStringLiteral("event"), QStringLiteral("start")},
          {QStringLiteral("models"), ids.size()},
          {QStringLiteral("offered"), catalog->count()},
          {QStringLiteral("requestChars"), system.size() + QJsonDocument(tools).toJson(QJsonDocument::Compact).size()}});

    QEventLoop loop;
    int open = 0;
    std::function<void()> next = [&]() {
        if (ids.isEmpty()) {
            if (open == 0)
                loop.quit();
            return;
        }
        const QString id = ids.takeFirst();
        ++open;
        // Each on a connection of its own, made for it: the numbers include
        // the handshake, as a first request's do.
        auto *net = new QNetworkAccessManager(&agent);
        auto *client = new ChatClient(config, &agent, net);
        auto *limit = new QTimer(client);
        limit->setSingleShot(true);
        auto probe = std::make_shared<Probe>();
        probe->clock.start();
        auto over = [&, id, client, net, probe](const QString &code, const QString &message) {
            const int total = int(probe->clock.elapsed());
            client->disconnect();
            client->cancel();
            client->deleteLater();
            net->deleteLater();
            QJsonObject o{{QStringLiteral("event"), QStringLiteral("model")},
                          {QStringLiteral("id"), id},
                          {QStringLiteral("ok"), code.isEmpty()},
                          {QStringLiteral("firstSignMs"), probe->firstSign},
                          {QStringLiteral("firstWordMs"), probe->firstWord},
                          {QStringLiteral("totalMs"), total},
                          {QStringLiteral("chars"), probe->chars},
                          {QStringLiteral("toolCall"), probe->tool}};
            if (!options.ask.isEmpty())
                o.insert(QStringLiteral("reply"), probe->text);
            if (!code.isEmpty()) {
                o.insert(QStringLiteral("code"), code);
                o.insert(QStringLiteral("error"), message.left(300));
            }
            line(o);
            if (probe->firstWord >= 0)
                catalog->noteAnswer(id, int(probe->firstWord));
            else if (code == QLatin1String("timeout"))
                catalog->noteSlow(id, total);
            else if (!code.isEmpty())
                catalog->noteFailure(id, code);
            --open;
            QTimer::singleShot(0, &loop, [&next]() { next(); });
        };
        QObject::connect(client, &ChatClient::alive, &agent, [probe]() {
            if (probe->firstSign < 0)
                probe->firstSign = probe->clock.elapsed();
        });
        QObject::connect(client, &ChatClient::delta, &agent, [probe](const QString &text) {
            probe->chars += text.size();
            probe->text += text;
            if (probe->firstWord < 0 && !text.trimmed().isEmpty())
                probe->firstWord = probe->clock.elapsed();
        });
        QObject::connect(client, &ChatClient::toolStarted, &agent, [probe]() {
            probe->tool = true;
            if (probe->firstWord < 0)
                probe->firstWord = probe->clock.elapsed();
        });
        QObject::connect(client, &ChatClient::completed, &agent, [over, probe]() {
            over(probe->firstWord < 0 ? QStringLiteral("empty") : QString(), QStringLiteral("an empty answer"));
        });
        QObject::connect(client, &ChatClient::failed, &agent, over);
        QObject::connect(limit, &QTimer::timeout, &agent, [over]() {
            over(QStringLiteral("timeout"), QStringLiteral("no complete answer in time"));
        });
        limit->start(options.timeoutMs);
        ChatClient::Options request;
        request.maxTokens = 1024;
        request.idleTimeoutMs = options.timeoutMs + 5000;
        request.thinking = options.think ? ChatClient::Thinking::Default : ChatClient::Thinking::Off;
        request.extra = options.extra;
        client->send(id, messages, tools, request);
    };
    for (int i = 0; i < kAtOnce; ++i)
        QTimer::singleShot(0, &loop, [&next]() { next(); });
    loop.exec();

    QJsonObject order;
    for (const char *kind : {"coding", "agents", "chat"})
        order.insert(QLatin1String(kind), QJsonArray::fromStringList(catalog->candidates(QLatin1String(kind))));
    catalog->saveNow();
    line({{QStringLiteral("event"), QStringLiteral("summary")}, {QStringLiteral("order"), order}});
    return 0;
}
