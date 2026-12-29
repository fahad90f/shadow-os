// SPDX-License-Identifier: GPL-3.0-or-later
#include "visionteam.h"

#include "assistantconfig.h"
#include "chatclient.h"
#include "modelcatalog.h"

#include <QBuffer>
#include <QImage>
#include <QImageReader>
#include <QJsonArray>
#include <QJsonObject>
#include <QNetworkAccessManager>
#include <QPainter>
#include <QTimer>

namespace {
const int kMaxSide = 1280;          // longest side sent, in pixels
const int kMaxImageBytes = 180000;  // JPEG bytes sent (before base64)
const int kWaitMs = 25000;          // how long the first answer may take
const int kGraceMs = 2500;          // ... and the others after it
const int kMaxAnswerChars = 2500;   // per model, in the tool result
const int kMaxLookers = 4;          // models that look at one picture
}

VisionTeam::VisionTeam(AssistantConfig *config, ModelCatalog *catalog, QObject *parent)
    : QObject(parent), m_config(config), m_catalog(catalog), m_deadline(new QTimer(this))
{
    m_deadline->setSingleShot(true);
    connect(m_deadline, &QTimer::timeout, this, [this]() {
        for (Member &m : m_members) {
            if (m.state != QLatin1String("working"))
                continue;
            m.state = QStringLiteral("late");
            m.error = tr("took too long");
            if (m.client)
                m.client->cancel();
        }
        finishIfComplete(m_generation);
    });
}

VisionTeam::~VisionTeam()
{
    // Requests in flight end while the clients and their pools exist. Nobody
    // is told: whoever asked is being destroyed too.
    endRequests();
}

bool VisionTeam::usable() const
{
    if (!m_config->nvidia() || m_config->localMode() || !m_config->apiKeyConfigured())
        return false;
    for (const QString &id : m_catalog->members(QStringLiteral("vision")))
        if (m_catalog->supportsImages(id))
            return true;
    return false;
}

QByteArray VisionTeam::encodeImage(const QString &path, int maxBytes, QString *error)
{
    QImageReader reader(path);
    reader.setAutoTransform(true);
    // Never decode a huge picture at full size: ask the decoder for a smaller one.
    const QSize full = reader.size();
    if (full.isValid() && qMax(full.width(), full.height()) > kMaxSide)
        reader.setScaledSize(full.scaled(kMaxSide, kMaxSide, Qt::KeepAspectRatio));
    QImage image = reader.read();
    if (image.isNull()) {
        if (error)
            *error = tr("%1 could not be read as a picture: %2").arg(path, reader.errorString());
        return {};
    }
    if (qMax(image.width(), image.height()) > kMaxSide)
        image = image.scaled(kMaxSide, kMaxSide, Qt::KeepAspectRatio, Qt::SmoothTransformation);
    // JPEG has no transparency: put the picture on white.
    if (image.hasAlphaChannel()) {
        QImage flat(image.size(), QImage::Format_RGB32);
        flat.fill(Qt::white);
        QPainter painter(&flat);
        painter.drawImage(0, 0, image);
        painter.end();
        image = flat;
    } else {
        image = image.convertToFormat(QImage::Format_RGB32);
    }

    // Lower the quality, then the size, until the picture is small enough.
    QByteArray data;
    for (int attempt = 0; attempt < 8; ++attempt) {
        static const int qualities[] = {82, 70, 58, 46};
        for (int quality : qualities) {
            data.clear();
            QBuffer buffer(&data);
            buffer.open(QIODevice::WriteOnly);
            if (!image.save(&buffer, "JPEG", quality)) {
                if (error)
                    *error = tr("The picture could not be prepared for sending (no JPEG support).");
                return {};
            }
            if (data.size() <= maxBytes)
                return QByteArrayLiteral("data:image/jpeg;base64,") + data.toBase64();
        }
        image = image.scaled(image.width() * 3 / 4, image.height() * 3 / 4, Qt::KeepAspectRatio, Qt::SmoothTransformation);
        if (image.width() < 64 || image.height() < 64)
            break;
    }
    if (error)
        *error = tr("The picture could not be made small enough to send.");
    return {};
}

// End the requests of the look in progress, without telling its caller.
void VisionTeam::endRequests()
{
    ++m_generation;
    m_deadline->stop();
    for (Member &m : m_members) {
        if (m.client) {
            m.client->disconnect(this);
            m.client->cancel();
            m.client->deleteLater();
            m.client = nullptr;
        }
    }
    m_members.clear();
    m_spare.clear();
    m_messages = QJsonArray{};
}

void VisionTeam::cancel()
{
    ++m_epoch;
    endRequests();
    QList<Done> waiting;
    if (m_done)
        waiting.append(std::move(m_done));
    m_done = nullptr;
    for (Job &job : m_queue)
        waiting.append(std::move(job.done));
    m_queue.clear();
    m_running = false;
    for (const Done &done : std::as_const(waiting))
        done(false, tr("Stopped before the picture was looked at."));
}

void VisionTeam::look(const QString &imagePath, const QString &question, Done done)
{
    m_queue.append({imagePath, question, std::move(done)});
    startNext();
}

void VisionTeam::startNext()
{
    while (!m_running && !m_queue.isEmpty()) {
        const Job job = m_queue.takeFirst();
        m_running = start(job);
    }
}

bool VisionTeam::start(const Job &job)
{
    QStringList models;
    for (const QString &id : m_catalog->members(QStringLiteral("vision")))
        if (m_catalog->supportsImages(id) && !m_catalog->resting(id) && models.size() < kMaxLookers)
            models << id;
    if (models.isEmpty()) // all of them failed lately: better one of those than none
        for (const QString &id : m_catalog->members(QStringLiteral("vision")))
            if (m_catalog->supportsImages(id) && models.size() < kMaxLookers)
                models << id;
    if (!m_config->nvidia() || m_config->localMode()) {
        job.done(false, tr("Looking at pictures needs the NVIDIA service."));
        return false;
    }
    if (models.isEmpty()) {
        job.done(false, tr("The service offers no model that can look at pictures right now."));
        return false;
    }
    QString error;
    const QByteArray url = encodeImage(job.path, kMaxImageBytes, &error);
    if (url.isEmpty()) {
        job.done(false, error);
        return false;
    }

    const QString ask = job.question.trimmed().isEmpty()
        ? tr("Describe what is in this picture: what it shows, any text in it (quote it), and anything unusual.")
        : job.question.trimmed();
    m_messages = QJsonArray{
        QJsonObject{{QStringLiteral("role"), QStringLiteral("system")},
                    {QStringLiteral("content"),
                     QStringLiteral("You look at a picture for an assistant that cannot see it. Answer the question from "
                                    "what is actually visible. Quote visible text exactly. Say so when something cannot "
                                    "be made out; never guess. Be specific and brief: no introduction, no closing remarks.")}},
        QJsonObject{{QStringLiteral("role"), QStringLiteral("user")},
                    {QStringLiteral("content"),
                     QJsonArray{QJsonObject{{QStringLiteral("type"), QStringLiteral("text")}, {QStringLiteral("text"), ask}},
                                QJsonObject{{QStringLiteral("type"), QStringLiteral("image_url")},
                                            {QStringLiteral("image_url"),
                                             QJsonObject{{QStringLiteral("url"), QString::fromLatin1(url)}}}}}}},
    };
    m_done = job.done;
    if (m_config->saving())
        m_spare = models.mid(1);
    models = models.mid(0, models.size() - m_spare.size());
    const int generation = m_generation;
    for (const QString &id : std::as_const(models))
        addMember(id);
    m_deadline->start(kWaitMs);
    // (One that fails at once can end the whole look from inside askMember().)
    for (int i = 0; i < models.size() && generation == m_generation; ++i)
        askMember(i);
    return m_done != nullptr;
}

int VisionTeam::addMember(const QString &id)
{
    const int index = int(m_members.size());
    Member member;
    member.id = id;
    while (m_nets.size() <= index)
        m_nets.append(new QNetworkAccessManager(this));
    member.client = new ChatClient(m_config, this, m_nets.at(index));
    m_members.append(member);
    return index;
}

void VisionTeam::askMember(int i)
{
    ChatClient::Options options;
    options.maxTokens = 700;
    options.temperature = 0.2;
    options.thinking = ChatClient::Thinking::Off;
    options.idleTimeoutMs = kWaitMs + 5000;

    const int generation = m_generation;
    ChatClient *client = m_members.at(i).client;
    connect(client, &ChatClient::completed, this,
            [this, i, generation](const QString &content, const QJsonArray &, const QJsonArray &, const QString &) {
        if (generation != m_generation || i >= m_members.size() || m_members.at(i).state != QLatin1String("working"))
            return;
        const QString text = content.trimmed();
        m_members[i].state = text.isEmpty() ? QStringLiteral("failed") : QStringLiteral("done");
        m_members[i].text = text.size() > kMaxAnswerChars ? text.left(kMaxAnswerChars) + QStringLiteral(" […]") : text;
        if (text.isEmpty())
            m_members[i].error = tr("an empty answer");
        else if (m_deadline->remainingTime() > kGraceMs)
            m_deadline->start(kGraceMs); // one has seen it: the others get a moment, not the full wait
        finishIfComplete(generation);
    });
    connect(client, &ChatClient::failed, this, [this, i, generation](const QString &code, const QString &message) {
        if (generation != m_generation || i >= m_members.size() || m_members.at(i).state != QLatin1String("working"))
            return;
        // A model that turns out not to take pictures is not asked again.
        if (code == QLatin1String("no_images"))
            m_catalog->learnNoImages(m_members.at(i).id);
        m_members[i].state = QStringLiteral("failed");
        m_members[i].error = message.section(u'\n', 0, 0);
        finishIfComplete(generation);
    });
    client->send(m_members.at(i).id, m_messages, QJsonArray{}, options);
}

void VisionTeam::finishIfComplete(int generation)
{
    if (generation != m_generation || !m_done)
        return;
    for (const Member &m : std::as_const(m_members))
        if (m.state == QLatin1String("working"))
            return;

    QStringList answers, problems;
    for (const Member &m : std::as_const(m_members)) {
        if (m.state == QLatin1String("done"))
            answers << QStringLiteral("[%1]\n%2").arg(ModelCatalog::shortName(m.id), m.text);
        else
            problems << QStringLiteral("%1: %2").arg(ModelCatalog::shortName(m.id), m.error);
    }
    if (answers.isEmpty() && !m_spare.isEmpty()) {
        const int next = addMember(m_spare.takeFirst());
        m_deadline->start(kWaitMs);
        askMember(next);
        return;
    }
    // This look is over before its caller hears of it: the caller may ask for
    // the next picture from inside the callback.
    const Done done = std::move(m_done);
    m_done = nullptr;
    endRequests();
    m_running = false;
    if (answers.isEmpty())
        done(false, tr("No vision model could look at the picture (%1).").arg(problems.join(QStringLiteral("; "))));
    else if (answers.size() == 1)
        done(true, tr("One vision model looked at the picture.\n\n") + answers.first());
    else
        done(true, tr("%1 vision models looked at the picture at the same time. Where they disagree, trust what most of "
                      "them report and say what is uncertain.\n\n").arg(answers.size())
                       + answers.join(QStringLiteral("\n\n")));
    startNext();
}
