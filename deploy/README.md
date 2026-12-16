# Shop server: setup and recovery

The server is one PC in the shop (D-88). It runs everything in Docker: the database, the API, the web app, the daily
backup and the Cloudflare Tunnel. Staff PCs reach it on the shop network; phones and staff outside reach it through the
tunnel. Nothing is opened on the router.

## What you need

- The server PC with **Ubuntu Server 24.04 LTS** installed (wired network cable, not Wi-Fi).
- A **fixed address** for it on the shop network: in the router, reserve an IP for the server's MAC address
  (example used below: `192.168.1.10`).
- A **Cloudflare account** with the shop's domain added (free plan is enough).
- A **cloud storage account** for the daily copy (Google Drive, OneDrive, Backblaze B2, … anything rclone supports).

## 1. Install Docker (once)

```bash
sudo apt update && sudo apt -y upgrade
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER   # log out and in again after this
sudo systemctl enable docker    # Docker, and with it every service, starts on boot
```

## 2. Get the code and the secrets

```bash
sudo apt -y install git
git clone <the GitHub repo URL> ~/jeepcity
cd ~/jeepcity/deploy
cp .env.example .env
nano .env    # fill in every value; generate secrets with: openssl rand -base64 36
chmod 600 .env
```

`deploy/.env` holds the secrets. It is never committed to git. Keep a copy of it in a password manager: a restore on a
new PC needs it.

## 3. Cloudflare Tunnel

1. Cloudflare dashboard → **Zero Trust → Networks → Tunnels → Create a tunnel** → type **Cloudflared** → name it `jeepcity`.
2. Copy the **token** from the install command into `CLOUDFLARE_TUNNEL_TOKEN` in `.env` (do not run the install command;
   Docker runs cloudflared).
3. **Public hostname**: e.g. `jc.<your-domain>` → service **HTTP** → `web:80`.

## 3b. HTTPS on the shop network (free certificate, D-103)

The server gets a free Let's Encrypt certificate for `lan.jeepcity-system.com` and renews it by itself (the `certs` service). Cloudflare DNS proves the domain is ours, so nothing is opened on the router. With the certificate in place, shop PCs and phones talk to the server over https with nothing to install; plain http from shop devices no longer reaches the API (old apps are sent on to the tunnel), and pages move to `https://lan.jeepcity-system.com`.

Setup (done for the shop on 2026-12-16):
1. Cloudflare API token: «Edit zone DNS», zone `jeepcity-system.com` only. In `deploy/.env`: `CLOUDFLARE_DNS_API_TOKEN=…` and `LAN_HOSTNAME=lan.jeepcity-system.com` (`ACME_EMAIL` optional).
2. Cloudflare DNS: A record `lan` → `192.168.1.24`, **DNS only** (grey cloud).
3. Router: a local DNS entry `lan.jeepcity-system.com` → `192.168.1.24` (and allow it if the router blocks private answers), so the name works when the internet is down.
4. `docker compose up -d`, then check: `docker compose logs certs` says the certificate is in place, `docker compose logs web` says HTTPS is on, and `https://lan.jeepcity-system.com/api/health` opens from a shop PC with no warning.

- **Without the token** everything runs as before (HTTP only) and the logs say why.
- **A broken certificate file** (power cut, full disk) never stops the web container: it starts on HTTP and HTTPS comes back with the next good certificate.
- **Before switching**, make sure no shop browser has unsent changes: the browser address changes to `https://lan.…`, which starts with an empty local copy.

## 4. Cloud copy (rclone)

```bash
docker compose build backup
docker compose run --rm --entrypoint rclone backup config   # create a remote, e.g. "gdrive"
```

Then set `RCLONE_REMOTE=gdrive:jeepcity-backups` in `.env`. The config is saved in `deploy/rclone/` (not in git).

## 5. Start

```bash
docker compose up -d --build
docker compose ps                     # every service "running" / "healthy"
curl http://127.0.0.1/api/health      # {"ok":true,"db":true,...}
```

Create the first Admin (only once):

```bash
read -s -p "Admin password (10+ characters): " P; echo
docker compose exec -e ADMIN_USERNAME=ahmed -e ADMIN_NAME="أحمد الطنطاوي" -e ADMIN_PASSWORD="$P" api npx tsx src/seed.ts; unset P
```

The Byte data can be imported once, before the first real work order (README of the project → «Byte data»; run the
import against the server's database with `DATABASE_URL` from the `api` container).

Open `http://192.168.1.10` on a shop PC, and `https://jc.<your-domain>` from outside.

## 6. Settings to fill once (in the app, as Admin)

- Settings → عام: everything the shop wants.
- `share.baseUrl` = `https://jc.<your-domain>` so the QR on printed documents opens from anywhere (D-89).
- Windows and phone apps: server addresses `http://192.168.1.10/api` (shop) and `https://jc.<your-domain>/api` (outside).

## 7. Before go-live: test a restore

```bash
docker compose exec backup backup.sh now     # first backup
./scripts/restore-drill.sh                    # must print "Restore drill PASSED"
```

Run the drill again once a month. Results are kept in `deploy/restore-drill.log`.

## Daily checks (30 seconds)

- `curl http://127.0.0.1/api/health` → `"ok":true` and `"backupAgeHours"` under 26. It answers 503 (`"db":false`) within 2 seconds if the database is stuck or down.
- The cloud folder has yesterday's `jeepcity-….dump`.

## Recovery

**A service misbehaves:** `docker compose ps`, `docker compose logs --tail=100 api`, then `docker compose restart api`. The web container finds the restarted API by itself within a few seconds; there is no need to restart web.

**Never publish the API port (8787).** Only nginx may reach it: the API trusts the client address nginx sends, so a published API port would let anyone choose their own address (D-94).

**Restore last night's data on this server:**

```bash
./scripts/restore.sh                                              # lists backups
./scripts/restore.sh jeepcity-2026-11-01_0200.dump files-2026-11-01_0200.tar.gz
```

The script always makes a fresh backup first and asks you to type `RESTORE`.

**The server PC died — new PC:** do steps 1–5 on the new PC with the saved `.env`, then restore from the cloud:

```bash
docker compose run --rm --entrypoint rclone backup copy gdrive:jeepcity-backups /backups --max-age 3d
./scripts/restore.sh <the newest jeepcity-….dump> <the matching files-….tar.gz>
```

Give the new PC the same reserved IP and the shop PCs carry on as before. The tunnel follows the token.

**Updates:** `git pull && docker compose up -d --build` (migrations run on start). Make a backup first:
`docker compose exec backup backup.sh now`.
