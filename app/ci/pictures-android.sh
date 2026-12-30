#!/bin/bash
# Opens the built app in the emulator that's running, goes to a few pages by the app's own links, and photographs them.
#   bash app/ci/pictures-android.sh <app.apk> <folder for the pictures>
set -u
apk=$1 out=$2 id=uk.co.kanbo.app
mkdir -p "$out"
photo() { adb exec-out screencap -p > "$out/android-$1.png"; }
go() { adb shell am start -W -a android.intent.action.VIEW -d "'$id://open/$1'" "$id" > /dev/null; }
adb shell dumpsys package com.google.android.webview | grep -m1 versionName | tee "$out/webview.txt"
adb install -r "$apk"
# first as a finger uses it, from nothing, as on the very first day
adb logcat -c
timeout 400 node "$(dirname "$0")/touch-android.mjs" "$out" || echo "the touches stopped early"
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
