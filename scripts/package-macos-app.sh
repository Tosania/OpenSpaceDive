#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP_NAME="OpenSpaceDive"
BUNDLE_ID="org.soarlab.openspacedive"
OUT_APP="$REPO_ROOT/release/${APP_NAME}.app"
ELECTRON_APP="$REPO_ROOT/node_modules/electron/dist/Electron.app"
ENTITLEMENTS="$REPO_ROOT/scripts/entitlements.mac.plist"
PLIST_BUDDY="/usr/libexec/PlistBuddy"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Error: package-macos-app.sh only runs on macOS." >&2
  exit 1
fi

if [[ ! -d "$ELECTRON_APP" ]]; then
  echo "Error: Electron runtime not found at $ELECTRON_APP. Run npm install first." >&2
  exit 1
fi

SIGN_IDENTITY="${SIGN_IDENTITY:-$(security find-identity -v -p codesigning | awk -F'"' '/Apple Development|Developer ID Application/{print $2; exit}')}"
if [[ -z "$SIGN_IDENTITY" ]]; then
  echo "Warning: No Apple Development / Developer ID certificate found; falling back to ad-hoc signing (macOS TCC permissions will reset on rebuild)." >&2
  SIGN_IDENTITY="-"
fi
echo "==> Signing identity: $SIGN_IDENTITY"

echo "==> Building core, desktop, and Rust release driver..."
(cd "$REPO_ROOT" && npm run build:core && npm run build:desktop && cargo build --release --manifest-path driver/Cargo.toml)

DRIVER_BIN="$REPO_ROOT/driver/target/release/openspacedive-driver"
if [[ ! -x "$DRIVER_BIN" ]]; then
  echo "Error: Release driver missing at $DRIVER_BIN" >&2
  exit 1
fi

echo "==> Assembling $OUT_APP..."
rm -rf "$OUT_APP"
mkdir -p "$REPO_ROOT/release"
ditto "$ELECTRON_APP" "$OUT_APP"

# Rename main executable
mv "$OUT_APP/Contents/MacOS/Electron" "$OUT_APP/Contents/MacOS/${APP_NAME}"

# Patch Info.plist with fixed Bundle ID and macOS privacy usage descriptions
INFO="$OUT_APP/Contents/Info.plist"
set_plist() {
  local key="$1" type="$2" val="$3"
  "$PLIST_BUDDY" -c "Set :$key $val" "$INFO" 2>/dev/null || "$PLIST_BUDDY" -c "Add :$key $type $val" "$INFO"
}
set_plist CFBundleExecutable string "$APP_NAME"
set_plist CFBundleName string "$APP_NAME"
set_plist CFBundleDisplayName string "$APP_NAME"
set_plist CFBundleIdentifier string "$BUNDLE_ID"
set_plist NSMicrophoneUsageDescription string "OpenSpaceDive 需要麦克风权限以进行实时语音协作与打断。"
set_plist NSScreenCaptureUsageDescription string "OpenSpaceDive 需要屏幕录制权限以观察画面并执行你的指令。"
set_plist NSAppleEventsUsageDescription string "OpenSpaceDive 需要系统事件权限以与桌面应用协作。"

# Embed self-contained app payload (no workspace symlinks)
rm -rf "$OUT_APP/Contents/Resources/default_app.asar" "$OUT_APP/Contents/Resources/app"
APP_RES="$OUT_APP/Contents/Resources/app"
mkdir -p "$APP_RES/node_modules/@openspacedive/core"
cat > "$APP_RES/package.json" <<'JSON'
{
  "name": "openspacedive",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "./dist/main.js"
}
JSON
cp -R "$REPO_ROOT/apps/desktop/dist" "$APP_RES/dist"
cp "$REPO_ROOT/packages/core/package.json" "$APP_RES/node_modules/@openspacedive/core/package.json"
cp -R "$REPO_ROOT/packages/core/dist" "$APP_RES/node_modules/@openspacedive/core/dist"
cp -RL "$REPO_ROOT/node_modules/ws" "$APP_RES/node_modules/ws"

# Embed Rust release driver inside Contents/Helpers so macOS attributes TCC to OpenSpaceDive.app
mkdir -p "$OUT_APP/Contents/Helpers"
cp "$DRIVER_BIN" "$OUT_APP/Contents/Helpers/openspacedive-driver"
chmod +x "$OUT_APP/Contents/Helpers/openspacedive-driver"

echo "==> Signing bundle inside-out..."
xattr -cr "$OUT_APP"
SIGN_FLAGS=(--force --sign "$SIGN_IDENTITY" --timestamp=none)
if [[ "$SIGN_IDENTITY" != "-" ]]; then
  SIGN_FLAGS+=(--options runtime)
fi

codesign "${SIGN_FLAGS[@]}" --identifier "${BUNDLE_ID}.driver" "$OUT_APP/Contents/Helpers/openspacedive-driver"

# Sign nested frameworks, dylibs, and helper apps
find "$OUT_APP/Contents/Frameworks" -type f \( -name "*.dylib" -o -name "chrome_crashpad_handler" -o -name "ShipIt" \) -print0 | while IFS= read -r -d '' bin; do
  codesign "${SIGN_FLAGS[@]}" "$bin"
done

for fw in "$OUT_APP/Contents/Frameworks"/*.framework; do
  [[ -e "$fw" ]] || continue
  codesign "${SIGN_FLAGS[@]}" "$fw"
done

for helper in "$OUT_APP/Contents/Frameworks"/*.app; do
  [[ -e "$helper" ]] || continue
  codesign "${SIGN_FLAGS[@]}" --entitlements "$ENTITLEMENTS" "$helper"
done

codesign "${SIGN_FLAGS[@]}" --entitlements "$ENTITLEMENTS" "$OUT_APP"

echo "==> Verifying signature..."
codesign --verify --deep --strict --verbose=2 "$OUT_APP"
codesign -dv "$OUT_APP" 2>&1 | grep -E '^(Executable|Identifier|TeamIdentifier|Signature|Info\.plist|Authority)=' || true
echo "==> Done! Launch via: bash scripts/run-mac.sh"
