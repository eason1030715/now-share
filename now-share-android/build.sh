#!/usr/bin/env bash
# Builds the Android app with the SDK's own tools (no Gradle needed).
# The web panel files are copied from now-share/public, so both versions show the same UI.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
BT="$SDK/build-tools/36.0.0"
PLAT="$SDK/platforms/android-36"
JAR="$PLAT/android.jar"
OUT="$HERE/build"
PANEL="$HERE/../now-share/public"

rm -rf "$OUT"
mkdir -p "$OUT/classes" "$OUT/dex"

# 1. Same UI as the Mac panel.
cp "$PANEL/host.html" "$PANEL/host.js" "$PANEL/now-ui.css" "$PANEL/index.html" "$PANEL/now-view.js" "$HERE/assets/"

# Icons drawn by ../now-share-icon/make-icon.swift.
ICONS="$HERE/../now-share-icon/out"
for d in "$ICONS"/android/mipmap-*; do
  mkdir -p "$HERE/res/$(basename "$d")"
  cp "$d"/*.png "$HERE/res/$(basename "$d")/"
done
cp "$ICONS/android/mipmap-xxxhdpi/ic_launcher.png" "$HERE/assets/logo.png"

# Health permission names must exist in the SDK and be declared, or Android silently ignores them.
python3 -I - "$HERE" "$JAR" <<'PY'
import re, subprocess, sys
here, jar = sys.argv[1], sys.argv[2]
source = open(here + '/src/com/eason/nowshare/HealthSync.java', encoding='utf-8').read()
names = re.findall(r'"([A-Z0-9_]+)"', re.search(r'PERMISSIONS = \{(.*?)\};', source, re.S).group(1))
wanted = {'android.permission.health.READ_' + n for n in names}
sdk = set(re.findall(r'"(android\.permission\.health\.[A-Z0-9_]+)"', subprocess.run(
    ['javap', '-cp', jar, '-constants', 'android.health.connect.HealthPermissions'], capture_output=True, text=True, check=True).stdout))
declared = set(re.findall(r'android:name="(android\.permission\.health\.[A-Z0-9_]+)"', open(here + '/AndroidManifest.xml', encoding='utf-8').read()))
bad = sorted(wanted - sdk) + sorted(wanted - declared)
if not names or bad:
    sys.exit('health permission check failed: ' + ', '.join(bad))
print(f'health permissions ok: {len(wanted)} requested, all known and declared')
PY

# 2. Compile Java against the Android platform jar.
find "$HERE/src" -name '*.java' | sed 's/.*/"&"/' > "$OUT/sources.txt"
javac --release 8 -classpath "$JAR" -d "$OUT/classes" @"$OUT/sources.txt"

# 3. Convert to DEX.
find "$OUT/classes" -name '*.class' -print0 | xargs -0 "$BT/d8" --release --min-api 24 --lib "$JAR" --output "$OUT/dex"

# 4. Package resources and assets, then add classes.dex.
"$BT/aapt2" compile --dir "$HERE/res" -o "$OUT/res.zip"
"$BT/aapt2" link -o "$OUT/app-unsigned.apk" "$OUT/res.zip" \
  --manifest "$HERE/AndroidManifest.xml" \
  -I "$JAR" \
  -A "$HERE/assets" \
  --min-sdk-version 24 --target-sdk-version 36 \
  --version-code 10 --version-name 0.10.0
(cd "$OUT/dex" && zip -q "$OUT/app-unsigned.apk" classes.dex)

# 5. Align and sign with a debug key (created once).
"$BT/zipalign" -f 4 "$OUT/app-unsigned.apk" "$OUT/app-aligned.apk"
KEYSTORE="$HERE/debug.keystore"
if [ ! -f "$KEYSTORE" ]; then
  keytool -genkeypair -keystore "$KEYSTORE" -storepass android -keypass android \
    -alias debug -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Debug" >/dev/null
fi
"$BT/apksigner" sign --ks "$KEYSTORE" --ks-pass pass:android --key-pass pass:android \
  --out "$OUT/nowshare.apk" "$OUT/app-aligned.apk"

echo "Built: $OUT/nowshare.apk"
