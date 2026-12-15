#!/usr/bin/env bash
# Builds the desktop app for Linux (Arch / Omarchy) and installs it as the pacman package "jeep-city", so it shows up
# in the app launcher. Run again after `git pull` to update. Needs Node, and Rust or mise (it fetches Rust itself).
set -euo pipefail
desktop="$(cd "$(dirname "$0")/.." && pwd)"
repo="$(cd "$desktop/../.." && pwd)"
version="$(node -p "require('$desktop/package.json').version")"

cd "$repo"
[ -d node_modules ] || npm ci --no-audit --no-fund
# Same server addresses as the CI builds; each device can still change them on the login screen.
export VITE_SERVER_URLS="${VITE_SERVER_URLS:-https://lan.jeepcity-system.com/api,https://app.jeepcity-system.com/api}"
# A mise "cargo" shim with no Rust version set fails, so run the build through mise when it is there.
if command -v mise >/dev/null; then
  mise install -q rust@stable
  mise exec rust@stable -- npm run build -w @jc/desktop -- --no-bundle
else
  npm run build -w @jc/desktop -- --no-bundle
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
sed "s/^pkgver=.*/pkgver=$version/" "$desktop/linux/PKGBUILD" > "$work/PKGBUILD"
cd "$work" && JC_DESKTOP="$desktop" makepkg -fsi --noconfirm
