#!/bin/bash
# Opens the built app in a simulator, goes to a few pages by the app's own links, and photographs them.
#   bash app/ci/pictures-ios.sh <App.app> <folder for the pictures>
set -u
app=$1 out=$2 id=uk.co.kanbo.app
mkdir -p "$out"
runtime=$(xcrun simctl list runtimes available -j | jq -r '[.runtimes[] | select(.platform == "iOS")] | last | .identifier')
echo "system: $runtime"
u=$(xcrun simctl list devices available -j | jq -r --arg r "$runtime" '.devices[$r][]? | select(.name == "iPhone 18 Pro") | .udid' | head -1)
[ -n "$u" ] || { echo "no such iPhone here"; xcrun simctl list devices available; exit 1; }
xcrun simctl boot "$u"; xcrun simctl bootstatus "$u" -b > /dev/null
xcrun simctl status_bar "$u" override --time 9:41 --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3
photo() { xcrun simctl io "$u" screenshot "$out/iphone-$1.png" 2> /dev/null && sips -Z 1500 "$out/iphone-$1.png" > /dev/null; }

xcrun simctl install "$u" "$app"
photo 0-home
xcrun simctl launch "$u" "$id"
sleep 1; photo 1-start
sleep 14; photo 2-today
for page in 3-tasks=tasks 4-calendar=calendar 5-task='?task=t-nl-2' 6-crm=crm 7-people=crm/o/people; do
  xcrun simctl openurl "$u" "$id://open/${page#*=}"
  sleep 8; photo "${page%%=*}"
done
# opened by a link while it wasn't running
xcrun simctl terminate "$u" "$id"; sleep 1
xcrun simctl openurl "$u" "$id://open/inbox"
sleep 10; photo 8-inbox
xcrun simctl spawn "$u" log show --last 10m --style compact --predicate 'process == "App"' 2> /dev/null | grep -aE "⚡|rror|CAP|Kanbo" | tail -200 > "$out/iphone-log.txt"
xcrun simctl shutdown "$u"
