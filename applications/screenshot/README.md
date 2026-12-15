# SHADOW Screenshot (`shadow-screenshot`, org.shadow.screenshot)

Captures the whole screen, one monitor, a window or a region selected with
the mouse; then shows the picture in a window where it can be annotated
(crop, arrow, rectangle, text, pixelate — with undo/redo), saved (PNG, JPEG,
WebP), copied to the clipboard, and its folder opened. Also a non-interactive
command for scripts and shortcuts. The desktop shell binds **Print** to
`shadow-screenshot` and **Meta+Shift+S** to `shadow-screenshot --region`.

It also **records the screen** ([Screen recording](#screen-recording)): the
window's **Screenshot | Recording** switch, or `--record`, with the same
choices (full screen, monitor, a window, a region; delay; pointer) and a video
format (WebM, MP4, GIF). The shell binds **Meta+Shift+R** to record a region
and **Meta+Alt+R** to record the whole screen; the same keys again stop it.

## How it works

| What | Source |
|---|---|
| Pixels | KWin's D-Bus interface `org.kde.KWin.ScreenShot2` on `org.kde.KWin`, object `/org/kde/KWin/ScreenShot2`: `CaptureWorkspace` (all screens; `CaptureArea` over the virtual geometry if the compositor predates it), `CaptureScreen(name)`, `CaptureActiveWindow`, `CaptureInteractive(0)` (KWin lets the user click a window). The application passes the write end of a pipe; KWin replies with `width/height/stride/format/scale` and writes the raw pixels into the pipe (`screengrabber.cpp`). Options sent: `include-cursor`, `native-resolution`, for windows `include-decoration`. |
| Authorisation | KWin serves only applications whose installed `.desktop` file lists the interface: `X-KDE-DBUS-Restricted-Interfaces=org.kde.KWin.ScreenShot2` (in `org.shadow.screenshot.desktop`). |
| Fall-back | Only if KWin's interface cannot be used: `org.freedesktop.portal.Screenshot.Screenshot` (xdg-desktop-portal). It delivers the whole workspace; monitor/region are cut out of it, single windows are not possible. |
| Region | The whole workspace is captured first ("frozen"), then `RegionOverlay.qml` shows that picture full-screen on every monitor; dragging selects, releasing confirms, Esc/right button cancels. The result is cut out of the frozen picture, so the overlay itself is never in it. |
| Monitors | `QGuiApplication::screens()` (names as KWin reports them); `--list-monitors`. |
| Clipboard | `KSystemClipboard` (KGuiAddons), i.e. the compositor's data-control protocol, offering `image/png`. On Wayland the content lives in the process that copied it, so the process stays (without a window) until another application replaces the clipboard; `--clipboard` forks before Qt starts so the command returns at once while the child keeps serving. Built without KGuiAddons it falls back to `QClipboard` (needs a focused window). |
| Saving | `QImageWriter`; only formats the installed Qt plug-ins can write are offered. Default `<Pictures>/Screenshots/Screenshot_YYYY-MM-DD_HH-MM-SS.png` (never overwrites: `_2`, `_3`…). "Save as…" takes a path; the ending decides the format. |
| Open folder | `shadow-files <dir>` if installed, otherwise `QDesktopServices::openUrl`. |

Annotations are drawn into the image itself (`document.cpp`), so what is
shown is what is saved/copied; the live preview uses the same painting code.

## Screen recording

| What | How |
|---|---|
| Picture | KWin's Wayland protocol `zkde_screencast_unstable_v1` (plasma-wayland-protocols; `screencast.cpp`): `stream_output` for a monitor (and for "full screen" with one monitor), `stream_region` for a region and for all monitors at once (version ≥ 3; scale 0 from version 5 lets KWin choose the monitors' highest scale), `stream_window` with the window's id for a window. KWin answers with a PipeWire node. Pointer: `embedded` or `hidden`. |
| Authorisation | KWin offers the interface only to applications whose `.desktop` file lists it: `X-KDE-Wayland-Interfaces=…,zkde_screencast_unstable_v1` (in `org.shadow.screenshot.desktop`). |
| Encoding | KPipeWire's `PipeWireRecord` (`libkpipewirerecord6`): reads the node, encodes with FFmpeg and writes the file while it records — WebM (VP9, VP8 if VP9 is missing), MP4 (H.264 main or baseline), animated GIF. Only formats KPipeWire reports as available are offered. |
| What to record | as for a picture. **Region**: the frozen-picture overlay of a screenshot when a picture can be taken, otherwise a transparent overlay over the live screen; whole pixels inside the selection are recorded. **Window**: KWin's own interactive choice (`org.kde.KWin.queryWindowInfo` on the session bus — click a window, Escape cancels); "Active window" is not offered for recordings, KWin needs the window's id. **Delay** counts after the selection. The window hides before the recording starts. |
| Stopping | a red status icon in the panel's tray (`KStatusNotifierItem`; tool tip "Recording · 0:12", left click or its menu's "Stop recording" stop it); the same `--record` command again or `--stop` (the recording process owns `org.shadow.screenshot.Recorder` on the session bus, method `Stop`; one recording at a time); `--duration N`; KWin ending the stream (window closed, monitor changed — what was recorded is kept, the window says why). |
| Result | saved at once as `<Videos>/Screencasts/Screencast_YYYY-MM-DD_HH-MM-SS.<webm|mp4|gif>`; the window shows name, length, size and offers **Play** (the default video player through KIO; the message says so when none is installed), **Open folder**, **Save as…** (moves the file; the format stays), **Copy** (the file, as `text/uri-list` and `x-special/gnome-copied-files`, to paste into a folder, chat or mail), **Move to Trash** (asks first). |

Not offered: animated **WebP** — KPipeWire 6.3.90 hands the frames to FFmpeg's
still-image `libwebp` encoder, which rejects them ("Error sending a frame for
encoding: Invalid argument"), so no file would be written. No sound is recorded
(KPipeWire 6.3 has no audio recording).

## Command line

```
shadow-screenshot                  capture all screens, open the result window
shadow-screenshot --region         select a region first
  --full | --monitor NAME | --window | --region     what to capture
  --delay N        wait N seconds (0–60)      --pointer    include the mouse pointer
  --output FILE    write .png/.jpg/.webp and exit, no window
  --clipboard      copy and return, no window (a background process holds the clipboard)
  --list-monitors  print monitor names        --dump backends   JSON: which back-ends are usable

shadow-screenshot --record --region     record a region (the same command again stops it)
  --record         record a video with the choices above (--window: click the window)
  --duration N     stop after N seconds (1–86400)
  --output FILE    write .webm/.mp4/.gif (default: ~/Videos/Screencasts/…), print its path when done, no window
  --stop           stop the running recording
```

Exit codes with `--output`/`--clipboard` (and `--record --output`): **0** success · **1** capture failed
(no usable back-end, compositor refused) · **2** invalid command line ·
**3** region/window selection cancelled · **4** output file could not be
written · **5** clipboard could not be set · **6** `--stop`: no recording is running.

## Run-time dependencies (Debian packages)

`kwin-wayland` (the ScreenShot2 interface; OpenGL compositing required),
`libkf6guiaddons6`, `qt6-image-formats-plugins` (WebP; JPEG/PNG are in
`libqt6gui6`), `qml6-module-qtquick-controls`, `-layouts`, `-window`,
`qml6-module-qtqml-models`. Optional: `xdg-desktop-portal` + a backend (fall-back), `shadow-files`.

Recording: `libkpipewirerecord6` (FFmpeg's `libavcodec`: libvpx, x264), `libkf6statusnotifieritem6`,
`libkf6kiogui6`, `libkf6service6` (found by `${shlibs:Depends}`), and at run time `pipewire` +
`wireplumber` (KWin creates its screencast interface only while PipeWire runs). Built without KPipeWire,
KF6StatusNotifierItem, KF6Service/KIO, plasma-wayland-protocols or Qt6WaylandClient, the application
works as before and its Recording mode says that recording is not available in this build.

## Limitations

* KWin offers ScreenShot2 only while it composites with **OpenGL**. With
  QPainter compositing (no GPU/DRM device at all) capture is impossible and
  the application says so.
* A region cannot span two monitors (one selection surface per monitor).
* With the portal fall-back: no window capture, no pointer option.
* Text annotations are single-line, fixed size relative to the picture.
* After the window is closed the process stays alive while it owns the clipboard.
* `SHADOW_SCREENSHOT_KWIN_SERVICE=<bus name>` redirects the ScreenShot2 calls to another provider of the interface (test hook, see below).
* Recording needs KWin compositing with **OpenGL** too (KWin: "OpenGL compositing is required for
  screencasting") and a running PipeWire; otherwise the Recording mode shows the reason.
* Recordings: no sound, no animated WebP, no "active window" (a window is clicked), one at a time.
  A recording of several monitors uses `stream_region` over all of them (KWin ≥ protocol version 3).
* The OS image has no video player: **Play** then says that none is installed; the file is in
  `~/Videos/Screencasts` (Open folder).
* `SHADOW_SCREENSHOT_RECORD_NODE=<PipeWire node id>` records that node instead of asking KWin (test hook, see below).

## What was tested, and how

Environment: build chroot, `scripts/dev.sh nested --dir disks` (KWin 6.3.6
Wayland inside Xvfb). **In that session KWin has no `/org/kde/KWin/ScreenShot2`
object**: there is no DRM device in the build machine's kernel, KWin falls
back to QPainter compositing (also with `--virtual` and `KWIN_COMPOSE=O2`), and
its screenshot plug-in needs OpenGL. The real interface therefore could **not**
be exercised here. To test everything else for real, `tests/fakekwin.cpp`
implements the same D-Bus interface and pipe protocol and takes its pixels
from the X server that displays the nested session (i.e. the true screen
content); the application is pointed at it with
`SHADOW_SCREENSHOT_KWIN_SERVICE`.

```
scripts/dev.sh nested --dir disks --wait 1 -- 'GUI_STEPS=/src/applications/screenshot/tests/gui-steps.sh; . /src/applications/screenshot/tests/nested-test.sh'
```

Result of the last run: **38 passed, 0 failed**. (The System Information window, the
picture's content, is paused during the run: its uptime refresh every 30 s otherwise made the
pixel comparisons depend on timing.) Covered:

* without the double: `--dump backends` reports no back-end, capture exits 1 with the reason;
* `--full`, `--monitor`, `--delay 3` (waits 3 s), `--output` as PNG/JPEG/WebP; the PNG is pixel-identical (ImageMagick `compare -metric AE` = 0) to `shot` (X root window grab);
* exit codes 2 (bad options), 3 (Esc in region selection), 4 (unwritable path), 1 (window capture refused by the double);
* `--region`: overlay on the real Wayland compositor, drag with `xdotool`, result identical to the same area of the X screenshot;
* `--clipboard`: command returns 0, an independent Qt client (`tests/cliptest.cpp`, ordinary `wl_data_device` path) pastes an identical image; the holder exits when another client takes the clipboard (`wl-paste` is not installed in the chroot);
* result window with real mouse/keyboard input: rectangle, arrow, text, pixelate, 4× undo (file equals the original capture), 4× redo (file equals the annotated one), crop, Save (timestamp name in `~/Pictures/Screenshots`), Save as… (WebP), Copy (pasted image identical to the saved file), region capture started from the window (own window not in the picture), Open folder (starts `shadow-files`), closing the window while holding the clipboard (process stays, paste still works, exits after replacement);
* `tests/desktop/smoke.sh --dir disks screenshot`: pass, no QML warnings (shows the "could not be captured" state).

**Not tested** (needs a session where KWin composites with OpenGL — e.g. the
QEMU integration test): interoperability with the real KWin implementation
of ScreenShot2 (the client follows KWin's protocol, but only the test double
has answered it), the `.desktop` authorisation without
`KWIN_SCREENSHOT_NO_PERMISSION_CHECKS`, `--window`/"Active window"/"Pick
window", the pointer option, scale factors ≠ 1, several monitors, the
xdg-desktop-portal fall-back, and the Print / Meta+Shift+S bindings of the shell.

### Recording

Same session, `tests/record-test.sh` with `tests/record-gui-steps.sh`:

```
scripts/dev.sh nested --dir disks --wait 1 -- 'GUI_STEPS=/src/applications/screenshot/tests/record-gui-steps.sh; . /src/applications/screenshot/tests/record-test.sh'
```

KWin in this session offers no `zkde_screencast_unstable_v1` at all (no PipeWire
when it starts; and with QPainter compositing its streams fail with "OpenGL
compositing is required for screencasting"). Like `fakekwin.cpp` for pictures,
`tests/fakescreencast.c` stands in for KWin's stream: a PipeWire video source
built the way KWin builds its own (variable frame rate — framerate 0/1 with a
maxFramerate —, 32-bit BGRx/BGRA/RGBx/RGBA frames in memfd buffers it allocates
itself, new frames as the picture changes: a red square moving over a
gradient). The recorder is pointed at it with `SHADOW_SCREENSHOT_RECORD_NODE`;
everything after KWin's answer runs for real (KPipeWire, FFmpeg, the files,
stopping, the selections, the tray icon, the window).

Result of the last run: **49 passed, 0 failed**; the picture tests above in the same build: **38 passed, 0 failed**; `tests/desktop/smoke.sh screenshot`: pass. Covered:

* without the interface: `--dump backends` says recording is unavailable and why, `--record` exits 1 naming the missing interface and writes nothing, `--stop` exits 6; usage errors exit 2 (`--record --clipboard`, `--duration` without `--record`, `.avi`, `.webp`, `--duration 0`);
* `--record --duration 3 --output` as WebM (VP9), MP4 (H.264), GIF: exit 0, the path printed, 640×360, 3.0–3.1 s (`ffprobe`); frames 2 s apart differ (the moving square), its red survives encoding;
* stopping: the same `--record` command again (what the shortcuts do) and `--stop` end a running recording (exit 0 for both processes, "stopped: <file>" printed); an unwritable `--output` exits 4;
* `--record --region`: transparent overlay over the live screen (the window behind shows through), drag with `xdotool`, a video of 2 s; Escape exits 3 and writes nothing;
* `--record --window`: KWin's real interactive window choice (`queryWindowInfo`) — click a window, a video is written; Escape exits 3;
* the panel: with `horizon-shell` running, the recording's status icon appears in its tray (`horizon-shell --dump tray`), a real click on it stops the recording, the icon goes away;
* the window: Screenshot | Recording switch, Record (the window hides), stop with the panel icon, the result view (name, length, size), Save as… (moves the file), Open folder (starts `shadow-files` on `~/Videos/Screencasts`), Copy (an independent client pastes the file's URL: `cliptest urls`), Move to Trash (after the question; the file is in the trash).

**Not tested**: recording KWin's real screencast streams (needs OpenGL
compositing — e.g. the QEMU integration test or a real machine): the
`stream_output`/`stream_region`/`stream_window` requests are written after
KWin's protocol and Spectacle's use of it, but only answered here with "not
offered"; the pointer option, scale factors ≠ 1, several monitors, DMA-BUF
frames, the `.desktop` authorisation without `KWIN_WAYLAND_NO_PERMISSION_CHECKS`,
Play with a video player (the image has none), and the Meta+Shift+R /
Meta+Alt+R bindings (this session has no global-shortcut service).

