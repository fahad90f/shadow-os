// SPDX-License-Identifier: GPL-3.0-or-later
#include "recorder.h"

#include <QDBusConnection>
#include <QDBusConnectionInterface>
#include <QDBusMessage>
#include <QDBusPendingCallWatcher>
#include <QDBusPendingReply>
#include <QDBusReply>
#include <QDir>
#include <QFileInfo>
#include <QGuiApplication>
#include <QIcon>
#include <QJsonArray>
#include <QPainter>
#include <QPixmap>
#include <QScreen>

#ifdef SHADOW_HAVE_RECORDING
#include "screencast.h"

#include <KStatusNotifierItem>
#include <PipeWireRecord>
#include <QMenu>
#endif

using namespace Qt::StringLiterals;

namespace {
QRect virtualGeometry()
{
    QRect all;
    const auto screens = QGuiApplication::screens();
    for (const QScreen *s : screens)
        all |= s->geometry();
    return all;
}

QString clock(int seconds)
{
    return seconds >= 3600 ? u"%1:%2:%3"_s.arg(seconds / 3600).arg(seconds / 60 % 60, 2, 10, QChar(u'0')).arg(seconds % 60, 2, 10, QChar(u'0'))
                           : u"%1:%2"_s.arg(seconds / 60).arg(seconds % 60, 2, 10, QChar(u'0'));
}

#ifdef SHADOW_HAVE_RECORDING
using Encoder = PipeWireBaseEncodedStream::Encoder;

Encoder encoderFor(const QString &format, const QList<Encoder> &available)
{
    const QList<Encoder> wanted = format == "webm"_L1 ? QList<Encoder>{Encoder::VP9, Encoder::VP8}
        : format == "mp4"_L1                         ? QList<Encoder>{Encoder::H264Main, Encoder::H264Baseline}
        : format == "gif"_L1                         ? QList<Encoder>{Encoder::Gif}
                                                     : QList<Encoder>{};
    for (Encoder e : wanted) {
        if (available.contains(e))
            return e;
    }
    return Encoder::NoEncoder;
}

QString encoderName(Encoder e)
{
    switch (e) {
    case Encoder::VP8: return u"VP8"_s;
    case Encoder::VP9: return u"VP9"_s;
    case Encoder::H264Main: return u"H.264 (main)"_s;
    case Encoder::H264Baseline: return u"H.264 (baseline)"_s;
    case Encoder::WebP: return u"WebP"_s;
    case Encoder::Gif: return u"GIF"_s;
    default: return u"none"_s;
    }
}

// A red recording dot: the tray icon does not depend on the icon theme.
QIcon recordIcon()
{
    QIcon icon;
    for (int size : {16, 22, 24, 32, 48, 64}) {
        QPixmap pixmap(size, size);
        pixmap.fill(Qt::transparent);
        QPainter p(&pixmap);
        p.setRenderHint(QPainter::Antialiasing);
        p.setPen(Qt::NoPen);
        p.setBrush(QColor(0xe5, 0x48, 0x4d));
        const qreal m = size * 0.14;
        p.drawEllipse(QRectF(m, m, size - 2 * m, size - 2 * m));
        icon.addPixmap(pixmap);
    }
    return icon;
}
#endif
} // namespace

QString Recorder::formatForPath(const QString &path)
{
    const QString suffix = QFileInfo(path).suffix().toLower();
    if (suffix == "webm"_L1 || suffix == "mp4"_L1 || suffix == "gif"_L1)
        return suffix;
    return {};
}

QString Recorder::extensionFor(const QString &format)
{
    return format;
}

Recorder::Recorder(QObject *parent)
    : QObject(parent)
{
    m_tick.setInterval(1000);
    connect(&m_tick, &QTimer::timeout, this, [this] {
        Q_EMIT secondsChanged();
        updateTray();
    });
    m_startTimeout.setSingleShot(true);
    m_startTimeout.setInterval(15000);

#ifdef SHADOW_HAVE_RECORDING
    bool ok = false;
    m_testNode = qEnvironmentVariableIntValue("SHADOW_SCREENSHOT_RECORD_NODE", &ok);
    if (!ok)
        m_testNode = 0;
    m_screencast = new Screencast(this);
    m_record = std::make_unique<PipeWireRecord>();
    const QList<Encoder> encoders = m_record->suggestedEncoders();
    // Animated WebP is not offered: KPipeWire 6.3 feeds FFmpeg's still-image
    // "libwebp" encoder, which rejects the frames ("Error sending a frame for
    // encoding: Invalid argument"); no file is written. See README.md.
    for (const char *f : {"webm", "mp4", "gif"}) {
        if (encoderFor(QString::fromLatin1(f), encoders) != Encoder::NoEncoder)
            m_formats << QString::fromLatin1(f);
    }
    if (!QGuiApplication::platformName().startsWith("wayland"_L1) && !m_testNode)
        m_unavailableReason = tr("Screen recording needs the Shadow Horizon (Wayland) session.");
    else if (!m_screencast->isAvailable() && !m_testNode)
        m_unavailableReason = tr("KWin does not offer screen recording to this application (Wayland interface "
                                 "zkde_screencast_unstable_v1). KWin provides it only while PipeWire is running.");
    else if (m_formats.isEmpty())
        m_unavailableReason = tr("No video encoder is installed (FFmpeg with libvpx, x264, GIF or WebP).");

    connect(m_record.get(), &PipeWireBaseEncodedStream::stateChanged, this, &Recorder::encoderStateChanged);
    connect(m_record.get(), &PipeWireBaseEncodedStream::errorFound, this, [this](const QString &error) {
        if (m_error.isEmpty())
            m_error = error;
        if (m_state == Requesting)
            abandon(error);
        else if (m_state == Recording)
            stop();
    });
    connect(&m_startTimeout, &QTimer::timeout, this, [this] {
        if (m_state == Requesting)
            abandon(tr("The compositor did not deliver a picture to record."));
    });
#else
    m_unavailableReason = tr("This build of Screenshot has no screen recording (KPipeWire was not available when it was compiled).");
#endif
}

Recorder::~Recorder()
{
#ifdef SHADOW_HAVE_RECORDING
    // The encoder reports a last state change while it is destroyed; this
    // object must not hear it any more (its members are going away).
    if (m_record)
        m_record->disconnect(this);
    m_tick.stop();
    delete m_tray;
    delete m_stream;
    m_record.reset();
#endif
}

int Recorder::seconds() const
{
    return m_state == Recording ? int(m_elapsed.elapsed() / 1000) : m_lastSeconds;
}

QJsonObject Recorder::probe() const
{
    QJsonObject o;
    bool usable = available();
    QString reason = m_unavailableReason;
    o["formats"_L1] = QJsonArray::fromStringList(m_formats);
#ifdef SHADOW_HAVE_RECORDING
    // --dump runs off-screen: ask the compositor directly what it offers.
    const int version = QGuiApplication::platformName().startsWith("wayland"_L1) ? m_screencast->version() : Screencast::advertisedVersion();
    o["screencastInterface"_L1] = version > 0 ? u"zkde_screencast_unstable_v1 version %1"_s.arg(version)
        : version == 0                       ? u"not offered by the compositor"_s
                                             : u"no Wayland compositor ($WAYLAND_DISPLAY)"_s;
    if (!QGuiApplication::platformName().startsWith("wayland"_L1) && !m_testNode) {
        usable = version > 0 && !m_formats.isEmpty();
        reason = version < 0 ? tr("Screen recording needs the Shadow Horizon (Wayland) session.")
            : version == 0   ? tr("KWin does not offer screen recording to this application (Wayland interface "
                                  "zkde_screencast_unstable_v1). KWin provides it only while PipeWire is running.")
            : m_formats.isEmpty() ? tr("No video encoder is installed (FFmpeg with libvpx, x264, GIF or WebP).")
                                  : QString();
    }
    QJsonArray encoders;
    for (Encoder e : m_record->suggestedEncoders())
        encoders << encoderName(e);
    o["encoders"_L1] = encoders;
    if (m_testNode)
        o["testNode"_L1] = int(m_testNode);
#endif
    o["available"_L1] = usable;
    if (!usable)
        o["unavailableReason"_L1] = reason;
    return o;
}

void Recorder::setState(State state)
{
    if (m_state == state)
        return;
    m_state = state;
    Q_EMIT stateChanged();
}

void Recorder::start(const Request &request)
{
#ifdef SHADOW_HAVE_RECORDING
    if (m_state != Idle)
        return;
    m_error.clear();
    m_lastSeconds = 0;
    m_output = request.output;
    const QString format = formatForPath(request.output);
    const Encoder encoder = encoderFor(format, m_record->suggestedEncoders());
    setState(Requesting);
    if (encoder == Encoder::NoEncoder) {
        abandon(tr("This system cannot write %1 videos.").arg(format.isEmpty() ? QFileInfo(request.output).suffix() : format.toUpper()));
        return;
    }
    const QFileInfo info(request.output);
    if (!QDir().mkpath(info.absolutePath())) {
        abandon(tr("The folder “%1” could not be created.").arg(info.absolutePath()));
        return;
    }
    m_record->setEncoder(encoder);
    m_record->setOutput(info.absoluteFilePath());
    m_output = info.absoluteFilePath();
    m_startTimeout.start();

    if (m_testNode) {
        QTimer::singleShot(0, this, [this] { nodeReady(m_testNode); });
        return;
    }

    ScreencastStream *stream = nullptr;
    QString why;
    switch (request.target) {
    case Screen: {
        QScreen *screen = nullptr;
        const auto screens = QGuiApplication::screens();
        for (QScreen *s : screens) {
            if (s->name() == request.screenName)
                screen = s;
        }
        stream = m_screencast->streamScreen(screen, request.pointer);
        why = tr("There is no monitor named “%1”.").arg(request.screenName);
        break;
    }
    case Workspace: {
        const auto screens = QGuiApplication::screens();
        if (screens.size() == 1) {
            stream = m_screencast->streamScreen(screens.constFirst(), request.pointer);
        } else {
            stream = m_screencast->streamRegion(virtualGeometry(), request.pointer);
            why = tr("Recording all monitors at once needs a newer KWin; record one monitor instead.");
        }
        break;
    }
    case Window:
        stream = m_screencast->streamWindow(request.windowUuid, request.pointer);
        why = tr("No window was chosen.");
        break;
    case Region:
        stream = m_screencast->streamRegion(request.region, request.pointer);
        why = request.region.isEmpty() ? tr("The selected area is empty.") : tr("Recording a region needs a newer KWin.");
        break;
    }
    if (!stream) {
        abandon(why);
        return;
    }
    m_stream = stream;
    connect(stream, &ScreencastStream::created, this, &Recorder::nodeReady);
    connect(stream, &ScreencastStream::failed, this, [this](const QString &error) {
        if (m_state == Requesting)
            abandon(error.isEmpty() ? tr("KWin could not start the recording.") : error);
        else if (m_state == Recording) {
            m_error = error;
            stop();
        }
    });
    connect(stream, &ScreencastStream::closed, this, &Recorder::streamClosed);
#else
    Q_UNUSED(request)
    Q_EMIT finished({}, m_unavailableReason);
#endif
}

void Recorder::nodeReady(quint32 node)
{
#ifdef SHADOW_HAVE_RECORDING
    if (m_state != Requesting)
        return;
    m_record->setNodeId(node);
    m_record->start();
#else
    Q_UNUSED(node)
#endif
}

void Recorder::encoderStateChanged()
{
#ifdef SHADOW_HAVE_RECORDING
    switch (m_record->state()) {
    case PipeWireBaseEncodedStream::Recording:
        if (m_state != Requesting)
            return;
        m_startTimeout.stop();
        m_elapsed.start();
        m_tick.start();
        setState(Recording);
        showTray();
        Q_EMIT started();
        Q_EMIT secondsChanged();
        break;
    case PipeWireBaseEncodedStream::Rendering:
        if (m_state == Recording) {
            m_lastSeconds = int(m_elapsed.elapsed() / 1000);
            m_tick.stop();
        }
        setState(Finishing);
        updateTray();
        break;
    case PipeWireBaseEncodedStream::Idle:
        if (m_state == Recording) {
            m_lastSeconds = int(m_elapsed.elapsed() / 1000);
            m_tick.stop();
            setState(Finishing);
        }
        if (m_state == Finishing)
            finish();
        else if (m_state == Requesting)
            abandon(m_error.isEmpty() ? tr("The video encoder could not be started.") : m_error);
        break;
    }
#endif
}

void Recorder::streamClosed()
{
    if (m_state == Requesting) {
        abandon(tr("KWin ended the stream before the recording began."));
        return;
    }
    if (m_state == Recording) {
        m_error = tr("The recording ended early: the recorded window was closed or a monitor changed.");
        stop();
    }
}

void Recorder::stop()
{
#ifdef SHADOW_HAVE_RECORDING
    if (m_state == Requesting) {
        if (m_record->state() != PipeWireBaseEncodedStream::Idle) {
            // The encoder is starting: let it finish, then nothing is kept.
            m_error = tr("The recording was stopped before it began.");
            m_record->stop();
            return;
        }
        abandon(tr("The recording was stopped before it began."));
        return;
    }
    if (m_state == Recording)
        m_record->stop();
#endif
}

void Recorder::abandon(const QString &error)
{
#ifdef SHADOW_HAVE_RECORDING
    m_startTimeout.stop();
    if (m_stream)
        m_stream->deleteLater();
    m_stream = nullptr;
    if (m_record->state() != PipeWireBaseEncodedStream::Idle) {
        m_error = error;
        m_record->stop();       // finished() follows from encoderStateChanged()
        return;
    }
    // A file the encoder may have begun is of no use.
    if (!m_output.isEmpty() && QFileInfo(m_output).exists() && QFileInfo(m_output).size() < 1024)
        QFile::remove(m_output);
#endif
    setState(Idle);
    Q_EMIT finished({}, error);
}

void Recorder::finish()
{
#ifdef SHADOW_HAVE_RECORDING
    delete m_tray;
    if (m_stream)
        m_stream->deleteLater();
    m_stream = nullptr;
#endif
    m_tick.stop();
    const QFileInfo info(m_output);
    const bool written = info.exists() && info.size() > 0;
    setState(Idle);
    Q_EMIT secondsChanged();
    if (!written) {
        Q_EMIT finished({}, m_error.isEmpty() ? tr("No video was written: no picture arrived from the compositor.") : m_error);
        return;
    }
    Q_EMIT finished(m_output, m_error);
}

void Recorder::showTray()
{
#ifdef SHADOW_HAVE_RECORDING
    if (m_tray)
        return;
    m_tray = new KStatusNotifierItem(u"org.shadow.screenshot.recording"_s, this);
    m_tray->setCategory(KStatusNotifierItem::ApplicationStatus);
    m_tray->setStatus(KStatusNotifierItem::Active);
    m_tray->setTitle(tr("Screen recording"));
    m_tray->setIconByPixmap(recordIcon());
    m_tray->setStandardActionsEnabled(false);
    QAction *stopAction = m_tray->contextMenu()->addAction(QIcon::fromTheme(u"media-playback-stop"_s), tr("Stop recording"));
    connect(stopAction, &QAction::triggered, this, &Recorder::stop);
    connect(m_tray, &KStatusNotifierItem::activateRequested, this, [this] { stop(); });
    connect(m_tray, &KStatusNotifierItem::secondaryActivateRequested, this, [this] { stop(); });
    updateTray();
#endif
}

void Recorder::updateTray()
{
#ifdef SHADOW_HAVE_RECORDING
    if (!m_tray)
        return;
    if (m_state == Finishing) {
        m_tray->setToolTip(recordIcon(), tr("Saving the recording…"), QFileInfo(m_output).fileName());
        return;
    }
    m_tray->setToolTip(recordIcon(), tr("Recording · %1").arg(clock(seconds())), tr("Click to stop and save the video"));
#endif
}

void Recorder::pickWindow()
{
    QDBusMessage message = QDBusMessage::createMethodCall(u"org.kde.KWin"_s, u"/KWin"_s, u"org.kde.KWin"_s, u"queryWindowInfo"_s);
    // KWin answers when the user has clicked a window (or pressed Escape).
    auto *watcher = new QDBusPendingCallWatcher(QDBusConnection::sessionBus().asyncCall(message, 10 * 60 * 1000), this);
    connect(watcher, &QDBusPendingCallWatcher::finished, this, [this](QDBusPendingCallWatcher *self) {
        self->deleteLater();
        const QDBusPendingReply<QVariantMap> reply = *self;
        if (reply.isError()) {
            const QDBusError error = reply.error();
            if (error.name() == "org.kde.KWin.Error.UserCancel"_L1)
                Q_EMIT windowPicked({}, tr("The window selection was cancelled."), true);
            else
                Q_EMIT windowPicked({}, tr("KWin could not let you choose a window: %1").arg(error.message()), false);
            return;
        }
        const QString uuid = reply.value().value(u"uuid"_s).toString();
        if (uuid.isEmpty())
            Q_EMIT windowPicked({}, tr("No window was chosen."), true);
        else
            Q_EMIT windowPicked(uuid, {}, false);
    });
}

// ---- RecordControl ---------------------------------------------------------------

RecordControl::RecordControl(QObject *parent)
    : QObject(parent)
{
}

RecordControl::~RecordControl()
{
    release();
}

bool RecordControl::claim()
{
    if (m_claimed)
        return true;
    QDBusConnection bus = QDBusConnection::sessionBus();
    if (!bus.isConnected())
        return true;        // nothing to coordinate with
    if (!bus.registerService(QString::fromLatin1(Service)))
        return false;
    bus.registerObject(QString::fromLatin1(Path), this, QDBusConnection::ExportScriptableSlots);
    m_claimed = true;
    return true;
}

void RecordControl::release()
{
    if (!m_claimed)
        return;
    QDBusConnection bus = QDBusConnection::sessionBus();
    bus.unregisterObject(QString::fromLatin1(Path));
    bus.unregisterService(QString::fromLatin1(Service));
    m_claimed = false;
}

bool RecordControl::stopRunning(QString *output)
{
    QDBusConnection bus = QDBusConnection::sessionBus();
    if (!bus.isConnected() || !bus.interface() || !bus.interface()->isServiceRegistered(QString::fromLatin1(Service)))
        return false;
    const QString service = QString::fromLatin1(Service), path = QString::fromLatin1(Path), iface = QString::fromLatin1(Service);
    if (output) {
        const QDBusReply<QString> reply = bus.call(QDBusMessage::createMethodCall(service, path, iface, u"Output"_s), QDBus::Block, 3000);
        *output = reply.isValid() ? reply.value() : QString();
    }
    const QDBusMessage reply = bus.call(QDBusMessage::createMethodCall(service, path, iface, u"Stop"_s), QDBus::Block, 3000);
    return reply.type() != QDBusMessage::ErrorMessage;
}
