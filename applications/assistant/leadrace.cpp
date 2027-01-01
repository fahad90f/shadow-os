// SPDX-License-Identifier: GPL-3.0-or-later
#include "leadrace.h"

#include "assistantconfig.h"
#include "modelcatalog.h"

#include <QDateTime>
#include <QNetworkAccessManager>
#include <QNetworkRequest>
#include <QSslConfiguration>
#include <QTimer>
#include <QUrl>

#include <algorithm>

namespace {
// When the next model is asked too. A model with a known pace gets a little
// more than it usually needs; an unknown one two seconds.
constexpr int kHedgeUnknownMs = 2000;
constexpr int kHedgeMinMs = 1200;
constexpr int kHedgeMaxMs = 3500;
constexpr int kPatientMs = 10000;
constexpr int kThoughtfulMs = 4000;
// Asked one after the other: how long the one that is asked may be silent.
constexpr int kOneByOneMs = 20000;
// How many models may be asked for one request, and how many at a time.
constexpr int kMaxEntrants = 7;
constexpr int kMaxRunning = 3;
// Nobody has shown anything by then: the user is told, and can try again.
constexpr int kGiveUpMs = 45000;
constexpr int kGiveUpPatientMs = 150000;
// The least a model is asked for when it accepts only shorter replies.
constexpr int kLeastReplyTokens = 1024;
// A connection unused for longer than this may be dead without anybody having
// noticed: a new one is made.
constexpr qint64 kConnectionIdleMs = 50000;
} // namespace

LeadRace::LeadRace(AssistantConfig *config, ModelCatalog *catalog, QObject *parent)
    : QObject(parent), m_config(config), m_catalog(catalog)
{
    for (int i = 0; i < kMaxRunning; ++i) {
        auto *net = new QNetworkAccessManager(this);
        net->setRedirectPolicy(QNetworkRequest::NoLessSafeRedirectPolicy);
        m_nets.append(net);
    }
    m_hedge = new QTimer(this);
    m_hedge->setSingleShot(true);
    connect(m_hedge, &QTimer::timeout, this, &LeadRace::onHedge);
    m_limit = new QTimer(this);
    m_limit->setSingleShot(true);
    connect(m_limit, &QTimer::timeout, this, &LeadRace::giveUp);
}

LeadRace::~LeadRace()
{
    cancel();
}

void LeadRace::warmUp()
{
    if (!m_config->nvidia() || m_config->apiKey().isEmpty() || m_busy)
        return;
    const qint64 now = QDateTime::currentMSecsSinceEpoch();
    if (now - m_connectedAt < kConnectionIdleMs)
        return;
    const QUrl url(m_config->baseUrl());
    if (url.scheme() != QLatin1String("https") || url.host().isEmpty())
        return;
    m_connectedAt = now;
    m_nets.first()->clearConnectionCache();
    // The same protocols as a request offers, or the connection is not reused.
    QSslConfiguration ssl = QSslConfiguration::defaultConfiguration();
    ssl.setAllowedNextProtocols({QSslConfiguration::ALPNProtocolHTTP2, QSslConfiguration::NextProtocolHttp1_1});
    m_nets.first()->connectToHostEncrypted(url.host(), quint16(url.port(443)), ssl);
}

void LeadRace::send(const QStringList &models, const QJsonArray &messages, const QJsonArray &tools,
                    const ChatClient::Options &options, Pace pace)
{
    cancel();
    m_queue = models;
    m_messages = messages;
    m_tools = tools;
    m_options = options;
    m_pace = pace;
    m_winner = -1;
    m_limits = 0;
    m_failCode.clear();
    m_failMessage.clear();
    m_entrants.clear();
    m_single = !m_config->nvidia();
    m_busy = true;
    m_clock.start();
    if (!m_single) {
        m_limit->start(pace == Quick ? kGiveUpMs : kGiveUpPatientMs);
        if (QDateTime::currentMSecsSinceEpoch() - m_connectedAt > kConnectionIdleMs)
            m_nets.first()->clearConnectionCache();
    }
    if (!startNext()) {
        finish();
        Q_EMIT failed(QStringLiteral("bad_response"), tr("There is no model to ask."));
    }
}

void LeadRace::retire(Entrant &e)
{
    if (!e.client)
        return;
    ChatClient *client = e.client;
    e.client = nullptr;
    client->disconnect(this);
    client->cancel();
    client->deleteLater();
    // Nothing at all came from it. That is a stuck model — or a connection
    // that died; the next request on this pool gets a new one.
    if (!m_single && !e.alive && e.state != QLatin1String("done")) {
        m_nets.at(e.slot)->clearConnectionCache();
        if (e.slot == 0)
            m_connectedAt = 0;
    }
}

// The request is over (answered, failed or stopped): nothing of it remains
// but the list of who took part.
void LeadRace::finish()
{
    ++m_generation;
    m_hedge->stop();
    m_limit->stop();
    m_queue.clear();
    for (Entrant &e : m_entrants) {
        retire(e);
        if (e.state == QLatin1String("working")) {
            e.state = QStringLiteral("late");
            e.endMs = m_clock.elapsed();
        }
    }
    m_messages = QJsonArray{};
    m_tools = QJsonArray{};
    m_busy = false;
}

// What this one shows about the model's pace, when it was ended before it had
// answered. One that was still thinking, as it was asked to, shows nothing.
void LeadRace::noteUnfinished(const Entrant &e)
{
    if (e.alive && m_options.thinking != ChatClient::Thinking::Off)
        return;
    m_catalog->noteSlow(e.id, int(m_clock.elapsed() - e.startMs));
}

void LeadRace::cancel()
{
    if (!m_busy)
        return;
    // Stopped while nobody had answered: whoever kept the user waiting is
    // known to be slow now.
    if (!m_single && m_winner < 0) {
        for (const Entrant &e : std::as_const(m_entrants))
            if (e.state == QLatin1String("working"))
                noteUnfinished(e);
    }
    finish();
    Q_EMIT entrantsChanged();
}

void LeadRace::clear()
{
    cancel();
    m_winner = -1;
    if (m_entrants.isEmpty())
        return;
    m_entrants.clear();
    Q_EMIT entrantsChanged();
}

int LeadRace::freeSlot() const
{
    for (int slot = 0; slot < m_nets.size(); ++slot) {
        bool taken = false;
        for (const Entrant &e : m_entrants)
            taken = taken || (e.client && e.slot == slot);
        if (!taken)
            return slot;
    }
    return 0;
}

int LeadRace::running() const
{
    int n = 0;
    for (const Entrant &e : m_entrants)
        if (e.state == QLatin1String("working"))
            ++n;
    return n;
}

int LeadRace::hedgeDelay(const QString &id) const
{
    if (m_pace != Quick)
        return m_pace == Patient ? kPatientMs : m_pace == OneByOne ? kOneByOneMs : kThoughtfulMs;
    const int usual = m_catalog->answerMs(id);
    return usual <= 0 ? kHedgeUnknownMs : qBound(kHedgeMinMs, usual * 3 / 2 + 300, kHedgeMaxMs);
}

bool LeadRace::startNext()
{
    if (m_queue.isEmpty() || m_entrants.size() >= kMaxEntrants || running() >= kMaxRunning)
        return false;
    start(m_queue.takeFirst());
    return true;
}

// Nobody has answered yet: ask the next model as well.
void LeadRace::onHedge()
{
    if (!m_busy || m_winner >= 0 || m_queue.isEmpty() || m_entrants.size() >= kMaxEntrants)
        return;
    if (m_pace != Quick) {
        // A model that is thinking is given the time for it.
        for (const Entrant &e : std::as_const(m_entrants)) {
            if (e.state == QLatin1String("working") && e.alive) {
                m_hedge->start(hedgeDelay(e.id));
                return;
            }
        }
    }
    if (running() >= (m_pace == OneByOne ? 1 : kMaxRunning)) {
        // As many as may run at a time: the next takes the place of the first
        // that has sent nothing at all.
        auto silent = std::find_if(m_entrants.begin(), m_entrants.end(), [](const Entrant &e) {
            return e.state == QLatin1String("working") && !e.alive;
        });
        if (silent == m_entrants.end()) {
            m_hedge->start(kHedgeUnknownMs);
            return;
        }
        silent->state = QStringLiteral("late");
        silent->endMs = m_clock.elapsed();
        m_catalog->noteSlow(silent->id, int(silent->endMs - silent->startMs));
        retire(*silent);
    }
    startNext();
}

void LeadRace::start(const QString &id)
{
    const int index = int(m_entrants.size());
    const int generation = m_generation;
    Entrant entrant;
    entrant.id = id;
    entrant.startMs = m_clock.elapsed();
    entrant.slot = freeSlot();
    entrant.client = new ChatClient(m_config, this, m_nets.at(entrant.slot));
    m_entrants.append(entrant);
    ChatClient *client = entrant.client;

    connect(client, &ChatClient::alive, this, [this, index, generation]() {
        if (generation != m_generation || m_entrants.at(index).alive)
            return;
        m_entrants[index].alive = true;
        m_entrants[index].aliveMs = m_clock.elapsed();
    });
    connect(client, &ChatClient::delta, this, [this, index, generation](const QString &text) {
        if (generation != m_generation)
            return;
        if (m_winner == index) {
            Q_EMIT delta(text);
            return;
        }
        // Blank text is no answer yet; it is kept, and shown with the rest.
        m_entrants[index].text += text;
        if (m_entrants.at(index).text.trimmed().isEmpty())
            return;
        const QString all = m_entrants.at(index).text;
        win(index);
        Q_EMIT delta(all);
    });
    connect(client, &ChatClient::toolStarted, this, [this, index, generation]() {
        if (generation == m_generation && m_winner < 0)
            win(index);
    });
    connect(client, &ChatClient::completed, this,
            [this, index, generation](const QString &content, const QJsonArray &toolCalls, const QJsonArray &thinking,
                                      const QString &finishReason) {
        if (generation != m_generation)
            return;
        if (!m_single && content.trimmed().isEmpty() && toolCalls.isEmpty()) {
            // Silence is not an answer (a model that used its whole allowance
            // for thinking ends like this).
            onFailed(index, QStringLiteral("empty"),
                     tr("%1 gave an empty answer.").arg(ModelCatalog::shortName(m_entrants.at(index).id)));
            return;
        }
        if (m_winner < 0)
            win(index);
        m_entrants[index].state = QStringLiteral("done");
        m_entrants[index].endMs = m_clock.elapsed();
        finish();
        Q_EMIT entrantsChanged();
        Q_EMIT completed(content, toolCalls, thinking, finishReason);
    });
    connect(client, &ChatClient::failed, this, [this, index, generation](const QString &code, const QString &message) {
        if (generation == m_generation)
            onFailed(index, code, message);
    });

    if (!m_single)
        m_hedge->start(hedgeDelay(id));
    ChatClient::Options options = m_options;
    if (m_replyLimit.contains(id))
        options.maxTokens = qMin(options.maxTokens, m_replyLimit.value(id));
    Q_EMIT entrantsChanged();
    // May fail at once (no key, a bad address): onFailed() then runs in here.
    client->send(id, m_messages, m_tools, options);
}

// This model has begun to answer: the reply is its own from here on.
void LeadRace::win(int index)
{
    m_winner = index;
    m_hedge->stop();
    m_limit->stop();
    m_queue.clear();
    const qint64 now = m_clock.elapsed();
    if (!m_single) {
        // How quick a model is says when it begins: how long it was allowed
        // to think after that is not its pace.
        const Entrant &e = m_entrants.at(index);
        const bool thought = m_options.thinking != ChatClient::Thinking::Off && e.alive;
        m_catalog->noteAnswer(e.id, int((thought ? e.aliveMs : now) - e.startMs));
    }
    for (int i = 0; i < m_entrants.size(); ++i) {
        Entrant &e = m_entrants[i];
        if (i == index || e.state != QLatin1String("working"))
            continue;
        e.state = QStringLiteral("late");
        e.endMs = now;
        noteUnfinished(e);
        retire(e);
    }
    if (m_entrants.at(index).slot == 0)
        m_connectedAt = QDateTime::currentMSecsSinceEpoch();
    Q_EMIT entrantsChanged();
}

void LeadRace::onFailed(int index, const QString &code, const QString &message)
{
    Entrant &e = m_entrants[index];
    if (e.state != QLatin1String("working"))
        return;
    e.endMs = m_clock.elapsed();
    e.error = message.section(u'\n', 0, 0);

    // It accepts only shorter replies than were asked for: it is asked again,
    // for half as much.
    bool again = false;
    if (!m_single && m_winner < 0 && code == QLatin1String("bad_response")) {
        const QString lower = message.toLower();
        const int asked = qMin(m_options.maxTokens, m_replyLimit.value(e.id, m_options.maxTokens));
        if (asked > kLeastReplyTokens
            && (lower.contains(QLatin1String("max_tokens")) || lower.contains(QLatin1String("max_completion_tokens"))
                || lower.contains(QLatin1String("maximum output")) || lower.contains(QLatin1String("output tokens")))) {
            m_replyLimit.insert(e.id, asked / 2);
            m_queue.prepend(e.id);
            again = true;
        }
    }

    e.alive = true; // the connection works: it brought an answer
    e.state = QStringLiteral("failed");
    retire(e);

    // The one that was answering broke off, or there is only one model.
    if (m_single || m_winner == index) {
        finish();
        Q_EMIT entrantsChanged();
        Q_EMIT failed(code, message);
        return;
    }

    if (again)
        ; // nothing is wrong with it
    else if (code == QLatin1String("no_tools"))
        m_catalog->learnNoTools(e.id);
    else if (code != QLatin1String("network") && code != QLatin1String("auth") && code != QLatin1String("no_key"))
        m_catalog->noteFailure(e.id, code);
    if (m_failCode.isEmpty() && !again) {
        m_failCode = code;
        m_failMessage = message;
    }

    if (again && index == m_entrants.size() - 1)
        m_entrants.removeLast(); // the same model takes its place in the list

    // The key is not accepted: that is true for every model.
    bool over = code == QLatin1String("auth") || code == QLatin1String("no_key");
    if (over) {
        m_failCode = code;
        m_failMessage = message;
    } else if (code == QLatin1String("network")) {
        // The service cannot be reached: no other model would be either.
        over = running() == 0;
    } else if (code == QLatin1String("rate_limit")) {
        Q_EMIT rateLimited();
        // Often only this model is crowded. A second refusal means the
        // account is over its limit, and more requests make it worse.
        if (++m_limits >= 2)
            m_queue.clear();
        over = !startNext() && running() == 0;
    } else {
        over = !startNext() && running() == 0;
    }
    if (over) {
        const QString failCode = m_failCode, failMessage = m_failMessage;
        finish();
        Q_EMIT entrantsChanged();
        Q_EMIT failed(failCode, failMessage);
        return;
    }
    Q_EMIT entrantsChanged();
}

void LeadRace::giveUp()
{
    if (!m_busy || m_winner >= 0)
        return;
    const int asked = int(m_entrants.size());
    for (const Entrant &e : std::as_const(m_entrants))
        if (e.state == QLatin1String("working"))
            noteUnfinished(e);
    finish();
    Q_EMIT entrantsChanged();
    Q_EMIT failed(QStringLiteral("timeout"),
                  tr("NVIDIA's models are not answering right now (%1 were asked). Try again in a moment.").arg(asked));
}

QString LeadRace::model() const
{
    if (m_winner >= 0 && m_winner < m_entrants.size())
        return m_entrants.at(m_winner).id;
    return m_entrants.isEmpty() ? QString() : m_entrants.first().id;
}

QVariantList LeadRace::entrants() const
{
    QVariantList out;
    const qint64 now = m_clock.isValid() ? m_clock.elapsed() : 0;
    const int first = m_winner >= 0 ? m_winner : 0;
    auto entry = [&](int i) {
        const Entrant &e = m_entrants.at(i);
        const bool open = e.state == QLatin1String("working");
        return QVariantMap{
            {QStringLiteral("id"), e.id},
            {QStringLiteral("name"), ModelCatalog::shortName(e.id)},
            {QStringLiteral("publisher"), ModelCatalog::publisher(e.id)},
            {QStringLiteral("role"), i == first ? QStringLiteral("lead") : QStringLiteral("runner")},
            {QStringLiteral("state"), e.state},
            {QStringLiteral("seconds"), open ? 0.0 : qMax<qint64>(0, (e.endMs > 0 ? e.endMs : now) - e.startMs) / 1000.0},
            {QStringLiteral("error"), e.error},
        };
    };
    if (first < m_entrants.size())
        out.append(entry(first));
    for (int i = 0; i < m_entrants.size(); ++i)
        if (i != first)
            out.append(entry(i));
    return out;
}
