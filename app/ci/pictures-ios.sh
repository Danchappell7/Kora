#!/bin/bash
# Opens the built app in a simulator, goes to a few pages by the app's own links, and photographs them.
#   bash app/ci/pictures-ios.sh <App.app> <folder for the pictures> [the pages made to sign in with pretend.mjs]
set -u
app=$1 out=$2 in=${3:-} id=uk.co.kanbo.app
mkdir -p "$out"
# the newest system that has this phone (the foldable one has a system of its own, with the same number)
u=$(xcrun simctl list devices available -j | jq -r '[.devices | to_entries[] | (.key | capture("iOS-(?<a>[0-9]+)-(?<b>[0-9]+)") // empty | [(.a, .b) | tonumber]) as $v | .value[] | select(.name == "iPhone 18 Pro") | {v: $v, udid}] | sort_by(.v) | last | .udid // empty')
[ -n "$u" ] || { echo "no such iPhone here"; xcrun simctl list devices available; exit 1; }
xcrun simctl list devices available | grep -B40 "$u" | grep -E "^-- |$u" | tail -2
xcrun simctl boot "$u"; xcrun simctl bootstatus "$u" -b > /dev/null
xcrun simctl status_bar "$u" override --time 9:41 --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3
photo() { xcrun simctl io "$u" screenshot "$out/iphone-$1.png" 2> /dev/null && sips -Z 1500 "$out/iphone-$1.png" > /dev/null; }

xcrun simctl install "$u" "$app"
xcrun simctl addmedia "$u" "$(dirname "$0")/card.png"   # (a card for "Scan a card": a simulator has no camera, and takes it from the photos)
photo 0-home
xcrun simctl launch "$u" "$id"
sleep 1; photo 1-start
sleep 14; photo 2-today
for page in 3-tasks=tasks 4-calendar=calendar 5-task='?task=t-1' 6-crm=crm 7-people=crm/o/people; do
  xcrun simctl openurl "$u" "$id://open/${page#*=}"
  sleep 8; photo "${page%%=*}"
done
# opened by a link while it wasn't running
xcrun simctl terminate "$u" "$id"; sleep 1
xcrun simctl openurl "$u" "$id://open/inbox"
sleep 10; photo 8-inbox
xcrun simctl spawn "$u" log show --last 10m --style compact --predicate 'process == "App"' 2> /dev/null | grep -aE "⚡|rror|CAP|Kanbo" | tail -200 > "$out/iphone-log.txt"

# …and as a finger uses it (touch-ios), filmed
xcrun simctl io "$u" recordVideo --codec h264 --force "$out/iphone-film.mp4" 2> /dev/null &
film=$!
TEST_RUNNER_OUT="$(cd "$out" && pwd)" xcodebuild test -project app/ci/touch-ios/Touch.xcodeproj -scheme Touch -destination "id=$u" -derivedDataPath build-touch -only-testing:Touch/Touch/testKanbo CODE_SIGN_IDENTITY=- > "$out/whole.txt" 2>&1
{ grep -a "error: " "$out/whole.txt" | head -20; tail -60 "$out/whole.txt"; } > "$out/iphone-touch-build.txt"; rm "$out/whole.txt"
kill -INT $film; wait $film

# signing in: the same app with those pages in it. The pretend service runs here, and a simulator's "localhost" is this machine
if [ -n "$in" ]; then
  signs="$(dirname "$app")/signs-in/App.app"; mkdir -p "$(dirname "$signs")"; cp -R "$app" "$signs"
  rm -rf "$signs/public"; cp -R "$in" "$signs/public"; cp "$app"/public/cordova*.js "$signs/public/" 2> /dev/null
  for one in "$signs/PlugIns/Widgets.appex" "$signs/PlugIns/Share.appex" "$signs"; do   # (the pretend service has no https; and what's inside is signed before what's around it)
    plutil -replace NSAppTransportSecurity -json '{"NSAllowsLocalNetworking":true}' "$one/Info.plist"
    [ "$one" = "$signs" ] || codesign -f -s - --preserve-metadata=entitlements,flags "$one"
  done
  codesign -f -s - --preserve-metadata=entitlements,flags "$signs"
  IPHONE=$u LASTS=60 node "$(dirname "$0")/pretend.mjs" 9977 "$out/iphone-signin-service.txt" "$(cd "$out" && pwd)/away" & service=$!
  xcrun simctl uninstall "$u" "$id"; xcrun simctl install "$u" "$signs"
  # (the phone comes with pictures of its own; if it ever doesn't, there's one to share)
  xcrun simctl addmedia "$u" "$out/iphone-0-home.png"
  # …and a long one, as of a whole conversation: the last that came, so it's told apart by its size (picture, in Touch.swift)
  cp "$out/iphone-0-home.png" "$out/long.png"
  sips --resampleWidth 1206 "$out/long.png" > /dev/null; sips --padToHeightWidth 9000 1206 --padColor FFFFFF "$out/long.png" > /dev/null; xcrun simctl addmedia "$u" "$out/long.png"; rm -f "$out/long.png"
  TEST_RUNNER_OUT="$(cd "$out" && pwd)" xcodebuild test-without-building -project app/ci/touch-ios/Touch.xcodeproj -scheme Touch -destination "id=$u" -derivedDataPath build-touch -only-testing:Touch/Touch/testSignIn > "$out/whole.txt" 2>&1
  { grep -a "error: " "$out/whole.txt" | head -20; tail -60 "$out/whole.txt"; } > "$out/iphone-signin-build.txt"; rm "$out/whole.txt"
  xcrun simctl spawn "$u" log show --last 5m --style compact --predicate 'process == "App"' 2> /dev/null | grep -aE "⚡|rror|CAP|Kanbo|ATS|Keychain" | tail -200 > "$out/iphone-log-signin.txt"
  # when each step happened inside Kanbo (mark, in Shared/Device.swift)
  xcrun simctl spawn "$u" log show --last 90m --style compact --predicate 'category == "marks"' 2> /dev/null | cut -c1-160 | tail -80 > "$out/iphone-marks.txt"
  kill $service; rm -f "$out/away"; cat "$out/iphone-signin-service.txt"; grep -E "error|passed|failed" "$out/iphone-signin-build.txt" | tail -6
fi
for p in "$out"/iphone-touch-*.png; do sips -Z 1500 "$p" > /dev/null 2>&1; done
grep -E "error|TEST|passed|failed" "$out/iphone-touch-build.txt" | tail -12
xcrun simctl shutdown "$u"
