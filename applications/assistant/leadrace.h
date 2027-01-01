// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include "chatclient.h"

#include <QElapsedTimer>
#include <QHash>
#include <QJsonArray>
#include <QList>
#include <QObject>
#include <QString>
#include <QStringList>
#include <QVariantList>

class AssistantConfig;
class ModelCatalog;
class QNetworkAccessManager;
class QTimer;

// The request that becomes the reply — sent so that one stuck model cannot
// hold the user up.
//
// It goes to the first model of a list. When that model has shown nothing
// after a moment, the next one is asked as well, and so on; the first model
// that starts to answer (text, or a tool call) has the reply, and the others
// are ended at once. A model that fails is replaced immediately. Hosted
// models are sometimes overloaded for minutes while others answer within a
// second: this finds the ones that work without waiting for the ones that
// don't, and ModelCatalog remembers how each did, so the next request starts
// with a quick one.
//
// Tools stay safe: only the winner's tool calls are ever reported, so an
// action runs once however many models were asked.
//
// With one model in the list (Claude, or a model on this computer) this is
// a plain ChatClient.
class LeadRace : public QObject
{
    Q_OBJECT
public:
    LeadRace(AssistantConfig *config, ModelCatalog *catalog, QObject *parent = nullptr);
    ~LeadRace() override;

    // How soon the next model is asked while nobody has answered.
    enum Pace {
        Quick,    // after about two seconds
        Patient,  // after about ten, and not while the first is thinking
        Thoughtful, // after about four, and not while the first is thinking
        OneByOne, // never two at a time: the next takes over from one that
                  // failed, or that has sent nothing at all for a long while
    };

    // 'models', best first. The caller's 'options' hold for every model.
    void send(const QStringList &models, const QJsonArray &messages, const QJsonArray &tools,
              const ChatClient::Options &options, Pace pace);
    void cancel();
    // Forget the last request (a new conversation, or a new turn).
    void clear();
    bool busy() const { return m_busy; }
    // The model that has the reply; while nobody has it, the first one asked.
    QString model() const;
    bool decided() const { return m_winner >= 0; }
    // Open the connection to the service ahead of a request (the user starts
    // to speak or type): the handshakes take longer than a quick model.
    void warmUp();
    // For the UI: [{id, name, publisher, role, state, seconds, error}], the
    // one that has the reply first (role "lead"), then the others ("runner").
    QVariantList entrants() const;

Q_SIGNALS:
    void entrantsChanged();
    // As ChatClient's, for the model that has the reply.
    void delta(const QString &text);
    void completed(const QString &content, const QJsonArray &toolCalls, const QJsonArray &thinking,
                   const QString &finishReason);
    // Nobody could answer.
    void failed(const QString &code, const QString &message);
    // The service answered "too many requests" to one of the models.
    void rateLimited();

private:
    struct Entrant
    {
        QString id;
        ChatClient *client = nullptr;
        QString state = QStringLiteral("working"); // working | done | failed | late
        QString text;    // what arrived before it won (white space only)
        QString error;
        qint64 startMs = 0;
        qint64 endMs = 0;
        int slot = 0;       // its connection pool
        bool alive = false; // it has sent something (its thinking counts)
        qint64 aliveMs = 0; // ... and when it began to
    };

    bool startNext();
    void onHedge();
    int freeSlot() const;
    void start(const QString &id);
    void win(int index);
    void onFailed(int index, const QString &code, const QString &message);
    void retire(Entrant &e);
    void finish();
    int running() const;
    int hedgeDelay(const QString &id) const;
    void giveUp();
    void noteUnfinished(const Entrant &e);

    AssistantConfig *m_config;
    ModelCatalog *m_catalog;
    // One connection pool per request running at a time. Were they to share
    // one, a connection that died unnoticed (the computer slept, the network
    // changed) would take all of them down.
    QList<QNetworkAccessManager *> m_nets;
    QTimer *m_hedge;
    QTimer *m_limit;
    QElapsedTimer m_clock;
    qint64 m_connectedAt = 0; // ms since the epoch: the first pool was last known to work
    QStringList m_queue;
    QJsonArray m_messages, m_tools;
    ChatClient::Options m_options;
    Pace m_pace = Quick;
    QList<Entrant> m_entrants;
    int m_winner = -1;
    int m_generation = 0; // signals of an earlier request are ignored
    int m_limits = 0;     // "too many requests" answers to this request
    bool m_single = true; // one model only: ChatClient's behaviour, unchanged
    bool m_busy = false;
    QString m_failCode, m_failMessage;
    // The longest reply a model accepted being asked for, learnt when it
    // rejects the default ("max_tokens must be at most …").
    QHash<QString, int> m_replyLimit;
};
