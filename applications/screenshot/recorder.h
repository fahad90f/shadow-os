// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include <QElapsedTimer>
#include <QJsonObject>
#include <QObject>
#include <QPointer>
#include <QRect>
#include <QStringList>
#include <QTimer>

#include <memory>

class KStatusNotifierItem;
class PipeWireRecord;
class Screencast;
class ScreencastStream;

// Records the screen, a monitor, a window or a region to a video file.
//
// KWin produces the picture as a PipeWire stream (Wayland protocol
// zkde_screencast_unstable_v1, see screencast.h); KPipeWire's PipeWireRecord
// encodes that stream with FFmpeg into WebM (VP9, or VP8), MP4 (H.264) or an
// animated GIF. While a recording runs, a status icon in
// the panel's tray shows the elapsed time; clicking it stops the recording.
class Recorder : public QObject
{
    Q_OBJECT
    Q_PROPERTY(bool available READ available CONSTANT)
    Q_PROPERTY(QString unavailableReason READ unavailableReason CONSTANT)
    Q_PROPERTY(QStringList formats READ formats CONSTANT)
    Q_PROPERTY(bool recording READ recording NOTIFY stateChanged)
    Q_PROPERTY(int seconds READ seconds NOTIFY secondsChanged)
public:
    enum Target { Workspace, Screen, Window, Region };
    struct Request
    {
        Target target = Workspace;
        QString screenName;     // Screen
        QRect region;           // Region, compositor (logical) coordinates
        QString windowUuid;     // Window, as KWin names it
        bool pointer = false;
        QString output;         // the file; its ending (.webm .mp4 .gif) decides the format
    };

    explicit Recorder(QObject *parent = nullptr);
    ~Recorder() override;

    bool available() const { return m_unavailableReason.isEmpty(); }
    QString unavailableReason() const { return m_unavailableReason; }
    // "webm", "mp4", "gif": the formats this system can encode, best first.
    QStringList formats() const { return m_formats; }
    // The video format a file name asks for ("" for anything else).
    static QString formatForPath(const QString &path);
    static QString extensionFor(const QString &format);
    bool recording() const { return m_state != Idle; }
    bool capturing() const { return m_state == Recording; }
    int seconds() const;
    QJsonObject probe() const;

    // Starts a recording; started() follows once frames arrive, or
    // finished() with an error. Ignored while a recording runs.
    void start(const Request &request);
    // Ends the recording (or abandons one that has not begun); finished()
    // follows when the file is complete.
    void stop();
    // Lets the user click the window to record (KWin's interactive window
    // selection); answers with windowPicked().
    void pickWindow();

Q_SIGNALS:
    void started();
    // 'path' is the written file, empty if there is none; 'error' says what
    // went wrong (a file can still exist: what was recorded before KWin ended
    // the stream).
    void finished(const QString &path, const QString &error);
    void windowPicked(const QString &uuid, const QString &error, bool cancelled);
    void stateChanged();
    void secondsChanged();

private:
    enum State { Idle, Requesting, Recording, Finishing };
    void nodeReady(quint32 node);
    void encoderStateChanged();
    void streamClosed();
    void abandon(const QString &error);
    void finish();
    void showTray();
    void updateTray();
    void setState(State state);

    QString m_unavailableReason;
    QStringList m_formats;
    State m_state = Idle;
    QString m_output;
    QString m_error;
    quint32 m_testNode = 0;     // SHADOW_SCREENSHOT_RECORD_NODE: record this PipeWire node (tests)
    int m_lastSeconds = 0;
    QElapsedTimer m_elapsed;
    QTimer m_tick;
    QTimer m_startTimeout;
#ifdef SHADOW_HAVE_RECORDING
    Screencast *m_screencast = nullptr;
    std::unique_ptr<PipeWireRecord> m_record;
    QPointer<ScreencastStream> m_stream;
    QPointer<KStatusNotifierItem> m_tray;
#endif
};

// The running recording's remote control on the session bus, so that a second
// "shadow-screenshot --record" (the same shortcut pressed again) or
// "shadow-screenshot --stop" can end it: service org.shadow.screenshot.Recorder,
// object /Recorder, method Stop().
class RecordControl : public QObject
{
    Q_OBJECT
    Q_CLASSINFO("D-Bus Interface", "org.shadow.screenshot.Recorder")
public:
    static constexpr const char *Service = "org.shadow.screenshot.Recorder";
    static constexpr const char *Path = "/Recorder";

    explicit RecordControl(QObject *parent = nullptr);
    ~RecordControl() override;
    // Claims the service name; false if another process holds it (it records).
    bool claim();
    void release();
    // Asks the process that holds the service to stop. False if none does.
    static bool stopRunning(QString *output = nullptr);

public Q_SLOTS:
    Q_SCRIPTABLE void Stop() { Q_EMIT stopRequested(); }
    Q_SCRIPTABLE QString Output() const { return m_output; }

public:
    void setOutput(const QString &path) { m_output = path; }

Q_SIGNALS:
    void stopRequested();

private:
    bool m_claimed = false;
    QString m_output;
};
