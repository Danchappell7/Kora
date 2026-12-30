#!/bin/bash
# Opens the built app in simulators, once per page, and photographs it.
#   bash app/ci/pictures-ios.sh <App.app> <folder for the pictures>
# A page is chosen by the start path in the app's own settings file, so nothing in Kanbo has to know about this.
set -u
app=$1 out=$2 id=uk.co.kanbo.app
mkdir -p "$out"
runtime=$(xcrun simctl list runtimes available -j | jq -r '[.runtimes[] | select(.platform == "iOS")] | last | .identifier')
echo "system: $runtime"
kept=$(mktemp) && cp "$app/capacitor.config.json" "$kept"

shoot() { # <device> <tag> <name=path>...
  local device=$1 tag=$2 u; shift 2
  u=$(xcrun simctl list devices available -j | jq -r --arg r "$runtime" --arg n "$device" '.devices[$r][]? | select(.name == $n) | .udid' | head -1)
  [ -n "$u" ] || { echo "no $device here"; xcrun simctl list devices available; return; }
  xcrun simctl boot "$u"; xcrun simctl bootstatus "$u" -b > /dev/null
  xcrun simctl status_bar "$u" override --time 9:41 --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3
  for page in "$@"; do
    jq --arg p "${page#*=}" '.server.appStartPath = $p' "$kept" > "$app/capacitor.config.json"
    xcrun simctl terminate "$u" "$id" 2> /dev/null
    xcrun simctl install "$u" "$app" && xcrun simctl launch "$u" "$id"
    sleep 10
    xcrun simctl io "$u" screenshot "$out/$tag-${page%%=*}.png" 2> /dev/null && sips -Z 1500 "$out/$tag-${page%%=*}.png" > /dev/null
  done
  xcrun simctl spawn "$u" log show --last 5m --style compact --predicate 'process == "App"' 2> /dev/null | grep -aE "⚡|rror|CAP" | tail -200 > "$out/$tag-log.txt"
  xcrun simctl shutdown "$u"
}

shoot "iPhone 18 Pro" iphone today=/ tasks=/tasks calendar=/calendar crm=/crm
