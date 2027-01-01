#!/bin/bash
# Builds Android's app as Google Play would get it (not signed), and beside it the same with what a test phone needs to use all of it.
#   bash app/ci/release-android.sh <folder for what it says>
# Makes release.apk, release.aab, mapping.txt (what R8 called things) and release-in.apk here. Both apks get a key made on the spot, so that an emulator takes them.
set -uo pipefail
here=$PWD out=$PWD/$1; cd app/android; main=app/src/main/assets made=app/build/outputs
# (R8 thinks about everything at once: more room than gradle.properties gives an ordinary build)
build() { bash ../ci/gradle.sh -Dorg.gradle.jvmargs=-Xmx5g "$@"; }
release() { build "$@" -x lintVitalRelease 2>&1 | tee -a "$here/build.txt" | tail -5; }
# a library that mentions something only other apps have: R8 stops at it, and writes down the lines that say it's meant. They belong in proguard-rules.pro;
# here they're used once, and said, so that one of them doesn't cost a whole run
make() {
  release "$@" && return 0
  local lines=$made/mapping/release/missing_rules.txt
  [ -s "$lines" ] || { tail -60 "$here/build.txt" > "$out/android-build.txt"; exit 1; }
  echo "R8 STOPPED AT THESE: they belong in proguard-rules.pro" | cat - "$lines" | tee "$out/android-missing-rules.txt"
  cat "$lines" >> app/proguard-rules.pro; release "$@"
}
make assembleRelease bundleRelease || { tail -60 "$here/build.txt" > "$out/android-build.txt"; exit 1; }
cp $made/apk/release/app-release-unsigned.apk "$here/unsigned.apk"; cp $made/bundle/release/app-release.aab "$here/release.aab"; cp $made/mapping/release/mapping.txt "$here/mapping.txt"
# what Google's own checker would stop a release at, said and not obeyed
build lintVitalRelease > "$out/android-lint.txt" 2>&1 && echo "lint: nothing it would stop at" > "$out/android-lint.txt"
tail -120 "$out/android-lint.txt" > "$out/lint.tmp" && mv "$out/lint.tmp" "$out/android-lint.txt"

# …and once more, just as small, with the pages that sign in, the test phones' door for notices (src/debug), and a page that can be asked what's on it
mv $main/public "$here/public-was"; cp -R ../www-in $main/public; cp "$here"/public-was/cordova*.js $main/public/ 2> /dev/null
mkdir -p app/src/release; cp -R app/src/debug/. app/src/release/
cp $main/capacitor.config.json "$here/config-was.json"
node -e 'const fs = require("fs"), f = process.argv[1], c = JSON.parse(fs.readFileSync(f)); c.android = { ...c.android, webContentsDebuggingEnabled: true }; fs.writeFileSync(f, JSON.stringify(c))' $main/capacitor.config.json
release assembleRelease || { tail -60 "$here/build.txt" > "$out/android-build.txt"; exit 1; }
cp $made/apk/release/app-release-unsigned.apk "$here/unsigned-in.apk"
# the project as it was: whoever builds after this gets none of it
rm -rf app/src/release $main/public; mv "$here/public-was" $main/public; mv "$here/config-was.json" $main/capacitor.config.json
./gradlew --stop > /dev/null; cd "$here"; tail -60 build.txt > "$out/android-build.txt"

keytool -genkeypair -keystore try.keystore -storepass only-a-test -alias try -keyalg RSA -keysize 2048 -validity 2 -dname "CN=A test build" 2> /dev/null
sign="$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)/apksigner"
for one in "" -in; do "$sign" sign --ks try.keystore --ks-pass pass:only-a-test --out "release$one.apk" "unsigned$one.apk" || exit 1; done
rm -f try.keystore unsigned*.apk; ls -l release.apk release-in.apk release.aab mapping.txt
