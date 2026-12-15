// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include <QObject>
#include <QRect>
#include <QString>

#include <memory>

class QScreen;
class ScreencastPrivate;
class ScreencastStreamPrivate;

// One PipeWire video stream that KWin produces on request (a monitor, a
// window or a region of the workspace). 'created' carries the PipeWire node
// to record; 'failed' arrives instead when KWin cannot provide the stream
// (e.g. it does not composite with OpenGL); 'closed' when KWin ends it (the
// window was closed, the monitor went away).
class ScreencastStream : public QObject
{
    Q_OBJECT
public:
    ~ScreencastStream() override;
    quint32 nodeId() const { return m_nodeId; }

Q_SIGNALS:
    void created(quint32 nodeId);
    void failed(const QString &error);
    void closed();

private:
    friend class Screencast;
    friend class ScreencastStreamPrivate;
    explicit ScreencastStream(QObject *parent);
    std::unique_ptr<ScreencastStreamPrivate> d;
    quint32 m_nodeId = 0;
};

// KWin's zkde_screencast_unstable_v1 Wayland protocol (plasma-wayland-protocols).
// KWin offers it only to applications whose .desktop file lists it in
// X-KDE-Wayland-Interfaces (org.shadow.screenshot.desktop does).
class Screencast : public QObject
{
    Q_OBJECT
public:
    explicit Screencast(QObject *parent = nullptr);
    ~Screencast() override;

    bool isAvailable() const;
    int version() const;       // the bound protocol version, 0 if unavailable
    // For diagnostics outside a Wayland application (--dump runs off-screen):
    // the version of the interface the compositor at $WAYLAND_DISPLAY offers
    // this process, 0 if none, -1 if there is no Wayland compositor.
    static int advertisedVersion();

    // 'pointer': draw the mouse pointer into the video.
    ScreencastStream *streamScreen(QScreen *screen, bool pointer);
    ScreencastStream *streamWindow(const QString &uuid, bool pointer);
    // Compositor (logical) coordinates; needs protocol version 3.
    ScreencastStream *streamRegion(const QRect &region, bool pointer);

private:
    std::unique_ptr<ScreencastPrivate> d;
};
