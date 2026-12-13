#!/bin/bash
set -euo pipefail

cd "$(dirname "$0")/.."
if [[ $(uname -sm) != "Darwin arm64" ]]; then
  echo "Build the Apple Silicon installer on an arm64 Mac." >&2
  exit 1
fi

node scripts/check-desktop-oauth.mjs
version=$(node -p "require('./package.json').version")
[[ $(node -p "require('./src-tauri/tauri.conf.json').version") == "$version" ]] || {
  echo "The Tauri and npm versions must match." >&2
  exit 1
}

# Use Tauri's unattended bundler even on a developer Mac.
CI=true npm run tauri build -- --ci "$@" --bundles app,dmg -- --locked
image="kubecmdr_${version}_aarch64.dmg"
(
  cd target/release/bundle/dmg
  shasum -a 256 "$image" > "$image.sha256"
)
bash scripts/verify-dmg.sh "target/release/bundle/dmg/$image"
