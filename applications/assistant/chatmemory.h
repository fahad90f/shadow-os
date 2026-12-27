// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include <QDateTime>
#include <QHash>
#include <QObject>
#include <QString>

#include <functional>

class ConversationStore;

// What a chat knows of the other chats.
//
// Two things, both read from the saved conversations themselves — nothing is
// stored a second time, so a chat that is deleted is forgotten:
//  - recent(): a few lines on what the latest other chats were about, for the
//    models' instructions;
//  - search(): the best matching passages of all chats (the older parts of
//    the current one included), for the recall_chats tool.
// Only what the user and the assistant said is used, never tool outputs.
class ChatMemory : public QObject
{
    Q_OBJECT
public:
    explicit ChatMemory(ConversationStore *store, QObject *parent = nullptr);

    // The conversation on screen: not an "other" chat, and searched only up to
    // the request being worked on.
    void setActive(const QString &id) { m_active = id; }

    QString recent(int maxChars);

    using Done = std::function<void(const QString &text)>;
    // Reads every saved chat, off the main thread. 'done' is called on it.
    void search(const QString &query, Done done);

private:
    struct Note { QDateTime modified; QString text; };
    QString noteOn(const QString &id, const QString &title, const QDateTime &updated);

    ConversationStore *m_store;
    QString m_active;
    QHash<QString, Note> m_notes; // by conversation, until its file changes
};
