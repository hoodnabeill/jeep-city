#!/usr/bin/env bash
# Builds the desktop app for Linux (Arch / Omarchy) and installs it as the pacman package "jeep-city", so it shows up
# in the app launcher. Run again after `git pull` to update. Needs Rust (e.g. `mise use -g rust`) and Node.
set -euo pipefail
desktop="$(cd "$(dirname "$0")/.." && pwd)"
repo="$(cd "$desktop/../.." && pwd)"
version="$(node -p "require('$desktop/package.json').version")"

cd "$repo"
[ -d node_modules ] || npm ci --no-audit --no-fund
# Same server addresses as the CI builds; each device can still change them on the login screen.
export VITE_SERVER_URLS="${VITE_SERVER_URLS:-http://192.168.1.24/api,https://app.jeepcity-system.com/api}"
npm run build -w @jc/desktop -- --no-bundle

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
sed "s/^pkgver=.*/pkgver=$version/" "$desktop/linux/PKGBUILD" > "$work/PKGBUILD"
cd "$work" && JC_DESKTOP="$desktop" makepkg -fsi --noconfirm
