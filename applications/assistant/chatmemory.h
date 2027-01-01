// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include <QList>
#include <QObject>
#include <QString>

#include <functional>
#include <memory>

class ConversationStore;

// What a chat knows of the other chats.
//
// All of it is read from the saved conversations themselves — nothing is
// stored a second time, so a chat that is deleted is forgotten:
//  - recent(): a few lines on what the latest other chats were about;
//  - related(): what the earlier chats have on the request at hand, looked up
//    here, because a model often says "I don't remember" without looking;
//  - search(): the same on demand, for the recall_chats tool.
// Only what the user and the assistant said is used, never tool outputs.
class ChatMemory : public QObject
{
    Q_OBJECT
public:
    explicit ChatMemory(ConversationStore *store, QObject *parent = nullptr);

    // The conversation on screen: not an "other" chat, and what is sent of it
    // anyway is not looked up.
    void setActive(const QString &id) { m_active = id; }

    // Reads the chats in the background, so that the first request finds them.
    void prepare();

    QString recent(int maxChars) const;
    QString related(const QString &request, int maxChars) const;

    using Done = std::function<void(const QString &text)>;
    void search(const QString &query, Done done); // 'done' is called on the main thread

private:
    struct Source;
    class Index;
    QList<Source> sources() const;

    ConversationStore *m_store;
    QString m_active;
    std::shared_ptr<Index> m_index; // also held by a search that is under way
};
