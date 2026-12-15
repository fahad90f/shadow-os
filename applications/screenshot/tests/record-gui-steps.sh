# SPDX-License-Identifier: GPL-3.0-or-later
#
# Window steps for record-test.sh (GUI_STEPS=/src/applications/screenshot/tests/record-gui-steps.sh):
# switch the window to Recording, record, stop with the panel's icon, the
# result view, Save as…, Copy, Move to Trash. Needs the shell (tray) that
# record-test.sh starts. Coordinates are for the 1600x900 nested session,
# where KWin centres the 1120x780 window (content from (256,93)).
echo "--- window"
VIDEOS="$HOME/Videos/Screencasts"
shadow-screenshot 2>"$OUT/gui.err" & gui=$!
sleep 7
shot record-gui-1-start.png
xdo mousemove 405 109 click 1; sleep 1
shot record-gui-2-recording-mode.png
xdo mousemove 1301 109 click 1                  # Record: the window hides, the recording starts
sleep 5
shot record-gui-3-recording.png
xdo mousemove 1435 16 click 1                   # the red icon in the panel stops it
sleep 5
shot record-gui-4-result.png
first="$(ls -t "$VIDEOS"/*.webm 2>/dev/null | head -n1)"
[ -n "$first" ] && ok "Record saved $(basename "$first")" || bad "no recording in $VIDEOS"
video "the window's recording" "$first" vp9 3 8
xdo mousemove 1054 824 click 1; sleep 1.5       # Save as…
shot record-gui-5-save-as.png
xdo key ctrl+a; xdo type --delay 20 "$VIDEOS/renamed.webm"; xdo key Return; sleep 1.5
[ -f "$VIDEOS/renamed.webm" ] && [ ! -e "$first" ] && ok "Save as… moved the recording" || bad "Save as… did not move $first"
xdo mousemove 946 824 click 1; sleep 6          # Open folder
files="$(pgrep -n -f "shadow-files $VIDEOS")"
if [ -n "$files" ]; then ok "Open folder started the file manager on $VIDEOS"; kill "$files"; sleep 1
else echo "NOTE  shadow-files is not built in this tree; Open folder not verified"; fi
xdo mousemove 1154 824 click 1; sleep 1         # Copy
shot record-gui-6-copied.png
shadow-screenshot-cliptest urls "$OUT/pasted-urls.txt" >"$OUT/cliptest.log" 2>&1
expect_rc "another application pastes the copied video" $? 0
cat "$OUT/cliptest.log"
[ "$(cat "$OUT/pasted-urls.txt" 2>/dev/null)" = "file://$VIDEOS/renamed.webm" ] && ok "it gets the video file's URL" || bad "pasted '$(cat "$OUT/pasted-urls.txt" 2>/dev/null)'"
xdo mousemove 1280 824 click 1; sleep 1.5       # Move to Trash: asks first
shot record-gui-7-trash-confirm.png
xdo mousemove 945 508 click 1; sleep 1.5        # confirm
[ -f "$HOME/.local/share/Trash/files/renamed.webm" ] && [ ! -e "$VIDEOS/renamed.webm" ] && ok "Move to Trash moved the recording to the trash" \
    || bad "Move to Trash: $(ls "$HOME/.local/share/Trash/files" 2>&1)"
shot record-gui-8-trashed.png
kill $gui 2>/dev/null
