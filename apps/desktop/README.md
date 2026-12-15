# Windows and Linux app (Tauri 2)

The same React client as the web app, in a native window (WebView2, built into Windows 11), ~10 MB installer.

- **Build:** GitHub Actions → workflow **Apps** → job `windows` → artifact `windows-installer` (`Jeep City_x.y.z_x64-setup.exe`).
  A version tag (`git tag v0.1.0 && git push --tags`) also attaches it to a GitHub Release.
- **Server addresses:** login screen → «عنوان الخادم»: the shop address (`https://lan.<domain>/api`, https on the
  shop network, deploy/README.md) is tried first, the tunnel address (`https://jc.<domain>/api`) when outside or when the LAN does not answer within 3 s (D-88).
  Defaults can be baked in with the repository variable `SERVER_URLS`.
- **Offline:** the app keeps its local copy and outbox (Phase 4) exactly like the browser version.
- **Linux:** the same app, on the system WebKitGTK. CI job `linux` → artifact `linux-app` (AppImage + .deb), also attached to tagged releases.
  On Arch / Omarchy, `apps/desktop/linux/install.sh` builds it and installs the pacman package `jeep-city`
  (binary, launcher entry, icon), so it opens from the app launcher. Needs Rust (`mise use -g rust`) and Node; rerun after `git pull` to update.
  Linux builds don't update themselves (the updater's `latest.json` lists Windows only).
- **Local build** (optional, needs Rust + Visual Studio Build Tools): `npm run build -w @jc/desktop`.
- **Icons:** regenerate from `app-icon.png` with `npm run icons -w @jc/desktop`.
- Not done yet: code signing (Windows SmartScreen warns "unknown publisher" until a certificate is bought), auto-update.
