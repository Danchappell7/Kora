#!/bin/bash
# Opens the built app in the emulator that's running and photographs it.
#   bash app/ci/pictures-android.sh <app.apk> <folder for the pictures>
set -u
apk=$1 out=$2 id=uk.co.kanbo.app
mkdir -p "$out"
adb shell dumpsys package com.google.android.webview | grep -m1 versionName | tee "$out/webview.txt"
adb install -r "$apk"
adb logcat -c
adb shell am start -W -n "$id/.MainActivity"
sleep 15
adb exec-out screencap -p > "$out/android-today.png"
adb logcat -d | grep -aE "Capacitor|chromium|AndroidRuntime" | tail -200 > "$out/android-log.txt"
