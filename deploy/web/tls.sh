#!/bin/sh
# HTTPS on the shop network (S7a). Runs at container start (nginx image: /docker-entrypoint.d/) before nginx.
# When the certificate for LAN_HOSTNAME is in /etc/letsencrypt (the certs service puts it there), nginx also listens
# on 443 with it, and plain http from a shop device no longer reaches the API (see nginx.conf). Without a certificate
# it writes an empty /etc/nginx/jc-tls.conf: HTTP only, exactly as before, with one clear log line.
# Then it keeps watching: the first certificate (which arrives after the stack starts) and every renewal are picked up
# by an nginx reload, never a restart. A setup nginx -t refuses is never loaded.
set -u
NAME="${LAN_HOSTNAME:-}"
INC=/etc/nginx/jc-tls.conf
LIVE="/etc/letsencrypt/live/$NAME"
EVERY="${TLS_CHECK_SECONDS:-300}"

log() { echo "jc-tls: $*"; }
# "off", or a fingerprint of the certificate files that changes when they are renewed.
state() {
  if [ -n "$NAME" ] && [ -s "$LIVE/fullchain.pem" ] && [ -s "$LIVE/privkey.pem" ]; then cat "$LIVE/fullchain.pem" "$LIVE/privkey.pem" | cksum; else echo off; fi
}
render() {
  if [ "$1" = off ]; then : > "$INC"; return; fi
  cat > "$INC" <<EOF
# Written by /docker-entrypoint.d/40-jc-tls.sh for $NAME. Do not edit.
listen 443 ssl;
ssl_certificate     $LIVE/fullchain.pem;
ssl_certificate_key $LIVE/privkey.pem;
ssl_protocols TLSv1.2 TLSv1.3;
ssl_session_cache shared:jc_tls:1m;
ssl_session_timeout 1d;
# Plain http from a shop device: pages move to the https name; the API refuses, so no password or login token crosses
# the Wi-Fi in the clear. 503 (not reached the API): old apps that still try http://<LAN IP> switch to their next
# address, the tunnel, at once.
if (\$jc_lan_http = page) { return 302 https://$NAME\$request_uri; }
if (\$jc_lan_http = api) { return 503 '{"error":{"code":"use_https","message":"افتح البرنامج من العنوان الآمن: https://$NAME"}}'; }
EOF
}

s=$(state)
render "$s"
if [ -z "$NAME" ]; then
  log "LAN_HOSTNAME is not set: HTTPS on the shop network is off (HTTP only)."
elif [ "$s" = off ]; then
  log "no certificate for $NAME yet: HTTPS on the shop network is off for now (HTTP only). It turns on by itself when the certs service gets one; see deploy/README.md."
else
  log "HTTPS on the shop network is on for $NAME."
fi
[ -n "$NAME" ] || exit 0

(
  while sleep "$EVERY"; do
    n=$(state)
    [ "$n" = "$s" ] && continue
    cp "$INC" "$INC.prev"
    render "$n"
    if nginx -t -q 2>/dev/null && nginx -s reload; then
      if [ "$n" = off ]; then log "certificate for $NAME is gone: HTTPS off (HTTP only)."; else log "certificate for $NAME loaded: HTTPS on."; fi
    else
      cp "$INC.prev" "$INC"
      log "nginx refused the certificate for $NAME; kept the previous setup."
    fi
    s=$n
  done
) &
