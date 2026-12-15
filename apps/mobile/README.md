# Phone apps (Capacitor 8): Android and iOS

The same React client as the web app, in native Android and iOS shells (`android/`, `ios/`). The phone layout
(bottom navigation, safe areas) comes from the client's CSS. Phones sync whenever they reach the server, on the
shop Wi-Fi (LAN address) or anywhere through the Cloudflare Tunnel (D-88).

- **Android:** GitHub Actions → workflow **Apps** → job `android` → artifact `android-apk`: a release APK signed with the
  shop keystore (secrets `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, optional
  `ANDROID_KEY_PASSWORD`). Without them a test build is signed with a throwaway debug key and a release tag fails. Keep
  the keystore and passwords in a password manager: losing them means every phone must reinstall (D-99). Screen updates
  (web.zip) are signed with `WEB_UPDATE_SIGNING_KEY`; the public half lives in `apps/client/src/web-update-key.txt`
  (`node apps/mobile/scripts/web-bundle.mjs public-key <pem>` prints it).
- **iOS:** the `ios` job builds for the simulator to prove it compiles. Installing on iPhones needs an
  **Apple Developer account** ($99/year): then add the signing certificate and profile as repository secrets and the
  job can produce an `.ipa` for TestFlight.
- **After changing the client:** `npm run sync -w @jc/mobile` copies the new build into both native projects.
- **Server addresses:** login screen → «عنوان الخادم», or baked in with the repository variable `SERVER_URLS`.
- **https only:** the shop server answers https on the LAN under its own name (deploy/README.md), and the tunnel is
  https. Android refuses cleartext (`usesCleartextTraffic="false"`, `allowMixedContent: false`) and iOS has no
  plain-http exception, so passwords and login tokens never cross the Wi-Fi in the clear.
- **Icons:** `assets/icon.png` (1024×1024), already copied into both projects.
- Next (Phase 7): phone-first screens for the work the phone is used for (car lookup, photos, status), camera
  for intake photos, push notifications.
