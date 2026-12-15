# SHADOW Screenshot — capture the screen, a monitor, a window or a region;
# annotate, save, copy.
#
# KGuiAddons (KSystemClipboard) is used when present: it sets the clipboard
# through the compositor's data-control protocol, which works without a
# focused window (needed by "shadow-screenshot --clipboard"). Without it the
# application falls back to QClipboard.
find_package(KF6GuiAddons QUIET)

# Screen recording (--record, the "Recording" mode): KWin streams the screen
# through PipeWire (Wayland protocol zkde_screencast_unstable_v1 from
# plasma-wayland-protocols), KPipeWire encodes it, a StatusNotifierItem in the
# panel's tray stops it, KIO opens the result in the video player.
find_package(KPipeWire QUIET)
find_package(KF6StatusNotifierItem QUIET)
find_package(KF6Service QUIET)
find_package(KF6KIO QUIET)
find_package(PlasmaWaylandProtocols QUIET)
find_package(Qt6 QUIET COMPONENTS WaylandClient)
find_package(PkgConfig QUIET)
if(PkgConfig_FOUND)
    pkg_check_modules(SCREENSHOT_WAYLAND_CLIENT QUIET IMPORTED_TARGET wayland-client)
endif()

shadow_add_app(shadow-screenshot
    URI org.shadow.screenshot
    SOURCES
        main.cpp
        controller.cpp controller.h
        recorder.cpp recorder.h
        screengrabber.cpp screengrabber.h
        document.cpp document.h
        annotationview.cpp annotationview.h
    QML Main.qml RegionOverlay.qml
    DESKTOP org.shadow.screenshot.desktop
    LIBS Qt6::DBus Qt6::Concurrent
)
if(KF6GuiAddons_FOUND)
    target_link_libraries(shadow-screenshot PRIVATE KF6::GuiAddons)
    target_compile_definitions(shadow-screenshot PRIVATE SHADOW_HAVE_KGUIADDONS)
else()
    message(STATUS "shadow-screenshot: KF6GuiAddons not found — clipboard needs a focused window on Wayland")
endif()
if(KPipeWire_FOUND AND KF6StatusNotifierItem_FOUND AND KF6Service_FOUND AND KF6KIO_FOUND
   AND PlasmaWaylandProtocols_FOUND AND Qt6WaylandClient_FOUND AND SCREENSHOT_WAYLAND_CLIENT_FOUND)
    target_sources(shadow-screenshot PRIVATE screencast.cpp screencast.h)
    qt6_generate_wayland_protocol_client_sources(shadow-screenshot
        FILES ${PLASMA_WAYLAND_PROTOCOLS_DIR}/zkde-screencast-unstable-v1.xml)
    target_link_libraries(shadow-screenshot PRIVATE
        K::KPipeWireRecord KF6::StatusNotifierItem KF6::Service KF6::KIOGui
        Qt6::WaylandClient Qt6::GuiPrivate PkgConfig::SCREENSHOT_WAYLAND_CLIENT)
    target_compile_definitions(shadow-screenshot PRIVATE SHADOW_HAVE_RECORDING)
else()
    message(STATUS "shadow-screenshot: KPipeWire, KF6StatusNotifierItem, KF6Service, KF6KIO, plasma-wayland-protocols "
                   "or Qt6WaylandClient not found — built without screen recording")
endif()

# Test client (not installed): reads the clipboard the way any other
# application does and writes the picture it finds to a file.
qt_add_executable(shadow-screenshot-cliptest tests/cliptest.cpp)
target_link_libraries(shadow-screenshot-cliptest PRIVATE Qt6::Gui)

# Test double (not installed) of the compositor's org.kde.KWin.ScreenShot2
# interface, for environments where KWin cannot provide it; see tests/README
# section in README.md.
qt_add_executable(shadow-screenshot-fakekwin tests/fakekwin.cpp)
target_link_libraries(shadow-screenshot-fakekwin PRIVATE Qt6::Gui Qt6::DBus)

# Test double (not installed) of the PipeWire stream KWin produces for a
# screencast (variable frame rate, BGRx in shared memory), for sessions where
# KWin cannot record: the recorder is pointed at it with
# SHADOW_SCREENSHOT_RECORD_NODE (tests/record-test.sh).
if(PkgConfig_FOUND)
    pkg_check_modules(SCREENSHOT_PIPEWIRE QUIET IMPORTED_TARGET libpipewire-0.3)
    if(SCREENSHOT_PIPEWIRE_FOUND)
        add_executable(shadow-screenshot-fakescreencast tests/fakescreencast.c)
        target_link_libraries(shadow-screenshot-fakescreencast PRIVATE PkgConfig::SCREENSHOT_PIPEWIRE)
    endif()
endif()
