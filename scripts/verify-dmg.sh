#!/bin/bash
set -euo pipefail

version=$(node -p "require('./package.json').version")
image=${1:?Supply the path to the kubecmdr DMG}
(
  cd "$(dirname "$image")"
  shasum -a 256 -c "$(basename "$image").sha256"
)
hdiutil verify "$image"
mount=$(mktemp -d)
trap 'rmdir "$mount"' EXIT
hdiutil attach -nobrowse -readonly -mountpoint "$mount" "$image"
trap 'hdiutil detach "$mount" && rmdir "$mount"' EXIT

app="$mount/kubecmdr.app"
plist="$app/Contents/Info.plist"
[[ $(readlink "$mount/Applications") == /Applications ]]
[[ $(plutil -extract CFBundleIdentifier raw "$plist") == app.kubecmdr.desktop ]]
[[ $(plutil -extract CFBundleShortVersionString raw "$plist") == "$version" ]]
[[ $(plutil -extract LSMinimumSystemVersion raw "$plist") == 13.0 ]]
lipo "$app/Contents/MacOS/kubecmdr-desktop" -verify_arch arm64
codesign --verify --deep --strict --verbose=2 "$app"
