# SHADOW applications

One section per SHADOW application that exists in the repository, taken from
the application's own README. Each README is the authoritative, more
detailed description — including the exact list of what was and was not
tested — and is linked from its section.

Common to all of them (see [development.md](development.md)):

* built on ShadowUI ([../desktop/shadowui.md](../desktop/shadowui.md)), except
  the Terminal, which uses Qt Widgets;
* never run as root; privileged work goes to a system service with its own
  polkit policy, or to a helper started through `pkexec` with an argument
  vector;
* `<binary> --dump <topic>` prints the data behind the UI as JSON without
  opening a window;
* show real data only, and an explicit "unavailable" state with the reason
  when a service is missing.

**Verification in general:** the applications were tested in the Debian
build chroot — against the real daemon on a private bus where that was
possible, otherwise against fixtures. polkit prompts have not been observed
for any application (the chroot runs as root, with no polkit authority).
In the booted desktop image only System Information has been started (from
the launcher, in QEMU). Nothing has run on real hardware.

## Overview

| Application | Binary | Package | In the desktop image |
|---|---|---|---|
| [System Information](#system-information) | `shadow-sysinfo` | `shadow-sysinfo` | yes |
| [Monitor / Task Manager](#monitor-and-task-manager) | `shadow-monitor` | `shadow-monitor` | yes |
| [Files](#files) | `shadow-files` | `shadow-files` | yes (listed in the desktop variant) |
| [Control Center](#control-center) | `shadow-control-center` | `shadow-control-center` | yes |
| [Network Center](#network-center) | `shadow-network-center` | `shadow-network-center` | yes |
| [Store](#store) | `shadow-store` | `shadow-store` | yes |
| [Updater](#updater) | `shadow-updater` | `shadow-updater` | yes |
| [Arsenal](#arsenal-manager) | `shadow-arsenal` | `shadow-arsenal` | yes |
| [Installer](#installer) | `shadow-installer` | `shadow-installer-gui` | yes (removed from the installed system) |
| [Assistant](#assistant) | `shadow-assistant` | `shadow-assistant` | yes (listed in the desktop variant), with the voice engine data when the image was built with network access |
| [Trading](#trading) | `shadow-trading` | `shadow-trading` | yes (listed in the desktop variant), with the web view for its TradingView tab |
| [Terminal](#terminal) | `shadow-terminal` | none yet | **no** |

[In progress](#in-progress): Editor, Archive Manager, Disk Manager,
Screenshot, Security Center, Recovery, further Control Center pages.

---

## System Information

`applications/sysinfo/` — the smallest complete application and the
reference implementation for the others. It has no README; this section is
taken from its sources.

| | |
|---|---|
| Purpose | hardware and software summary: operating system and version, Debian base, kernel, architecture, host name, desktop and session type, firmware type and Secure Boot state, processor, memory and swap, graphics devices, machine vendor and model |
| Binary / package | `shadow-sysinfo` / `shadow-sysinfo` |
| Data sources | `/etc/os-release`, `uname(2)`, `/proc/cpuinfo`, `/proc/meminfo`, `/proc/uptime`, `/sys/class/dmi/id`, `/sys/firmware/efi` (including the `SecureBoot` and `SetupMode` variables), `/sys/class/drm`, `lspci -mm` when available |
| Diagnostics | `shadow-sysinfo --dump system`, `--dump report` |
| Privileges | none |
| Limitations | read-only. A value that cannot be determined is shown as "—" |
| Verified | started from the launcher in the desktop image under QEMU; showed Shadow OS 0.1.0 on kernel 6.12 |

## Monitor and Task Manager

[`applications/monitor/README.md`](../../applications/monitor/README.md)

| | |
|---|---|
| Purpose | live processor, memory, graphics, disk and network usage with history; sensors and batteries; the process list with end, force kill, suspend, continue and change priority; systemd services with start, stop, restart, enable, disable |
| Binary / package | `shadow-monitor` / `shadow-monitor`. Two launchers: System Monitor, and Task Manager (`shadow-monitor --page processes`). Single instance |
| Pages | `overview`, `processes`, `services`, `disks`, `network`, `sensors` (`shadow-monitor --page <key>`) |
| Data sources | `/proc` and `/sys` (CPU, memory, disks, network, hwmon, thermal zones, batteries, DRM devices); `nvidia-smi` when present; systemd's D-Bus API for services |
| Diagnostics | `--dump cpu\|memory\|gpu\|disks\|network\|processes\|services\|sensors\|battery` |
| Privileges | no helper and no polkit action of its own. Signals are sent directly through a pidfd; for another user's process `pkexec /usr/bin/kill -s … <pid>`; lowering a nice value or another user's process `pkexec /usr/bin/renice -n … -p …` (polkit's stock `org.freedesktop.policykit.exec`, administrator authentication). Service actions go to systemd with interactive authorisation (`org.freedesktop.systemd1.manage-units`, `manage-unit-files`, `reload-daemon`). PID 1 and kernel threads are never signalled |
| Limitations | GPU utilisation only where the driver publishes it (`amdgpu` sysfs, `nvidia-smi`); not for Intel, nouveau or virtual GPUs. Histories are not recorded while the window is hidden. The service list is polled every 10 s. With software rendering the Overview page costs noticeable CPU time. With `pkexec kill`/`renice` a reused PID could be hit between confirmation and authentication |
| Verified (per README) | dumps cross-checked against `free`, `ps`, `df`, `lsblk`, `ip` in the build chroot; the Processes page driven with real key presses and clicks; sensors, batteries, GPUs and the Services page against a synthetic machine and a mock systemd only |
| Not verified | real hwmon/battery/GPU hardware, a real systemd, any successful polkit prompt |

## Files

[`applications/files/README.md`](../../applications/files/README.md)

| | |
|---|---|
| Purpose | file manager: local folders, the Trash, removable and internal drives and network locations, with tabs, a split view and a preview panel |
| Binary / package | `shadow-files` / `shadow-files`. Single instance: a second start activates the running window |
| Command line | `shadow-files [path-or-url...] [--select <file>]`, `--dump places\|devices\|list [path-or-url]\|protocols` |
| Functions | grid and details view, sorting, filter and recursive search by name, hidden files, thumbnails and previews, properties with editable permissions, copy/move/link/rename/duplicate with progress, conflict dialogs and undo, Trash with restore, compress (tar.gz, tar.xz, tar.zst, zip) and extract, "Connect to server…" (FTP, SFTP, SMB, WebDAV(S), NFS, FISH — as far as the KIO worker is installed), mounting and ejecting drives, drag and drop, "Open with…" |
| Data sources | KIO (`KCoreDirLister`, KIO jobs and `FileUndoManager`, `PreviewJob`); `bsdtar` for archives, run with an argument vector; Solid/UDisks2 for drives; `KProtocolInfo` for network protocols; `~/.config/shadow/files.conf` for settings; `~/.config/mimeapps.list` for default applications |
| Privileges | none; no helper and no polkit action. UDisks2 authorises mounting through its own polkit policy. Passwords for network locations are asked for by KIO's password service, not by the application, which never sees or stores them |
| Limitations | KIO's password prompt is a Qt Widgets window, not a ShadowUI dialog; untrusted TLS certificates are refused; archives only on local folders, none encrypted; LUKS volumes are not unlocked here; no batch rename, no ownership or ACL editing, no file-content search. SFTP, SMB, NFS and FISH need `kio-extras`, which is only recommended and therefore not in the image; "Open terminal here" needs a terminal, which the image does not have yet |
| Verified (per README) | in the build chroot, driving the real window in a nested session: file operations with undo, every conflict choice, a 600 MiB copy with checksum comparison, cancelling, Trash, archives, views, properties and permission changes, error states as root and as an unprivileged user, drag and drop, launching applications, FTP against a test server including authentication; drives against Solid's fake hardware back-end |
| Not verified | mounting, unmounting and ejecting real block devices and hot-plug; polkit prompts for mounting; SFTP, SMB, NFS, FISH and WebDAV; drag and drop between applications in the Wayland session; the light theme |

## Control Center

[`applications/control-center/README-network-hardware.md`](../../applications/control-center/README-network-hardware.md)
covers the nine network and hardware pages;
[`README-security.md`](../../applications/control-center/README-security.md)
covers Users, Privacy (including the network kill switch and panic sections,
[../security/kill-switch.md](../security/kill-switch.md#in-the-control-center)),
Firewall, Security and Updates. The directory is shared by several authors,
which is why neither file is called `README.md`.

| | |
|---|---|
| Purpose | system settings, one page per topic |
| Binary / package | `shadow-control-center` / `shadow-control-center`; `shadow-control-center <key>` opens a page |
| Pages documented | `wifi`, `network` (Wired & Proxy), `bluetooth`, `vpn`, `display`, `sound`, `power`, `keyboard`, `mouse`. An About page also exists |
| Data sources | NetworkManager (`nmcli -t` and D-Bus), BlueZ (KF6 BluezQt), `kscreen-doctor` and KWin (displays, Night Light, input devices), PulseAudio protocol via KF6 PulseAudioQt on PipeWire, UPower, power-profiles-daemon, logind, `/sys/class/backlight`, `/sys/class/rfkill`, XKB rules, KConfig files (`kxkbrc`, `kcminputrc`, `kwinrc`), `org.kde.kglobalaccel` |
| Diagnostics | `shadow-control-center --dump <key>` for each key above |
| Privileges | no helper or policy for these pages. NetworkManager, BlueZ, power-profiles-daemon and logind ask polkit themselves. Wi-Fi passwords travel inside the D-Bus message, never on a command line |
| Files written | `~/.config/environment.d/90-shadow-proxy.conf` (manual proxy), `~/.config/shadow/power.conf` (idle time-outs — nothing reads it yet), `~/.config/kxkbrc`, `~/.config/kcminputrc`, `~/.config/kwinrc` |
| Limitations | no enterprise (802.1X) or WEP Wi-Fi profiles, no hotspot; manual proxies exist only in the environment file and take effect after the next login; VPN profiles are imported (WireGuard, OpenVPN), not edited; lid and power-button behaviour is shown, not changed; desktop shortcuts are listed read-only; mouse settings only in a real session |
| Verified (per README) | Displays and Keyboard in a nested KWin session; Sound against real PipeWire with null sinks; Wired & Proxy and VPN against a real NetworkManager in a network namespace; Power against real upowerd and power-profiles-daemon. Bluetooth, Mouse & Touchpad and Wi-Fi against test doubles only |
| Not verified | Night Light, VRR/HDR, real hardware of any kind, a polkit prompt for a non-root user, the pages inside a full SHADOW session |

Further pages (Appearance, Firewall, Startup and others) are in the source
tree but excluded from package builds; see [In progress](#in-progress).

## Network Center

[`applications/network-center/README.md`](../../applications/network-center/README.md)

| | |
|---|---|
| Purpose | state of the network, configuration through NetworkManager, and diagnostic tools |
| Binary / package | `shadow-network-center` / `shadow-network-center` |
| Pages | `overview`, `wifi`, `interfaces`, `ip`, `dns`, `privacy` (encrypted DNS and the MAC address policy), `routes`, `connections`, `vpn`, `diagnostics`, `capture` (`shadow-network-center <page>`) |
| Data sources | `ip -j` (addresses, routes, neighbours), `/sys/class/net`, `/etc/resolv.conf` and systemd-resolved, `/sys/class/rfkill`, `ss` (sockets), NetworkManager's D-Bus API; diagnostics with `ping`, `traceroute`/`tracepath`, `dig`/`resolvectl`, and the application's own TCP/TLS connections; capture with `dumpcap` (members of group `wireshark`) or `tcpdump` through the helper |
| Privileges | the Privacy page runs `pkexec /usr/sbin/shadow-netprivacy` (`dns`, `mac`, `mac-exception`) (`shadow-hardening`, action `org.shadow.netprivacy.manage`; reading `status --json` needs nothing). Otherwise one helper, `/usr/libexec/shadow/network-helper` (Python 3), through `pkexec`. Action `org.shadow.networkcenter.sockets` (`ss` as root; `auth_admin_keep` for an active session) and `org.shadow.networkcenter.capture` (`tcpdump`; `auth_admin` every time, active local session only). The helper validates interface and filter, never writes files (the capture is a stream; the unprivileged application writes `~/Captures`, files mode 0600), drops capabilities and sets `no_new_privs`, and ends when its standard input closes. NetworkManager changes are authorised by NetworkManager's own polkit policy |
| Limitations | Wi-Fi set-up for WPA/WPA2/WPA3 personal, OWE and open networks only; no permanent secret agent; static routes and MTU are not editable; VPN import for WireGuard and OpenVPN only; helper captures are classic pcap |
| Verified (per README) | kernel data against `ip` and `ss`; diagnostics on loopback including hostile input; 28 hostile helper invocations refused and a real capture on `lo` with dropped privileges; NetworkManager read and change operations against a real daemon (1.52.1) in a private namespace |
| Not verified | Wi-Fi against hardware; the secret prompt; OpenVPN; WireGuard activation; pkexec/polkit (action selection, prompts); NetworkManager as an unprivileged user; dumpcap and Wireshark hand-over; systemd-resolved |

Packet capture is for networks you are authorised to monitor.

## Store

[`applications/store/README.md`](../../applications/store/README.md)

| | |
|---|---|
| Purpose | browse, search, install, update and remove software |
| Binary / package | `shadow-store` / `shadow-store` |
| Data sources | AppStream catalogue (applications, categories, descriptions, screenshot URLs); PackageKit for package facts, dependencies, trust, search, the installed list, updates and repositories; `dpkg-query` as a read-only fallback |
| Command line | `shadow-store [<AppStream ID \| package>]`, `--search <text>`, `--page overview\|installed\|updates\|repos\|<category>`, `--dump status\|categories\|installed\|repos\|updates`, `--dump search <text>`, `--dump component <ID\|package>` |
| Privileges | none of its own. PackageKit authorises through polkit (`org.freedesktop.packagekit.*`). Every transaction is simulated first; removals are always confirmed with the complete list; unauthenticated packages are refused unless explicitly acknowledged, and then PackageKit's own policy still decides |
| Network | screenshots and icons are fetched over HTTPS only, with size and format limits |
| Limitations | DEB packages through PackageKit only — no Flatpak or Snap, no ratings; repositories can be enabled or disabled, not added; local `.deb` files are not handled |
| Verified (per README) | all dumps and the transaction paths (install, remove, cancel, repository enable/disable, untrusted package refusal) against a real `packagekitd` in a throw-away overlay of the build chroot, also through the GUI under Xvfb |
| Not verified | polkit dialogs (PackageKit was driven as root); screenshot download; licence, signing-key and media-change prompts |

`applications/store/pkcommon/` is the PackageKit code shared with the
Updater.

## Updater

[`applications/updater/README.md`](../../applications/updater/README.md) —
user-facing description in [../security/updates.md](../security/updates.md).

| | |
|---|---|
| Purpose | check for, review and install updates; history; restart notices; repair of an interrupted package operation |
| Binary / package | `shadow-updater` / `shadow-updater` |
| Pages | `updates`, `history`, `log`, `recovery`, `sources`, `settings` |
| Data sources | PackageKit (`RefreshCache`, `GetUpdates`, `GetUpdateDetail`, `UpdatePackages`, `RepairSystem`, `GetOldTransactions`); `/var/log/apt/history.log*`; `dpkg --audit`; APT source files and signed indexes; `/run/reboot-required`; logind for "Restart now" |
| Command line | `shadow-updater [page]`, `shadow-updater --check` (no window; exit 0 no updates, 10 updates, 11 security updates, 1 check failed), `--dump status\|updates\|update-details\|history\|reboot\|health\|sources\|repos\|settings` |
| Privileges | none of its own; PackageKit and logind authorise through polkit |
| Limitations | the periodic check is not scheduled by anything yet; no offline updates and no automatic installation; repair is PackageKit's `RepairSystem` only |
| Verified (per README) | against a real `packagekitd` in an overlay: a security update detected (`--check` exit 11) and installed through the GUI; repair of a half-installed package; restart banner from `/run/reboot-required` |
| Not verified | polkit prompts; restart through logind; updates that remove packages; kernel and SHADOW groups with real updates |

## Arsenal manager

[`arsenal/manager/README.md`](../../arsenal/manager/README.md) — user-facing
description in [../security/toolkit.md](../security/toolkit.md).

| | |
|---|---|
| Purpose | browse the Arsenal tool profiles, see what is installed, install or remove a profile or a single tool, find out how to start each tool |
| Binary / package | `shadow-arsenal` / `shadow-arsenal` (manifests in `shadow-arsenal-data`). Single instance |
| Data sources | manifests in `/usr/share/shadow/arsenal/profiles`; `dpkg-query`, `apt-cache show`, `apt-get install --simulate` (read-only); PackageKit availability over D-Bus |
| Command line | `shadow-arsenal [--profiles-dir DIR] [--page overview\|tools\|external\|responsible-use\|<profile>]`, `--dump profiles\|tools\|state` |
| Privileges | changes only through PackageKit (polkit); no helper; never runs apt or dpkg to change anything. Unsigned packages are never installed. Without PackageKit the dialogs show the exact `sudo apt …` command instead |
| First start | an acknowledgement of responsible use must be ticked; stored in `~/.config/shadow/arsenal.conf` |
| Limitations | licence agreements, new signing keys and media changes are reported as errors, not handled; external tools are listed with links only |
| Verified (per README) | builds; smoke test; dumps equal `dpkg-query`; acknowledgement, navigation, the apt fallback dialog and starting a tool's help in SHADOW Terminal in a nested session |
| Not verified | **every PackageKit transaction path** (no system bus in the chroot): install, remove, progress, cancel, errors |

## Installer

[`system/installer/gui/README.md`](../../system/installer/gui/README.md) —
user guide in [../installation/installing.md](../installation/installing.md).

| | |
|---|---|
| Purpose | the installation wizard of the live session; a front-end to the installer engine |
| Binary / package | `shadow-installer` / `shadow-installer-gui`; engine `/usr/sbin/shadow-installer-engine` in `shadow-installer` |
| Data sources | engine `probe` and `plan`; `/usr/share/i18n/SUPPORTED`; XKB rules; zone tables; Arsenal manifests |
| Command line | `shadow-installer [--allow-installed-system] [--profiles-dir DIR]`, `--dump environment\|locales\|keyboard\|timezones\|profiles\|probe\|rules`; test options in the README |
| Privileges | `pkexec /usr/sbin/shadow-installer-engine …`; polkit action `org.shadow.installer.run` (`auth_admin`, not kept). In the live session a polkit rule grants it without a password to a local, active member of group `sudo` while `/run/shadow/live-session` exists. Outside a live session the destructive phase is refused unless started with `--allow-installed-system`. Passwords go only to the engine's standard input |
| Limitations | English only; sizes are the engine's automatic choice; manual mode assigns existing partitions only and has no encryption |
| Verified (per README) | every step and failure state rendered headless; the engine's real planner on synthetic probes; a keyboard-only walk-through with a simulated run; the bytes sent to the engine |
| Not verified | a real installation through this front-end; pkexec with a running polkit daemon; "Restart now" |

## Assistant

[`applications/assistant/README.md`](../../applications/assistant/README.md) —
the voice for users: [assistant-voice.md](assistant-voice.md); the voice
engine's internals:
[`applications/assistant/voice/README.md`](../../applications/assistant/voice/README.md).

| | |
|---|---|
| Purpose | a personal AI agent: a streaming chat with NVIDIA's hosted models — the quickest answers, and the next takes over when it gets stuck — (or Claude with an `sk-ant-` key, or a local model through an OpenAI-compatible server) that carries out tasks on the computer through tools (shell commands, files, applications, the web, typing, screenshots), with an activity history and undo; hands-free by voice: "Shadow, …" |
| Binary / package | `shadow-assistant` / `shadow-assistant`; the offline voice engine `shadow-voiced` (Python 3) in `/usr/lib/shadow-assistant/voice/`, its installer `shadow-voice-setup`; single instance |
| Data sources | `~/.config/shadow/assistant.key` (the API key saved from Settings, mode 600); `~/.config/shadow/assistant.conf` (model teams, autonomy, tools, voice; optionally the key); conversations in `~/.local/share/shadow/assistant/`; the voice engine data in `/var/lib/shadow-voice` (or per user in `~/.local/share/shadow/voice`) |
| Command line | `shadow-assistant [--background]` (`--background`: no window, listens for the wake word; started at login), `--dump config\|team\|models\|tools\|voice`, `--ask TEXT` (one request without a window, as JSON lines), `--set-api-key` / `--remove-api-key`, `--voice-selftest`, `--voice-session WAV` (headless voice loop for tests) |
| Privileges | none of its own; tools that change the system ask for confirmation when the autonomy setting says so; the API key is never stored in the system |
| Privacy (voice) | wake word, speech recognition and the voice run offline; nothing is recorded; the microphone is closed while muted; only what is said after "Shadow" is sent to the AI models, as text ([assistant-voice.md](assistant-voice.md#privacy)) |
| Limitations | English speech only; the voice engine runtime is x86-64 only (arm64 images get no engine data); the engine data (~700 MB) comes with the image or a download; the engine needs about 850 MB of memory while it runs |
| Repair | `bash scripts/fix-assistant-voice.sh` from a source checkout: builds and installs the assistant (build tools and `build/cmake` when missing), installs packages and engine data, repairs the settings file, checks microphone and speakers, tests your voice and the wake word, restarts it and has you talk to it; PASS only when it answered aloud ([assistant-voice.md](assistant-voice.md#the-one-shot-fix-scriptsfix-assistant-voicesh)) |
| Verified | in the build chroot: the engine's 66 tests and a live run through PipeWire with a virtual microphone; 43 tests of the application's voice side; whole voice sessions with the real engine on recorded speech; the repair script end to end as a desktop user with sudo; 67 tests of the models' work (the quickest answers, stuck ones overtaken, parallel work, tools run once, fallbacks, the key saved from Settings); the live NVIDIA service by hand (text and tool calls) |
| Not verified | a real microphone and speakers; the booted image; KWin raising the window on the wake word; the live Claude API (tested against a stand-in server); pictures with the live NVIDIA service |

## Trading

[`applications/trading/README.md`](../../applications/trading/README.md).

| | |
|---|---|
| Purpose | a trading desk for crypto or forex (a switch in the window) whose trades come only from the trader's own strategy, **SBT Model 1** (bullish and bearish 1-2-3 with a break of structure, the Level 2 zone and its retest, PD arrays as confirmation, entry at the next open, target Level 3; the AI models review each setup and do not trade on their own view): real-time prices and a chart that can be moved through time and zoomed, markets added and removed in the window, an AI Desk (a conversation that is read the moment each message arrives, keeps an analysis of each market discussed, watches the live price against the levels named, and answers questions word by word without ever locking the box to write in), a panel of NVIDIA-hosted models (six of them an analysis team with one seat each and a team review, its call shown as it forms) plus a rule-based analyst that analyses the selected market at each candle close, fixed risk rules, and a **paper account** the resulting trades are placed on. No order leaves the computer; there is no real-money mode |
| Binary / package | `shadow-trading` / `shadow-trading`; single instance; always dark with a violet accent |
| Data sources | public market data from a Binance-compatible API (`/api/v3/klines`, `/api/v3/ticker/24hr`, `/api/v3/ticker/price`, default `data-api.binance.vision`, no key) and its live WebSocket stream (default `data-stream.binance.vision`; without it prices are fetched every 5 seconds); for forex, Kraken's public market data (`api.kraken.com`, `ws.kraken.com`, no key): the currency pairs with the US dollar, and gold, that trade often enough there; NVIDIA's model service (`integrate.api.nvidia.com/v1`, one request per model per analysis and one more per member of the analysis team); `~/.config/shadow/trading.conf`; `~/.config/shadow/trading/nvidia.key` (mode 600, also read from `NVIDIA_API_KEY` or shared with the Assistant); `~/.local/share/shadow/trading/paper.json` (the account and its history); `~/.local/share/shadow/trading/desk.json` (the desk's conversation and analysis) |
| Command line | `shadow-trading [live\|desk\|analysis\|history\|portfolio\|risk\|models\|settings\|about]`, `--dump config\|account\|market\|signal\|session\|desk` |
| Privileges | none |
| Runtime dependencies | `shadow-ui`, `libqt6websockets6`; `qml6-module-qtwebengine` for the TradingView tab (without it, or without a route to tradingview.com, the application draws its own chart and says so) |
| Tests | `tests/run-suites.sh` runs the four unit programs (indicators and patterns; consensus, risk rules, paper account; SBT Model 1; the desk's reading of messages and its analysis); `applications/trading/tests/test_app.py` drives the built binary against stand-ins for the exchange and for NVIDIA's service |
| Not verified | real answers from NVIDIA's models (no key in the build environment) and the TradingView chart itself. The market data requests and the live stream were checked against the real service. This is not financial advice, and simulated results are not real ones |

## Terminal

[`applications/terminal/README.md`](../../applications/terminal/README.md)

**Not part of package builds or the image yet**: the directory is listed in
`build/packages/wip.exclude` and `debian/control` has no package for it. The
shell's terminal shortcut and the Arsenal manager's "show usage in terminal"
therefore find no terminal in the current image.

| | |
|---|---|
| Purpose | terminal emulator: tabs, split panes, profiles, SSH connections, search in the scrollback, session restore |
| Binary | `shadow-terminal` (Qt Widgets with QTermWidget; does not use `Shadow::App` but implements the same contract) |
| Data sources | passwd database, `/etc/shells`, `/proc/<pid>/cwd` and `comm`, `~/.config/shadow/terminal.conf`, the shared appearance state |
| Command line | `shadow-terminal [--workdir <dir>] [--profile <name>] [--no-restore] [--hold] [-e <command> [args...]]`, `--dump profiles\|schemes\|shells\|shortcuts\|ssh\|settings` |
| Privileges | none; no polkit actions |
| Security properties | nothing is started through a shell; SSH fields are validated and `--` precedes the host; pasted control characters are removed and multi-line pastes confirmed; session restore never stores commands or terminal contents |
| Limitations | no exit status of ended panes; search shows one match at a time; English only |

## In progress

These directories exist but are incomplete or not integrated. They are
excluded from package builds by `build/packages/wip.exclude` and are not
described here until they have a README and a package.

| Path | Intended application |
|---|---|
| `applications/editor` | text editor |
| `applications/archive-manager` | archive manager |
| `applications/disk-manager` | disk manager |
| `applications/screenshot` | screenshot and screen-recording tool (`shadow-screenshot`) |
| `applications/security-center` | Security Center (front-end to `shadow-security-status`) |
| `system/recovery` | recovery tool (`shadow-recovery`) |
| `applications/control-center` pages: Appearance, Accessibility, Startup, Language, Date & Time, Storage, Users, Privacy, Firewall, Security, Updates | further Control Center pages |
| `desktop/horizon-shell/modules/power` | shell power module |

The command-line programs `shadow-security-status` and `shadow-firewall`
(package `shadow-hardening`) are complete and documented in
[../security/hardening.md](../security/hardening.md).
