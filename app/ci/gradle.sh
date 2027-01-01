#!/bin/bash
# Gradle, tried again when a library server turns GitHub's machines away ("429, too many requests") or doesn't answer. Anything else fails at once.
#   cd app/android && bash ../ci/gradle.sh <what gradlew is asked for>
said=$(mktemp)
for wait in ${GRADLE_WAITS:-60 150 0}; do
  ./gradlew "$@" 2>&1 | tee "$said"; code=${PIPESTATUS[0]}
  [ "$code" = 0 ] && exit 0
  grep -qE 'status code (429|50[0-9])|Could not (GET|HEAD) |Connection (reset|timed out)|Read timed out|terminated the handshake' "$said" && [ "$wait" != 0 ] || exit "$code"
  echo "A library server turned us away. Again in $wait seconds."; sleep "$wait"
done
