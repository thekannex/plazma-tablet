#!/usr/bin/env bash
# APK üretir.
#   bash tools/build-apk.sh          → imzalı: release/plazma-tablet-v<sürüm>.apk
#                                      (gerekenler: keystore.properties + keystore/*.jks)
#   bash tools/build-apk.sh --debug  → hata ayıklama: release/plazma-tablet-v<sürüm>-debug.apk (anahtar gerekmez)
# Gerekenler: JDK 17 (Adoptium), Android SDK (android/local.properties ileri eğik çizgili)
set -euo pipefail
cd "$(dirname "$0")/.."

DEBUG=0
if [ "${1:-}" = "--debug" ]; then DEBUG=1; fi

export JAVA_HOME="${JAVA_HOME_17:-/c/Program Files/Eclipse Adoptium/jdk-17.0.20.101-hotspot}"
export PATH="$JAVA_HOME/bin:$PATH"
# Türkçe sistem dilinde Gradle/Java "i/İ" dönüşümünde hata verir; İngilizce yerel ayarla çalıştır
export GRADLE_OPTS="-Duser.language=en -Duser.country=US -Dfile.encoding=UTF-8"
VERSION=$(node -p "require('./package.json').version")

if [ "$DEBUG" = 0 ] && [ ! -f keystore.properties ]; then
  echo "keystore.properties yok: imzalı APK üretilemez (anahtarsız deneme için --debug)" >&2
  exit 1
fi

npx cap sync android
mkdir -p release

if [ "$DEBUG" = 1 ]; then
  (cd android && ./gradlew assembleDebug --no-daemon -q)
  cp android/app/build/outputs/apk/debug/app-debug.apk "release/plazma-tablet-v$VERSION-debug.apk"
  echo "Hazır: release/plazma-tablet-v$VERSION-debug.apk"
else
  (cd android && ./gradlew assembleRelease --no-daemon -q)
  cp android/app/build/outputs/apk/release/app-release.apk "release/plazma-tablet-v$VERSION.apk"
  echo "Hazır: release/plazma-tablet-v$VERSION.apk"
fi
