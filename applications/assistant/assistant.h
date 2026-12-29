// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include <QElapsedTimer>
#include <QJsonArray>
#include <QJsonObject>
#include <QObject>
#include <QQmlEngine>
#include <QVariantList>
#include <QVariantMap>

#include "assistantconfig.h"
#include "leadrace.h"
#include "council.h"
#include "skilllibrary.h"
#include "visionteam.h"
#include "modelcatalog.h"
#include "conversationstore.h"
#include "toolregistry.h"

// The agent that holds a conversation and carries out tasks. It owns the
// configuration, the streaming API client, the conversation store and the tool
// registry, and drives the chat ⇄ tool-call loop:
//
//   user turn → model (brain/planner) → streamed reply (+ optional tool calls)
//   → each tool call is confirmed in the UI (unless auto-allowed) → executed →
//   results fed back to the model → final reply.
//
// Nothing that changes the system or reaches the network runs without an
// explicit in-UI confirmation click.
class Assistant : public QObject
{
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(AssistantConfig *config READ config CONSTANT)
    Q_PROPERTY(MessageModel *messages READ messages CONSTANT)
    Q_PROPERTY(ConversationStore *conversations READ conversations CONSTANT)
    // "setup" (no key) | "idle" | "thinking" | "streaming" | "awaiting" | "error"
    Q_PROPERTY(QString phase READ phase NOTIFY phaseChanged)
    // Orb/presence state: "idle" | "thinking" | "speaking" | "listening"
    Q_PROPERTY(QString orbState READ orbState NOTIFY phaseChanged)
    Q_PROPERTY(QString activeId READ activeId NOTIFY activeChanged)
    Q_PROPERTY(bool busy READ busy NOTIFY phaseChanged)
    Q_PROPERTY(bool canSend READ canSend NOTIFY phaseChanged)
    Q_PROPERTY(bool hasPending READ hasPending NOTIFY phaseChanged)
    Q_PROPERTY(QVariantList toolLog READ toolLog NOTIFY toolLogChanged)
    // The models the service offers and the groups that follow (Settings).
    Q_PROPERTY(ModelCatalog *catalog READ catalog CONSTANT)
    Q_PROPERTY(SkillLibrary *skills READ skills CONSTANT)
    // The skills applied to the current turn (names), shown while she works.
    Q_PROPERTY(QStringList activeSkillNames READ activeSkills NOTIFY phaseChanged)
    // The model team of the current (or last) request: [{id, name, publisher,
    // role: "lead"|"advisor", state: "waiting"|"working"|"done"|"failed"|"late",
    // seconds}], the lead first. Empty when one model answers alone.
    Q_PROPERTY(QVariantList team READ team NOTIFY teamChanged)
    // "coding" | "agents" | "chat": what the request was taken for.
    Q_PROPERTY(QString teamKind READ teamKind NOTIFY teamChanged)
    // The other models are still writing (the lead has not started yet).
    Q_PROPERTY(bool teamGathering READ teamGathering NOTIFY teamChanged)
    // The model that answers: the team's lead, or the single model in use.
    Q_PROPERTY(QString activeModel READ activeModel NOTIFY teamChanged)
    // Env-gated screenshot/test hooks (empty in normal use), used to open a
    // view or inject a first message deterministically for headless captures.
    Q_PROPERTY(QString testView READ testView CONSTANT)
    Q_PROPERTY(QString testPrompt READ testPrompt CONSTANT)
    Q_PROPERTY(QString testOrb READ testOrb CONSTANT)
    // SHADOW_ASSISTANT_TEST_KEY: typed into the key field and saved, as a
    // user would (tests of the Settings / welcome page with dummy keys).
    Q_PROPERTY(QString testKey READ testKey CONSTANT)
    // A screenshot is being taken (SHADOW_SCREENSHOT): the UI draws one fixed
    // instant of its animations so captures are deterministic.
    Q_PROPERTY(bool testFrozen READ testFrozen CONSTANT)

public:
    explicit Assistant(QObject *parent = nullptr);

    AssistantConfig *config() { return m_config; }
    MessageModel *messages() { return m_messages; }
    ConversationStore *conversations() { return m_store; }
    QString phase() const { return m_phase; }
    QString orbState() const;
    QString activeId() const { return m_activeId; }
    bool busy() const { return m_race->busy() || m_executing > 0 || m_council->working() || m_restartPending; }
    ModelCatalog *catalog() { return m_catalog; }
    SkillLibrary *skills() { return m_skills; }
    // The skills chosen for the current turn (names), for the UI and tests.
    QStringList activeSkills() const { return m_turnSkills; }
    QVariantList team() const;
    QString teamKind() const { return m_council->kind(); }
    bool teamGathering() const { return m_council->working(); }
    QString activeModel() const;
    bool canSend() const { return m_config->apiKeyConfigured() && !busy() && !hasPending(); }
    bool hasPending() const { return m_messages->hasPendingTools(); }
    // A level for this run only (--ask-thinking); nothing is saved.
    void setThinkingForNow(const QString &level) { m_thinkingForNow = level; }
    QVariantList toolLog() const { return m_log; }
    QString testView() const { return QString::fromUtf8(qgetenv("SHADOW_ASSISTANT_TEST_VIEW")); }
    QString testPrompt() const { return QString::fromUtf8(qgetenv("SHADOW_ASSISTANT_TEST_PROMPT")); }
    QString testKey() const { return QString::fromUtf8(qgetenv("SHADOW_ASSISTANT_TEST_KEY")); }
    QString testOrb() const { return QString::fromUtf8(qgetenv("SHADOW_ASSISTANT_TEST_ORB")); }
    bool testFrozen() const { return !qEnvironmentVariableIsEmpty("SHADOW_SCREENSHOT"); }

    Q_INVOKABLE void newConversation();
    Q_INVOKABLE void selectConversation(const QString &id);
    Q_INVOKABLE void renameConversation(const QString &id, const QString &title);
    Q_INVOKABLE void deleteConversation(const QString &id);
    Q_INVOKABLE void sendMessage(const QString &text);
    // The same for a request that was spoken: the team is given less time, a
    // voice waits for an answer more impatiently than a reader.
    void sendSpokenMessage(const QString &text);
    Q_INVOKABLE void stop();
    // Resolve a pending tool call: run=true executes it, run=false denies it.
    Q_INVOKABLE void confirmTool(int row, const QString &callId, bool run);
    Q_INVOKABLE void confirmAll(bool run);
    // The first tool call still waiting for a decision, in conversation order
    // (the one the question card shows): {id, name, summary, preview}, or an
    // empty map when nothing waits.
    Q_INVOKABLE QVariantMap firstPendingCall() const;
    // "Try again" after an error: the failed turn (its error row and the
    // empty or cut-off reply before it) is removed and the request is sent
    // again, without a second copy of the user's message. False when there
    // is nothing to retry or the agent cannot send now.
    Q_INVOKABLE bool retry();
    Q_INVOKABLE void copyToClipboard(const QString &text) const;
    Q_INVOKABLE void reloadConfig();
    // The window is there (or the wake word is listened for): connect to the
    // service and find out which models are quick today, before it is needed.
    Q_INVOKABLE void prepare();
    // The user begins to type or speak: have the connection ready.
    Q_INVOKABLE void warmUp();
    // The instructions and tools a request carries (the speed test sends the
    // same, so it measures the same).
    QString instructions() const { return systemPrompt(); }
    QJsonArray toolsForRequests() const;

    // Action history (file-changing tool calls) and undo.
    Q_INVOKABLE QVariantList actionLog() const;
    Q_INVOKABLE QString undoAction(const QString &id);

Q_SIGNALS:
    void phaseChanged();
    void activeChanged();
    void toolLogChanged();
    void teamChanged();
    void actionLogChanged();
    void errorMessage(const QString &text);
    // Voice integration: a final assistant answer is ready to be spoken.
    void assistantReplyReady(const QString &text);
    // Voice integration: one streamed chunk of the assistant's text, as it
    // arrives (spoken sentence by sentence during a voice turn).
    void replyDelta(const QString &text);
    // Voice integration: an assistant row finished streaming; tool calls may
    // follow, then another row.
    void replySegmentFinished();
    // stop() was called (the Stop button): the reply is abandoned, so is
    // whatever was being said for it.
    void stopped();
    // A tool call is awaiting confirmation (for hands-free spoken approval); the
    // clickable Run/Deny card is shown regardless.
    void confirmationNeeded(const QString &summary, const QString &preview, const QString &callId);

private:
    void setPhase(const QString &p);
    // The conversation in the model was replaced (selected, new, deleted):
    // its phase follows what it holds — "awaiting" when a tool call still
    // waits for a decision — and busy/canSend/hasPending are notified even
    // when the phase string stays the same.
    void settleLoadedConversation();
    void ensureConversation();
    // A user message is in the model: plan the team for it, let the other
    // models work, then start the lead.
    void beginTurn(const QString &userText, bool spoken);
    // The text of the last user message of the conversation.
    QString lastUserText() const;
    void startCompletion();
    void restartLater(int delayMs);
    void saveActive();
    QString systemPrompt() const;
    // What the instructions say about the other chats (empty: none, or off).
    QString memoryNotes() const;
    // How much the model is asked to think, as the user chose it.
    ChatClient::Thinking thinking() const;
    // "High" was chosen: also models of the other groups contribute (NVIDIA),
    // or the planner model answers (Claude).
    bool thorough() const { return thinking() == ChatClient::Thinking::High; }
    void chooseSkills(const QString &userText);
    bool needsConfirmation(const QString &toolName) const;
    void executeCall(int row, const ToolCallEntry &call);
    void maybeContinue(int row);
    // One entry per call in the activity log: a call that changes status
    // (running → done) is updated and moved to the top, not logged twice.
    void logCall(const QString &callId, const QString &name, const QString &preview, const QString &status);
    int rowOfCall(const QString &callId) const;

    AssistantConfig *m_config;
    ModelCatalog *m_catalog;
    SkillLibrary *m_skills;
    Council *m_council;
    ChatMemory *m_memory = nullptr;
    VisionTeam *m_vision;
    QString m_turnLead;        // NVIDIA: the model answering this turn
    QStringList m_turnSkills;  // the skills chosen for this turn
    QString m_turnSkillText;   // ... rendered for the models' instructions
    // What the earlier chats have on the request, and which request that is.
    mutable QString m_related;
    mutable QString m_relatedRequest;
    mutable int m_relatedTurn = -1;
    // Counts the turns (a new message, Stop, another conversation). Whatever
    // was scheduled for an earlier turn — a retry after a pause, the next
    // lead, the continuation after a tool — finds the number changed and
    // stands down instead of starting a request in the middle of this one.
    int m_turn = 0;
    // A retry is scheduled: still busy, nothing can be sent.
    bool m_restartPending = false;
    LeadRace *m_race;
    QElapsedTimer m_requestClock; // since the request was first sent (retries do not reset it)
    bool m_prepared = false;
    ConversationStore *m_store;
    MessageModel *m_messages;
    ToolRegistry *m_registry;

    QString m_phase = QStringLiteral("idle");
    QString m_activeId;
    int m_assistantRow = -1;
    QString m_thinkingForNow;
    int m_executing = 0;   // tool calls currently running
    int m_toolRounds = 0;  // guard against runaway tool loops
    int m_retries = 0;     // transient-failure retries for the current request
    // True while dispatching a round of tool calls. A tool that completes
    // synchronously would otherwise call maybeContinue() mid-loop AND again at
    // the end, firing two overlapping continuation requests; this defers the
    // continuation until the whole round has been dispatched.
    bool m_dispatching = false;
    // True while a continuation request is queued on the event loop, so a
    // second maybeContinue() in the same tick cannot start a second request.
    bool m_continueScheduled = false;
    QVariantList m_log;
};

// agent.messages and agent.conversations, made known to QML by name (not
// creatable), so the UI can type them and the QML tooling knows their members.
struct MessageModelForeign
{
    Q_GADGET
    QML_FOREIGN(MessageModel)
    QML_NAMED_ELEMENT(MessageModel)
    QML_UNCREATABLE("agent.messages")
};
struct ConversationStoreForeign
{
    Q_GADGET
    QML_FOREIGN(ConversationStore)
    QML_NAMED_ELEMENT(ConversationStore)
    QML_UNCREATABLE("agent.conversations")
};
