#!/usr/bin/env bash
# Builds "dist/分享控制台.app", a native macOS window for the now-share panel.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SERVER_DIR="$(cd "$HERE/../now-share" && pwd)"
SUPPORT="$HOME/Library/Application Support/now-share"
ICON="$HERE/../now-share-icon/out/AppIcon.icns"
NODE="$(command -v node)"
APP="$HERE/dist/分享控制台.app"

# Install the server outside ~/Documents (the app then needs no folder permission).
mkdir -p "$SUPPORT/app" "$SUPPORT/data"
chmod 700 "$SUPPORT/data"
rm -rf "$SUPPORT/app/"*
cp -R "$SERVER_DIR"/*.mjs "$SERVER_DIR/public" "$SERVER_DIR/package.json" "$SUPPORT/app/"
# First time only: bring over the keys and settings made so far.
if [ ! -f "$SUPPORT/data/config.json" ] && [ -f "$SERVER_DIR/data/config.json" ]; then
  cp -p "$SERVER_DIR"/data/*.json "$SUPPORT/data/"
fi

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
swiftc -O -target "$(uname -m)-apple-macosx13.0" "$HERE/mac/main.swift" "$HERE/mac/heart.swift" -o "$APP/Contents/MacOS/NowShare"
cp "$ICON" "$APP/Contents/Resources/AppIcon.icns"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>分享控制台</string>
  <key>CFBundleDisplayName</key><string>分享控制台</string>
  <key>CFBundleIdentifier</key><string>com.eason.nowshare.mac</string>
  <key>CFBundleExecutable</key><string>NowShare</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
  <key>NSBluetoothAlwaysUsageDescription</key><string>用來讀取你手環廣播的心率和電量。</string>
  <key>NSAppleEventsUsageDescription</key><string>用來讀取目前正在用的 App 和瀏覽器分頁，顯示在你的公開頁。</string>
  <key>NowShareNode</key><string>$NODE</string>
</dict>
</plist>
PLIST

codesign --force --sign - "$APP"
rm -rf "/Applications/分享控制台.app"
cp -R "$APP" "/Applications/"
echo "Built and installed: /Applications/分享控制台.app"
