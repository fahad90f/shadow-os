# SPDX-License-Identifier: GPL-3.0-or-later
#
# Screen recording (shadow-screenshot --record, and the window's Recording
# mode) in the nested Wayland session. Sourced by the session shell (it uses
# the session's "shot" and "xdo" functions):
#
#   scripts/dev.sh nested --dir disks --wait 1 -- '. /src/applications/screenshot/tests/record-test.sh'
#
# KWin in this session composites with QPainter, and without a PipeWire daemon
# at its start it offers no screencast interface at all. The first part checks
# that this is reported honestly. Then PipeWire is started and the recorder is
# pointed (SHADOW_SCREENSHOT_RECORD_NODE) at tests/fakescreencast.c, a PipeWire
# stream built like KWin's (variable frame rate, 32-bit frames in memfd
# buffers, a moving picture): everything after KWin's "here is your stream" —
# encoding, the files, stopping, the selections, the tray icon, the window —
# runs for real. Coordinates are for the 1600x900 session.
OUT="$SHADOW_LOGS/record"; rm -rf "$OUT"; mkdir -p "$OUT"
pass=0; fail=0
ok() { echo "PASS  $1"; pass=$((pass+1)); }
bad() { echo "FAIL  $1"; fail=$((fail+1)); }
expect_rc() { if [ "$2" = "$3" ]; then ok "$1 (exit $2)"; else bad "$1 (exit $2, expected $3)"; fi; }
# video <name> <file> <codec> <shortest s> <longest s>
video() {
    local info codec size dur
    info="$(ffprobe -v error -select_streams v:0 -show_entries stream=codec_name,width,height -show_entries format=duration -of default=nw=1 "$2" 2>&1)"
    codec="$(echo "$info" | sed -n 's/^codec_name=//p')"
    size="$(echo "$info" | sed -n 's/^width=//p')x$(echo "$info" | sed -n 's/^height=//p')"
    dur="$(echo "$info" | sed -n 's/^duration=//p')"
    if [ "$codec" = "$3" ] && [ "$size" = "640x360" ] && awk "BEGIN { exit !(${dur:-0} >= $4 && ${dur:-0} <= $5) }"; then
        ok "$1 ($codec $size, ${dur}s)"
    else
        bad "$1 (codec '$codec', size $size, duration '${dur}', expected $3 640x360 $4–$5 s)"
    fi
}
recording() { shadow-screenshot --dump backends 2>/dev/null | python3 -c 'import json,sys; r=json.load(sys.stdin)["recording"]; print(r["available"], ",".join(r["formats"]), r["screencastInterface"])'; }
trayitem() { horizon-shell --dump tray 2>/dev/null | grep -c '"title": "Screen recording"'; }

echo "--- without a screencast interface (KWin here: QPainter, no PipeWire)"
r="$(recording)"; echo "$r"
case "$r" in False*"not offered by the compositor") ok "--dump backends: recording reported unavailable" ;; *) bad "--dump backends: $r" ;; esac
shadow-screenshot --record --full --output "$OUT/none.webm" 2>"$OUT/none.err"; expect_rc "recording fails honestly" $? 1
grep -v vaapi "$OUT/none.err"
grep -q "zkde_screencast_unstable_v1" "$OUT/none.err" && ok "the reason names the missing interface" || bad "no reason given"
[ -e "$OUT/none.webm" ] && bad "a file was written" || ok "no file written"
shadow-screenshot --stop 2>/dev/null; expect_rc "--stop without a recording" $? 6
shadow-screenshot --record --clipboard 2>/dev/null; expect_rc "--record --clipboard" $? 2
shadow-screenshot --duration 5 --output "$OUT/x.png" 2>/dev/null; expect_rc "--duration without --record" $? 2
shadow-screenshot --record --output "$OUT/x.avi" 2>/dev/null; expect_rc "unsupported video type" $? 2
shadow-screenshot --record --output "$OUT/x.webp" 2>/dev/null; expect_rc "WebP is not offered for videos" $? 2
shadow-screenshot --record --duration 0 --output "$OUT/x.webm" 2>/dev/null; expect_rc "bad --duration" $? 2

echo "--- PipeWire and the stream double"
pipewire >"$OUT/pipewire.log" 2>&1 &
sleep 1
wireplumber >"$OUT/wireplumber.log" 2>&1 &
sleep 2
shadow-screenshot-fakescreencast >"$OUT/node.txt" 2>"$OUT/fakescreencast.err" &
sleep 2
export SHADOW_SCREENSHOT_RECORD_NODE="$(head -n1 "$OUT/node.txt")"
echo "stream double: PipeWire node $SHADOW_SCREENSHOT_RECORD_NODE"
r="$(recording)"; echo "$r"
case "$r" in "True webm,mp4,gif "*) ok "--dump backends: recording available, WebM/MP4/GIF" ;; *) bad "--dump backends: $r" ;; esac

echo "--- formats"
for f in webm:vp9 mp4:h264 gif:gif; do
    ext="${f%%:*}"; codec="${f##*:}"
    printed="$(shadow-screenshot --record --full --output "$OUT/rec.$ext" --duration 3 2>"$OUT/rec.$ext.err")"; rc=$?
    expect_rc "--record --duration 3 --output .$ext" $rc 0
    [ "$printed" = "$OUT/rec.$ext" ] && ok "prints the file it wrote" || bad "printed '$printed'"
    video "rec.$ext" "$OUT/rec.$ext" "$codec" 2.0 4.0
done
ffmpeg -v error -y -ss 0.3 -i "$OUT/rec.webm" -frames:v 1 "$OUT/frame-early.png"
ffmpeg -v error -y -ss 2.3 -i "$OUT/rec.webm" -frames:v 1 "$OUT/frame-late.png"
n="$(compare -metric AE -fuzz 10% "$OUT/frame-early.png" "$OUT/frame-late.png" null: 2>&1)"; n="${n%% *}"
[ "${n:-0}" -gt 2000 ] 2>/dev/null && ok "the video shows the moving picture (frames 2 s apart differ in $n pixels)" || bad "frames 2 s apart differ in ${n} pixels"
red="$(convert "$OUT/frame-late.png" -fuzz 12% -fill black +opaque "#e5484d" -fill white -opaque "#e5484d" -format "%[fx:mean*w*h]" info:)"
[ "${red%.*}" -gt 5000 ] 2>/dev/null && ok "colours survive encoding (${red%.*} pixels of the red square)" || bad "red square not found (${red})"

echo "--- stopping a running recording"
shadow-screenshot --record --full --output "$OUT/toggle.webm" >"$OUT/toggle.out" 2>"$OUT/toggle.err" & rec=$!
sleep 3
printed="$(shadow-screenshot --record --region)"; expect_rc "the same --record again (the shortcut) stops it" $? 0
[ "$printed" = "stopped: $OUT/toggle.webm" ] && ok "reports what it stopped" || bad "printed '$printed'"
wait $rec; expect_rc "the recording process finishes" $? 0
video "toggle.webm" "$OUT/toggle.webm" vp9 1.5 5
shadow-screenshot --record --full --output "$OUT/stop.mp4" >/dev/null 2>&1 & rec=$!
sleep 3
shadow-screenshot --stop >/dev/null; expect_rc "--stop" $? 0
wait $rec; expect_rc "the recording process finishes" $? 0
video "stop.mp4" "$OUT/stop.mp4" h264 1.5 5
shadow-screenshot --record --full --output /proc/shadow-no-such-dir/x.webm 2>/dev/null; expect_rc "unwritable --output" $? 4

echo "--- region"
shadow-sysinfo >/dev/null 2>&1 & sysinfo=$!     # something on the screen (also the window to pick below)
sleep 5
shot record-region-0-before.png
shadow-screenshot --record --region --output "$OUT/region.webm" --duration 2 2>"$OUT/region.err" & rec=$!
sleep 4
shot record-region-1-overlay.png
# No picture can be frozen in this session: the overlay is transparent, the
# System Information window must show through it, dimmed (an opaque overlay
# is one flat colour there: contrast about 0).
sd="$(convert /shots/record-region-1-overlay.png -crop 600x400+500+250 +repage -colorspace gray -format "%[fx:standard_deviation]" info:)"
awk "BEGIN { exit !($sd > 0.005) }" && ok "the live screen shows through the region overlay (contrast $sd)" || bad "the region overlay hides the screen (contrast $sd)"
xdo mousemove 300 200 mousedown 1 mousemove 500 320 mousemove 900 560 mouseup 1
wait $rec; expect_rc "--record --region (dragged)" $? 0
video "region.webm" "$OUT/region.webm" vp9 1.5 3.5
shadow-screenshot --record --region --output "$OUT/cancelled.webm" 2>/dev/null & rec=$!
sleep 4; xdo key Escape
wait $rec; expect_rc "--record --region cancelled with Escape" $? 3
[ -e "$OUT/cancelled.webm" ] && bad "cancelled recording wrote a file" || ok "cancelled recording wrote no file"

echo "--- window: KWin's interactive window choice"
shadow-screenshot --record --window --output "$OUT/window.webm" --duration 2 2>"$OUT/window.err" & rec=$!
sleep 3
shot record-window-1-choose.png
xdo mousemove 800 450 click 1
wait $rec; expect_rc "--record --window (window clicked)" $? 0
video "window.webm" "$OUT/window.webm" vp9 1.5 3.5
shadow-screenshot --record --window --output "$OUT/window-cancelled.webm" 2>"$OUT/window-cancelled.err" & rec=$!
sleep 3; xdo key Escape
wait $rec; expect_rc "--record --window cancelled with Escape" $? 3
kill $sysinfo 2>/dev/null

echo "--- the panel's tray icon"
horizon-shell >"$OUT/shell.log" 2>&1 & shell=$!
sleep 8
shadow-screenshot --record --full --output "$OUT/tray.webm" >/dev/null 2>"$OUT/tray.err" & rec=$!
sleep 4
shot record-tray-1-icon.png
[ "$(trayitem)" = 1 ] && ok "the panel shows the recording icon" || bad "no recording icon in the panel's tray"
xdo mousemove 1435 16 click 1
wait $rec; expect_rc "clicking the icon stops the recording" $? 0
video "tray.webm" "$OUT/tray.webm" vp9 2.5 6
sleep 1
[ "$(trayitem)" = 0 ] && ok "the icon is gone afterwards" || bad "the recording icon stayed"

if [ -n "${GUI_STEPS:-}" ]; then . "$GUI_STEPS"; fi
kill $shell 2>/dev/null
echo "recording tests: $pass passed, $fail failed"
