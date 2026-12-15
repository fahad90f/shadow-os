// SPDX-License-Identifier: GPL-3.0-or-later
#include "screencast.h"

#include "qwayland-zkde-screencast-unstable-v1.h"

#include <QGuiApplication>
#include <QScreen>
#include <QtWaylandClient/QWaylandClientExtensionTemplate>
#include <qpa/qplatformnativeinterface.h>

#include <wayland-client.h>

#include <algorithm>
#include <cstring>

namespace {
// Versions this client understands: 3 brought stream_region, 5 lets the
// compositor pick the scale of a region (scale 0). Version 6 only adds an
// object serial next to the node id, which is not needed here.
constexpr int kVersion = 5;

uint32_t pointerMode(bool pointer)
{
    return pointer ? QtWayland::zkde_screencast_unstable_v1::pointer_embedded
                   : QtWayland::zkde_screencast_unstable_v1::pointer_hidden;
}
} // namespace

class ScreencastStreamPrivate : public QtWayland::zkde_screencast_stream_unstable_v1
{
public:
    explicit ScreencastStreamPrivate(ScreencastStream *owner)
        : q(owner)
    {
    }
    ~ScreencastStreamPrivate() override
    {
        if (isInitialized())
            close();
    }

protected:
    void zkde_screencast_stream_unstable_v1_created(uint32_t node) override
    {
        q->m_nodeId = node;
        Q_EMIT q->created(node);
    }
    void zkde_screencast_stream_unstable_v1_failed(const QString &error) override
    {
        Q_EMIT q->failed(error);
    }
    void zkde_screencast_stream_unstable_v1_closed() override
    {
        Q_EMIT q->closed();
    }

private:
    ScreencastStream *const q;
};

ScreencastStream::ScreencastStream(QObject *parent)
    : QObject(parent)
    , d(std::make_unique<ScreencastStreamPrivate>(this))
{
}

ScreencastStream::~ScreencastStream() = default;

class ScreencastPrivate : public QWaylandClientExtensionTemplate<ScreencastPrivate>, public QtWayland::zkde_screencast_unstable_v1
{
public:
    ScreencastPrivate()
        : QWaylandClientExtensionTemplate<ScreencastPrivate>(kVersion)
    {
        // The globals are known once the platform plug-in has connected,
        // which has happened before any application code runs.
        initialize();
    }
    ~ScreencastPrivate() override
    {
        if (isInitialized())
            destroy();
    }
};

Screencast::Screencast(QObject *parent)
    : QObject(parent)
{
    if (QGuiApplication::platformName().startsWith(QLatin1String("wayland")))
        d = std::make_unique<ScreencastPrivate>();
}

Screencast::~Screencast() = default;

bool Screencast::isAvailable() const
{
    return d && d->isInitialized();
}

int Screencast::version() const
{
    return isAvailable() ? std::min<int>(kVersion, d->QWaylandClientExtension::version()) : 0;
}

int Screencast::advertisedVersion()
{
    wl_display *display = wl_display_connect(nullptr);
    if (!display)
        return -1;
    int version = 0;
    static const wl_registry_listener listener = {
        [](void *data, wl_registry *, uint32_t, const char *interface, uint32_t v) {
            if (std::strcmp(interface, "zkde_screencast_unstable_v1") == 0)
                *static_cast<int *>(data) = int(v);
        },
        [](void *, wl_registry *, uint32_t) {},
    };
    wl_registry *registry = wl_display_get_registry(display);
    wl_registry_add_listener(registry, &listener, &version);
    wl_display_roundtrip(display);
    wl_registry_destroy(registry);
    wl_display_disconnect(display);
    return version;
}

ScreencastStream *Screencast::streamScreen(QScreen *screen, bool pointer)
{
    if (!isAvailable() || !screen)
        return nullptr;
    auto *output = static_cast<struct ::wl_output *>(
        QGuiApplication::platformNativeInterface()->nativeResourceForScreen("output", screen));
    if (!output)
        return nullptr;
    auto *stream = new ScreencastStream(this);
    stream->d->init(d->stream_output(output, pointerMode(pointer)));
    return stream;
}

ScreencastStream *Screencast::streamWindow(const QString &uuid, bool pointer)
{
    if (!isAvailable() || uuid.isEmpty())
        return nullptr;
    auto *stream = new ScreencastStream(this);
    stream->d->init(d->stream_window(uuid, pointerMode(pointer)));
    return stream;
}

ScreencastStream *Screencast::streamRegion(const QRect &region, bool pointer)
{
    if (version() < 3 || region.isEmpty())
        return nullptr;
    // Scale 0 (version 5): the compositor records at the highest scale of the
    // monitors the region touches. Older versions need the factor given.
    qreal scale = 0;
    if (version() < 5) {
        scale = 1;
        const auto screens = QGuiApplication::screens();
        for (const QScreen *s : screens) {
            if (s->geometry().intersects(region))
                scale = std::max(scale, s->devicePixelRatio());
        }
    }
    auto *stream = new ScreencastStream(this);
    stream->d->init(d->stream_region(region.x(), region.y(), uint32_t(region.width()), uint32_t(region.height()),
                                     wl_fixed_from_double(scale), pointerMode(pointer)));
    return stream;
}
