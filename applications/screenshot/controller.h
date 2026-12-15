// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include "document.h"
#include "recorder.h"
#include "screengrabber.h"

#include <QImage>
#include <QObject>
#include <QPointer>
#include <QQmlEngine>
#include <QQuickPaintedItem>
#include <QVariantList>

class QMimeData;

// Process exit codes of the non-interactive mode (documented in --help and README.md).
namespace ExitCode {
enum {
    Ok = 0,
    CaptureFailed = 1,      // no usable capture back-end, or the compositor refused
    Usage = 2,              // invalid command line
    Cancelled = 3,          // the user cancelled the region / window selection
    WriteFailed = 4,        // the output file could not be written
    ClipboardFailed = 5,    // the clipboard could not be set
    NotRecording = 6,       // --stop: no recording is running
};
}

struct CliOptions
{
    bool nonInteractive = false;    // --output and/or --clipboard: no result window
    QString output;
    bool clipboard = false;
    int statusFd = -1;              // --clipboard: where the waiting parent process gets the exit code
    int duration = 0;               // --record --duration: stop after this many seconds (0: when asked to)
};

// Drives a capture from request to result: hiding the window, the delay, the
// frozen-screen region selection, and what happens with the picture
// afterwards (result window, or file / clipboard in non-interactive mode).
// The same for a screen recording (kind "record"): what to record is chosen
// the same way, then Recorder writes the video until it is stopped.
class Controller : public QObject
{
    Q_OBJECT
    Q_PROPERTY(Document *document READ document CONSTANT)
    Q_PROPERTY(bool busy READ busy NOTIFY stateChanged)
    Q_PROPERTY(bool windowVisible READ windowVisible NOTIFY stateChanged)
    Q_PROPERTY(bool selectingRegion READ selectingRegion NOTIFY stateChanged)
    Q_PROPERTY(QString error READ error NOTIFY stateChanged)
    Q_PROPERTY(QString backend READ backend NOTIFY stateChanged)
    // "shot" (a picture) | "record" (a video)
    Q_PROPERTY(QString kind READ kind WRITE setKind NOTIFY settingsChanged)
    // "full" | "monitor" | "window" | "pick" | "region" (a recording: "window" is "pick")
    Q_PROPERTY(QString mode READ mode WRITE setMode NOTIFY settingsChanged)
    Q_PROPERTY(int delay READ delay WRITE setDelay NOTIFY settingsChanged)
    Q_PROPERTY(bool includePointer READ includePointer WRITE setIncludePointer NOTIFY settingsChanged)
    Q_PROPERTY(QString monitor READ monitor WRITE setMonitor NOTIFY settingsChanged)
    Q_PROPERTY(QVariantList screens READ screens NOTIFY screensChanged)
    Q_PROPERTY(QStringList formats READ formats CONSTANT)
    Q_PROPERTY(QString format READ format WRITE setFormat NOTIFY settingsChanged)
    Q_PROPERTY(QString savedPath READ savedPath NOTIFY savedChanged)
    Q_PROPERTY(QString saveDirectory READ saveDirectory CONSTANT)
    Q_PROPERTY(bool holdsClipboard READ holdsClipboard NOTIFY clipboardChanged)
    // The region selection shows a frozen picture of the screen (else the
    // live screen through a transparent overlay).
    Q_PROPERTY(bool frozenShown READ frozenShown NOTIFY stateChanged)
    // ---- recording
    Q_PROPERTY(Recorder *recorder READ recorder CONSTANT)
    Q_PROPERTY(QString videoFormat READ videoFormat WRITE setVideoFormat NOTIFY settingsChanged)
    Q_PROPERTY(QString videoDirectory READ videoDirectory CONSTANT)
    Q_PROPERTY(QString videoPath READ videoPath NOTIFY videoChanged)       // the last recording
    Q_PROPERTY(int videoSeconds READ videoSeconds NOTIFY videoChanged)
    Q_PROPERTY(qint64 videoBytes READ videoBytes NOTIFY videoChanged)
    Q_PROPERTY(QString videoError READ videoError NOTIFY stateChanged)     // why the last recording failed
public:
    explicit Controller(QObject *parent = nullptr);
    static Controller *instance() { return s_instance; }

    Document *document() { return &m_document; }
    bool busy() const { return m_busy; }
    bool windowVisible() const { return m_windowVisible; }
    bool selectingRegion() const { return m_selecting; }
    QString error() const { return m_error; }
    QString backend() const { return m_backend; }
    QString kind() const { return m_kind; }
    void setKind(const QString &kind);
    QString mode() const { return m_mode; }
    void setMode(const QString &mode);
    int delay() const { return m_delay; }
    void setDelay(int seconds);
    bool includePointer() const { return m_pointer; }
    void setIncludePointer(bool on);
    QString monitor() const { return m_monitor; }
    void setMonitor(const QString &name);
    QVariantList screens() const;
    QStringList formats() const { return m_formats; }
    QString format() const { return m_format; }
    void setFormat(const QString &format);
    QString savedPath() const { return m_savedPath; }
    QString saveDirectory() const;
    bool holdsClipboard() const { return m_holdsClipboard; }
    const QImage &frozen() const { return m_frozen; }
    bool frozenShown() const { return !m_frozen.isNull(); }
    Recorder *recorder() { return &m_recorder; }
    QString videoFormat() const { return m_videoFormat; }
    void setVideoFormat(const QString &format);
    QString videoDirectory() const;
    QString videoPath() const { return m_videoPath; }
    int videoSeconds() const { return m_videoSeconds; }
    qint64 videoBytes() const { return m_videoBytes; }
    QString videoError() const { return m_videoError; }

    void setCli(const CliOptions &cli) { m_cli = cli; }
    // First capture of this process. In interactive mode the window appears
    // when the capture is done.
    void start();

    // Write 'image' to 'path' in the format named by the file extension.
    // Returns an empty string on success, otherwise the reason.
    static QString writeImage(const QImage &image, const QString &path);
    static QStringList writableFormats();

    // A fresh "<Pictures>/Screenshots/Screenshot_<date>_<time>.<format>" that does not exist yet.
    Q_INVOKABLE QString suggestedPath() const;
    Q_INVOKABLE void capture();
    Q_INVOKABLE bool save();
    Q_INVOKABLE bool saveAs(const QString &path);
    Q_INVOKABLE bool copyToClipboard();
    Q_INVOKABLE void openFolder();
    // Region selection, in compositor (logical) coordinates.
    Q_INVOKABLE void finishRegion(qreal x, qreal y, qreal width, qreal height);
    Q_INVOKABLE void cancelRegion();
    // The result window was closed: quit, unless this process still has to
    // serve the clipboard content to other applications.
    Q_INVOKABLE void windowClosed();
    // Put a (not yet shown) selection window on the monitor with this name.
    Q_INVOKABLE void assignScreen(QObject *window, const QString &screenName);

    // ---- recording
    // Starts a recording of what 'mode' names (after the selection and the
    // delay); while one runs, stops it.
    Q_INVOKABLE void record();
    // Ends the running recording, or abandons one that has not begun yet.
    Q_INVOKABLE void stopRecording();
    // A fresh "<Videos>/Screencasts/Screencast_<date>_<time>.<format>".
    Q_INVOKABLE QString suggestedVideoPath() const;
    Q_INVOKABLE void playVideo();
    // Moves the recording to 'path' (same format: a video is not converted).
    Q_INVOKABLE bool saveVideoAs(const QString &path);
    Q_INVOKABLE bool copyVideo();
    Q_INVOKABLE bool trashVideo();

Q_SIGNALS:
    void stateChanged();
    void settingsChanged();
    void screensChanged();
    void savedChanged();
    void clipboardChanged();
    void videoChanged();
    // For the toaster: kind is "success" | "danger" | "info".
    void message(const QString &text, const QString &kind);

private:
    void grabNow();
    void grabFinished(const QImage &image, const QString &error, bool cancelled, const QString &backend);
    void recordGrabFinished(const QImage &image, const QString &backend);
    void deliver(const QImage &image);
    void fail(const QString &error, int exitCode);
    void exitCli(int code);
    bool setClipboard(const QImage &image);
    void setClipboardData(QMimeData *mime);
    void clipboardLost();
    void prepareRecording();
    void scheduleRecording(int milliseconds);
    void beginRecording();
    void recordingStarted();
    void recordingFinished(const QString &path, const QString &error);
    void windowPicked(const QString &uuid, const QString &error, bool cancelled);

    static Controller *s_instance;
    Document m_document;
    ScreenGrabber m_grabber;
    Recorder m_recorder;
    RecordControl m_control;
    CliOptions m_cli;
    QImage m_frozen;
    bool m_busy = false;
    bool m_windowVisible = false;
    bool m_selecting = false;
    bool m_windowClosed = false;
    bool m_windowShown = false;     // the result window has been on screen in this process
    QString m_error;
    QString m_backend;
    QString m_kind = QStringLiteral("shot");
    QString m_mode = QStringLiteral("full");
    int m_delay = 0;
    bool m_pointer = false;
    QString m_monitor;
    QStringList m_formats;
    QString m_format = QStringLiteral("png");
    QString m_savedPath;
    const QMimeData *m_clipboardData = nullptr;    // only compared, never dereferenced
    bool m_holdsClipboard = false;
    // recording
    bool m_recordFlow = false;      // a recording is being prepared, runs or is being finished
    bool m_recordStarted = false;
    bool m_recordCancelled = false;
    QRect m_recordRegion;
    QString m_recordWindow;
    QTimer *m_recordDelay = nullptr;
    QString m_videoFormat;
    QString m_videoPath;
    int m_videoSeconds = 0;
    qint64 m_videoBytes = 0;
    QString m_videoError;
};

// One screen's part of the frozen capture, shown full-screen while the user
// selects a region.
class FrozenView : public QQuickPaintedItem
{
    Q_OBJECT
    QML_ELEMENT
    // Geometry of the screen this item covers, compositor coordinates.
    Q_PROPERTY(QRectF screenGeometry MEMBER m_geometry NOTIFY screenGeometryChanged)
public:
    explicit FrozenView(QQuickItem *parent = nullptr);
    void paint(QPainter *painter) override;
Q_SIGNALS:
    void screenGeometryChanged();
private:
    QRectF m_geometry;
};
