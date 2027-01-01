// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include <QElapsedTimer>
#include <QJsonArray>
#include <QList>
#include <QObject>
#include <QString>
#include <QStringList>
#include <QVariantList>

class AssistantConfig;
class ChatClient;
class ModelCatalog;
class QNetworkAccessManager;
class QTimer;

// The model team: for a request that deserves it, several models write down
// what they think before one of them — the lead — answers the user or runs
// the tools.
//
// How a request is answered depends on the settings ([team] mode):
//   fast  (as installed)  no waiting: the lead starts at once, chosen by who
//                         answers quickly today (LeadRace). Only with "Think
//                         hard" does the team contribute first.
//   team                  the team contributes to every request.
//   solo                  never.
//
// A contribution has two steps:
//   1. begin(): the other models of the request's group (the advisors) get
//      the conversation and write their own answer or plan, all in parallel.
//      None of them can run a tool: a tool that changes the computer must run
//      once, not once per model. They are told which tools the lead has, so a
//      plan can name the exact steps.
//   2. ready(): the caller starts the lead with notes() added to its system
//      prompt. Nobody waits for the slowest: once half of the advisors are
//      done the rest get a moment more, and there is a deadline for all.
//
// An advisor that fails or is too slow is simply left out; a turn never fails
// because of an advisor. Models that failed or got stuck lately are not asked
// (ModelCatalog::resting).
class Council : public QObject
{
    Q_OBJECT
public:
    Council(AssistantConfig *config, ModelCatalog *catalog, QObject *parent = nullptr);
    ~Council() override;

    // What kind of request a text is: "coding" | "agents" | "chat".
    static QString classify(const QString &text);

    struct Plan
    {
        QString kind;          // "coding" | "agents" | "chat"
        QStringList leads;     // who may answer, best first; empty when the service offers none of the group
        QStringList advisors;  // who contributes first; often nobody
    };
    // Who works on a request. 'thorough' (High thinking) brings in the models of
    // every group, not only the request's own.
    Plan plan(const QString &userText, bool thorough) const;

    // Step 1. 'conversation' is the neutral (OpenAI-shaped) message list the
    // lead will get, system prompt first; 'tools' the lead's tools.
    // 'skills' is the skill-instruction block (SkillLibrary::render) for this
    // request, added to every advisor's prompt so the team works the same way;
    // the lead gets it through the system prompt.
    void begin(const Plan &plan, const QJsonArray &conversation, const QJsonArray &tools, const QString &skills,
               bool voice, bool thorough);
    // A request nobody contributes to: only its kind is kept.
    void note(const Plan &plan) { m_plan = plan; }
    // Stop the advisors (the user pressed Stop). No ready() follows.
    void cancel();
    // Forget the turn (a new conversation, or the turn is over).
    void clear();

    bool working() const { return m_working; }
    QString kind() const { return m_plan.kind; }

    // What the advisors wrote, as a block for the lead's system prompt; ""
    // when nobody contributed.
    QString notes() const;
    // For the UI: [{id, name, publisher, role: "advisor", state:
    // "working"|"done"|"failed"|"late", seconds, error}].
    QVariantList members() const;
    // How many advisors contributed.
    int contributed() const;

    // The service answered "too many requests". For the next minute and a
    // half the team is small (the lead and two others), so the lead's own
    // request is not starved by its advisors'.
    void noteRateLimit();
    bool throttled() const;

Q_SIGNALS:
    void membersChanged();
    void ready();

private:
    struct Member
    {
        QString id;
        QString state = QStringLiteral("waiting");
        QString text;
        QString error;
        qint64 ms = 0;
        ChatClient *client = nullptr;
    };

    QJsonArray advisorMessages(const QJsonArray &conversation, const QJsonArray &tools) const;
    QString m_skills; // the skill block for the current turn
    void leaveOutTheRest();
    void finishMember(int index, int generation, const QString &state, const QString &text, const QString &error);
    void maybeReady();

    // The connection pool of advisor number 'index'.
    QNetworkAccessManager *netFor(int index);

    AssistantConfig *m_config;
    ModelCatalog *m_catalog;
    // One connection pool per advisor, kept between turns. A single pool
    // opens at most six HTTP/1.1 connections to a host, so the seventh model
    // would wait for the first to finish; with a pool each, all of them start
    // at once whatever protocol the service speaks.
    QList<QNetworkAccessManager *> m_nets;
    QTimer *m_deadline;
    QTimer *m_grace; // half are done: the rest have this long
    Plan m_plan;
    QList<Member> m_members; // the advisors
    QElapsedTimer m_clock;
    bool m_working = false;
    int m_generation = 0; // replies of an abandoned turn are ignored
    qint64 m_throttledUntil = 0; // ms since the epoch
};
