#!/bin/bash
# Kanbo on a large iPad: signs in, uses it upright, lying down and on half the screen, and takes the store's pictures (testIPad and testIPadStore, touch-ios).
#   bash app/ci/pictures-ipad.sh <App.app> <folder for the pictures> <the pages made to sign in with pretend.mjs>
set -u
app=$1 out=$2 in=$3 id=uk.co.kanbo.app
mkdir -p "$out/store"; out=$(cd "$out" && pwd)
# the newest system, and on it the iPad whose pictures Apple asks for: 13 inches
u=$(xcrun simctl list devices available -j | jq -r '[.devices | to_entries[] | (.key | capture("iOS-(?<a>[0-9]+)-(?<b>[0-9]+)") // empty | [(.a, .b) | tonumber]) as $v | .value[] | select(.name | test("^iPad (Pro|Air) 13-inch")) | {v: $v, pro: (.name | test("Pro")), udid}] | sort_by(.v, .pro) | last | .udid // empty')
[ -n "$u" ] || { echo "no 13-inch iPad here"; xcrun simctl list devices available; exit 1; }
xcrun simctl list devices available | grep -B40 "$u" | grep -E "^-- |$u" | tail -2
# the pictures for the store are of a morning: this machine goes to where it's nine o'clock now (the iPad and the pretend service follow it)
if [ -n "${CI:-}" ]; then
  h=$((10#$(date -u +%H))); off=$((9 - h)); [ $off -ge -12 ] || off=$((off + 24))
  [ $off -ge 0 ] && zone="Etc/GMT-$off" || zone="Etc/GMT+$((-off))"   # (these names count the other way round)
  sudo ln -sf "/usr/share/zoneinfo/$zone" /etc/localtime; echo "here it's now $(date)"
fi
xcrun simctl boot "$u"; xcrun simctl bootstatus "$u" -b > /dev/null
xcrun simctl status_bar "$u" override --time "$(date +%Y-%m-%dT09:41:00%z | sed -E 's/(..)$/:\1/')" --batteryState charged --batteryLevel 100 --wifiBars 3 || xcrun simctl status_bar "$u" override --time 9:41 --batteryState charged --batteryLevel 100 --wifiBars 3

# the app with the pages that sign in, as pictures-ios.sh makes it
signs="$(dirname "$app")/signs-in/App.app"; mkdir -p "$(dirname "$signs")"; cp -R "$app" "$signs"
rm -rf "$signs/public"; cp -R "$in" "$signs/public"; cp "$app"/public/cordova*.js "$signs/public/" 2> /dev/null
for one in "$signs/PlugIns/Widgets.appex" "$signs/PlugIns/Share.appex" "$signs"; do
  plutil -replace NSAppTransportSecurity -json '{"NSAllowsLocalNetworking":true}' "$one/Info.plist"
  [ "$one" = "$signs" ] || codesign -f -s - --preserve-metadata=entitlements,flags "$one"
done
codesign -f -s - --preserve-metadata=entitlements,flags "$signs"
plutil -extract UIDeviceFamily json -o - "$signs/Info.plist"; echo

# testIPad with the plain service, testIPadStore with a week in it; each with a fresh Kanbo
use() { # <test> <name for its files> [STORE=1]
  env ${3:+"$3"} node "$(dirname "$0")/pretend.mjs" 9977 "$out/$2-service.txt" & service=$!
  xcrun simctl uninstall "$u" "$id"; xcrun simctl install "$u" "$signs"
  TEST_RUNNER_OUT="$out" xcodebuild test -project app/ci/touch-ios/Touch.xcodeproj -scheme Touch -destination "id=$u" -derivedDataPath build-touch "-only-testing:Touch/Touch/$1" CODE_SIGN_IDENTITY=- > "$out/whole.txt" 2>&1
  { grep -a "error: " "$out/whole.txt" | head -20; tail -60 "$out/whole.txt"; } > "$out/$2-build.txt"; rm "$out/whole.txt"
  kill $service; wait $service 2> /dev/null
  grep -E "error|passed|failed" "$out/$2-build.txt" | tail -8
}
use testIPad ipad
use testIPadStore ipad-store STORE=1
xcrun simctl spawn "$u" log show --last 20m --style compact --predicate 'process == "App"' 2> /dev/null | grep -aE "⚡|rror|CAP|Kanbo" | tail -200 > "$out/ipad-log.txt"
# a crash leaves its report on this machine
cp "$HOME"/Library/Logs/DiagnosticReports/App-*.ips "$out/" 2> /dev/null

for p in "$out"/ipad-*.png; do sips -Z 1500 "$p" > /dev/null 2>&1; done
# the store's stay as big as they are, in one of the two sizes Apple takes for 13 inches, without the see-through layer it refuses
mv "$out"/store-*.png "$out/store/" 2> /dev/null
for p in "$out"/store/*.png; do
  [ -e "$p" ] || { echo "NO PICTURES FOR THE STORE"; break; }
  sips -s format jpeg -s formatOptions 92 "$p" --out "${p%.png}.jpg" > /dev/null && rm "$p"
  size=$(sips -g pixelWidth -g pixelHeight "${p%.png}.jpg" | awk '/pixel/ { print $2 }' | paste -sd x -)
  case $size in 2064x2752 | 2048x2732) echo "$(basename "${p%.png}") $size" ;; *) echo "$(basename "${p%.png}") $size: NOT A SIZE APPLE TAKES" ;; esac
done
xcrun simctl shutdown "$u"
