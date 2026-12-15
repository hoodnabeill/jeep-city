#!/bin/sh
# HTTPS on the shop network (S7a). Runs at container start (nginx image: /docker-entrypoint.d/) before nginx.
# When the certificate for LAN_HOSTNAME is in /etc/letsencrypt (the certs service puts it there), nginx also listens
# on 443 with it, and plain http from a shop device no longer reaches the API (see nginx.conf). Without a certificate
# it writes an empty /etc/nginx/jc-tls.conf: HTTP only, exactly as before, with one clear log line.
# Then it keeps watching: the first certificate (which arrives after the stack starts) and every renewal are picked up
# by an nginx reload, never a restart. A setup nginx -t refuses is never loaded, at start or later: a broken or
# mismatched certificate (power cut or full disk during a renewal) means HTTP only and one log line, never a web
# container that cannot start (it carries the shop network and the tunnel).
set -u
NAME="${LAN_HOSTNAME:-}"
INC=/etc/nginx/jc-tls.conf
LIVE="/etc/letsencrypt/live/$NAME"
EVERY="${TLS_CHECK_SECONDS:-300}"

log() { echo "jc-tls: $*"; }
# Plain http from a shop device is refused only when this container sits on Docker's usual 172.16.0.0/12 network, the
# range nginx.conf trusts as "inside" (the tunnel's cloudflared, the health checks). On any other network the tunnel
# would look like a shop device and be refused too, so then https is served but plain http stays allowed.
on_docker_range() {
  for a in $(ip -4 -o addr show scope global 2>/dev/null | awk '{ split($4, p, "/"); print p[1] }'); do
    case "$a" in 172.*) o=${a#172.}; o=${o%%.*}; [ "$o" -ge 16 ] && [ "$o" -le 31 ] && return 0 ;; esac
  done
  return 1
}
REFUSE=1
on_docker_range || REFUSE=0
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
EOF
  [ "$REFUSE" = 1 ] || return 0
  cat >> "$INC" <<EOF
# Plain http from a shop device: pages move to the https name; the API refuses, so no password or login token crosses
# the Wi-Fi in the clear. 503 (not reached the API): old apps that still try http://<LAN IP> switch to their next
# address, the tunnel, at once.
if (\$jc_lan_http = page) { return 302 https://$NAME\$request_uri; }
if (\$jc_lan_http = api) { return 503 '{"error":{"code":"use_https","message":"افتح البرنامج من العنوان الآمن: https://$NAME"}}'; }
EOF
}
# Succeeds, printing nginx's first [emerg] line, when nginx -t refuses the current setup.
refused() { out=$(nginx -t 2>&1) && return 1; echo "$out" | grep -m1 emerg; return 0; }

s=$(state)
render "$s"
if [ -z "$NAME" ]; then
  log "LAN_HOSTNAME is not set: HTTPS on the shop network is off (HTTP only)."
elif [ "$s" = off ]; then
  log "no certificate for $NAME yet: HTTPS on the shop network is off for now (HTTP only). It turns on by itself when the certs service gets one; see deploy/README.md."
elif why=$(refused); then
  # Never start nginx on a setup it refuses: HTTP only now; the watcher below tries again when the files change.
  : > "$INC"
  log "nginx refused the certificate for $NAME, so HTTPS on the shop network is off for now (HTTP only): $why"
else
  log "HTTPS on the shop network is on for $NAME."
  [ "$REFUSE" = 1 ] || log "this container is not on Docker's 172.16.0.0/12 network, so plain http from shop devices is still allowed (the tunnel could not be told apart from them)."
fi
[ -n "$NAME" ] || exit 0

(
  while sleep "$EVERY"; do
    n=$(state)
    [ "$n" = "$s" ] && continue
    cp "$INC" "$INC.prev"
    render "$n"
    if why=$(refused); then
      cp "$INC.prev" "$INC"
      log "nginx refused the certificate for $NAME; kept the previous setup: $why"
    elif nginx -s reload; then
      if [ "$n" = off ]; then log "certificate for $NAME is gone: HTTPS off (HTTP only)."; else log "certificate for $NAME loaded: HTTPS on."; fi
    else
      cp "$INC.prev" "$INC"
      log "nginx could not reload for the certificate of $NAME; kept the previous setup."
    fi
    s=$n
  done
) &
exit 0
