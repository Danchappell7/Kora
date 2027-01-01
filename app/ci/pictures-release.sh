#!/bin/bash
# Opens the build for the store in the emulator that's running: as it is, and then the one made to sign in, used like the ordinary one.
#   bash app/ci/pictures-release.sh <release.apk> <folder for the pictures> <release-in.apk>
set -u
apk=$1 out=$2 in=$3 id=uk.co.kanbo.app here=$(dirname "$0"); mkdir -p "$out"
say() { echo "$1" | tee -a "$out/android-opened.txt"; }
# (its page can't be asked anything, so the phone reads the screen out, as it does for somebody who can't see it)
words() { adb shell uiautomator dump /sdcard/window.xml > /dev/null 2>&1; adb shell cat /sdcard/window.xml | grep -oE '(text|content-desc)="[^"]+"' | cut -d'"' -f2 | tr '\n' ' ' | cut -c1-400; }
# (other apps on a test phone fall over by themselves now and then: only what's about Kanbo)
fell() { adb logcat -d | grep -aE "Process: $id|(ClassNotFound|NoClassDefFound|NoSuchMethod|NoSuchField|Instantiation)[A-Za-z]*.*(uk\.co\.kanbo|getcapacitor|androidx\.work|google\.firebase)" | head -20; }

adb install -r "$apk"; adb logcat -c; adb shell am start -W -n "$id/.MainActivity" | grep -E "Status|TotalTime"
seen=; for _ in $(seq 1 30); do sleep 3; seen=$(words); case "$seen" in *Today*) break ;; esac; done
adb exec-out screencap -p > "$out/android-release-1-open.png"
case "$seen" in *Today*) say "the build for the store opens: $seen" ;; *) say "THE BUILD FOR THE STORE DOESN'T SHOW TODAY: $seen" ;; esac
if adb shell cat /proc/net/unix | grep -q "webview_devtools_remote_$(adb shell pidof $id | tr -d '\r')"; then say "ITS PAGE CAN BE LOOKED INTO FROM A COMPUTER"; else say "its page can't be looked into from a computer"; fi
broke=$(fell); [ -z "$broke" ] && say "nothing in it broke" || say "SOMETHING IN IT BROKE: $broke"

# the same small build with the pages that sign in: everything the ordinary one is put through (signing in, the phone's safe, notices and their buttons,
# the tile, the widget), because it's what's called by name that R8 breaks
adb uninstall "$id" > /dev/null
LASTS=60 node "$here/pretend.mjs" 9977 "$out/android-signin-service.txt" "$out/away" & service=$!
adb reverse tcp:9977 tcp:9977
adb shell "echo 'chrome --disable-fre --no-default-browser-check --no-first-run' > /data/local/tmp/chrome-command-line"; adb shell am set-debug-app --persistent com.android.chrome
adb logcat -c; adb install -r "$in"
timeout 2700 node "$here/touch-android.mjs" "$out" signin || say "signing in stopped early"
broke=$(fell); [ -z "$broke" ] && say "nothing in the one that signs in broke" || say "SOMETHING IN THE ONE THAT SIGNS IN BROKE: $broke"
adb logcat -d | grep -aE "Capacitor|chromium|AndroidRuntime|kanbo|WM-|CustomTabs|AuthTab" | head -4000 > "$out/android-log-signin.txt"
kill $service; rm -f "$out/away"; adb shell cmd connectivity airplane-mode disable; cat "$out/android-opened.txt" "$out/android-signin-service.txt"
