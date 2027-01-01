#!/bin/bash
# Opens the built app in the emulator that's running, goes to a few pages by the app's own links, and photographs them.
#   bash app/ci/pictures-android.sh <app.apk> <folder for the pictures> [the same app, made to sign in with pretend.mjs]
set -u
apk=$1 out=$2 in=${3:-} id=uk.co.kanbo.app here=$(dirname "$0")
mkdir -p "$out"
photo() { adb exec-out screencap -p > "$out/android-$1.png"; }
go() { adb shell am start -W -a android.intent.action.VIEW -d "'$id://open/$1'" "$id" > /dev/null; }
adb shell dumpsys package com.google.android.webview | grep -m1 versionName | tee "$out/webview.txt"
# (what's in it that isn't Java: a library built for the old page size wouldn't start on a phone with the new one)
unzip -l "$apk" | grep -E "\.so$" | tee "$out/libraries.txt"; [ -s "$out/libraries.txt" ] || echo "no libraries of its own" | tee "$out/libraries.txt"
adb install -r "$apk"
# first as a finger uses it, from nothing, as on the very first day
adb logcat -c
timeout 540 node "$here/touch-android.mjs" "$out" || echo "the touches stopped early"
adb logcat -d | grep -aE "Capacitor|chromium|AndroidRuntime|kanbo" | head -400 > "$out/android-log-touch.txt"
# then by its links
adb logcat -c
adb shell am force-stop "$id"; adb shell am start -n "$id/.MainActivity"
sleep 1; photo 1-start
sleep 12; photo 2-today
for page in 3-tasks=tasks 4-calendar=calendar 5-task='?task=t-1' 6-crm=crm 7-people=crm/o/people; do go "${page#*=}"; sleep 8; photo "${page%%=*}"; done
# Back twice: to the page before, and to the one before that
adb shell input keyevent BACK; sleep 3; photo 8-back
# opened by a link while it wasn't running
adb shell am force-stop "$id"; sleep 1; go inbox; sleep 10; photo 9-inbox
adb shell input keyevent HOME; sleep 2; photo 0-home
adb logcat -d | grep -aE "Capacitor|chromium|AndroidRuntime|kanbo" | tail -250 > "$out/android-log.txt"

# signing in: the pretend service runs here, and the phone's own "localhost" is led to it
[ -n "$in" ] || exit 0
LASTS=60 node "$here/pretend.mjs" 9977 "$out/android-signin-service.txt" "$out/away" & service=$!
adb reverse tcp:9977 tcp:9977
adb shell dumpsys package com.android.chrome | grep -m1 versionName | sed 's/^ */Chrome /' | tee -a "$out/webview.txt"
# (without the browser's own welcome, which a phone in use has long had)
adb shell "echo 'chrome --disable-fre --no-default-browser-check --no-first-run' > /data/local/tmp/chrome-command-line"; adb shell am set-debug-app --persistent com.android.chrome
adb logcat -c
adb install -r "$in"
timeout 3060 node "$here/touch-android.mjs" "$out" signin || echo "signing in stopped early"
# (its beginning and its end: an hour of it is more than anybody reads, and what went wrong is mostly near the end)
adb logcat -d | grep -aE "Capacitor|chromium|AndroidRuntime|kanbo|CustomTabs|AuthTab" > "$out/all.txt"; head -2000 "$out/all.txt" > "$out/android-log-signin.txt"
if [ "$(wc -l < "$out/all.txt")" -gt 2000 ]; then echo "…" >> "$out/android-log-signin.txt"; tail -n +2001 "$out/all.txt" | tail -4000 >> "$out/android-log-signin.txt"; fi; rm -f "$out/all.txt"
kill $service; rm -f "$out/away"; adb shell cmd connectivity airplane-mode disable; cat "$out/android-signin-service.txt"
