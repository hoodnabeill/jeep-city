#!/bin/sh
# HTTPS on the shop network (S7a): a free Let's Encrypt certificate for LAN_HOSTNAME (e.g. lan.jeepcity-system.com,
# a DNS name that points at the server's LAN address). Let's Encrypt cannot reach a LAN address, so the proof is a TXT
# record in Cloudflare DNS (DNS-01), made with an API token that may only edit that one zone's DNS.
# Runs in the stock certbot/dns-cloudflare image. Gets the certificate once, then checks twice a day and renews it in
# its last 30 days. The web container notices a new certificate by itself (deploy/web/tls.sh); nothing else restarts.
# No token: logs one line and waits, so the rest of the stack runs as before (HTTP on the LAN, the tunnel outside).
set -u
# PID 1 in the container: stop at once on docker compose stop/down (a plain sleep would hold it for 10 s).
trap 'exit 0' TERM INT
nap() { sleep "$1" & wait $!; }

if [ -z "${CLOUDFLARE_DNS_API_TOKEN:-}" ] || [ -z "${LAN_HOSTNAME:-}" ]; then
  echo "certs: CLOUDFLARE_DNS_API_TOKEN or LAN_HOSTNAME is not set in deploy/.env: no certificate, HTTPS on the shop network stays off (HTTP only). See deploy/README.md."
  while :; do nap 86400; done
fi

# The token file stays inside this container (never in the certificate volume), readable by root only.
umask 077
creds=/tmp/cloudflare.ini
printf 'dns_cloudflare_api_token = %s\n' "$CLOUDFLARE_DNS_API_TOKEN" > "$creds"

# The Let's Encrypt contact, kept as one argument whatever it holds.
if [ -n "${ACME_EMAIL:-}" ]; then set -- --email "$ACME_EMAIL"; else set -- --register-unsafely-without-email; fi

while :; do
  # --keep-until-expiring: does nothing until the certificate is in its last 30 days. --cert-name keeps the files at
  # /etc/letsencrypt/live/$LAN_HOSTNAME/ where nginx reads them.
  if certbot certonly --non-interactive --agree-tos "$@" \
      --dns-cloudflare --dns-cloudflare-credentials "$creds" --dns-cloudflare-propagation-seconds 30 \
      --cert-name "$LAN_HOSTNAME" -d "$LAN_HOSTNAME" --keep-until-expiring; then
    echo "certs: certificate for $LAN_HOSTNAME is in place; next check in 12 hours."
    nap 43200
  else
    # Wrong token, Cloudflare or Let's Encrypt down... the old certificate (if any) keeps working; try again in 2 hours
    # (well inside Let's Encrypt's limit of 5 failed tries an hour).
    echo "certs: could not get a certificate for $LAN_HOSTNAME (see above). Trying again in 2 hours."
    nap 7200
  fi
done
