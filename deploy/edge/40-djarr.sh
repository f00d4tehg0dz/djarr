#!/bin/sh
# Pick the edge configuration: plain HTTP, or HTTPS once a certificate for
# DJARR_DOMAIN exists. Until then (first start), serve HTTP so certbot can
# answer the ACME challenge; a watcher switches to HTTPS and reloads nginx
# when the certificate appears or is renewed.
set -eu

# Docker's DNS, so upstream addresses follow containers that restart. IPv4
# only: Icecast doesn't listen on IPv6.
ns=$(awk '/^nameserver/ { print $2; exit }' /etc/resolv.conf)
case "${ns:-}" in *:*) ns="[$ns]" ;; esac
echo "resolver ${ns:-127.0.0.11} valid=10s ipv6=off;" > /etc/nginx/conf.d/00-resolver.conf

render() {
  if [ -n "${DJARR_DOMAIN:-}" ] && [ -f "/etc/letsencrypt/live/${DJARR_DOMAIN}/fullchain.pem" ]; then
    envsubst '${DJARR_DOMAIN}' < /etc/nginx/djarr/https.conf.template > /etc/nginx/conf.d/default.conf
    echo "djarr edge: HTTPS for ${DJARR_DOMAIN}"
  else
    cp /etc/nginx/djarr/http.conf /etc/nginx/conf.d/default.conf
    echo "djarr edge: HTTP${DJARR_DOMAIN:+ (waiting for a certificate for $DJARR_DOMAIN)}"
  fi
}

render

if [ -n "${DJARR_DOMAIN:-}" ]; then
  (
    last=""
    while sleep 60; do
      cert="/etc/letsencrypt/live/${DJARR_DOMAIN}/fullchain.pem"
      now=$( [ -f "$cert" ] && stat -c %Y "$cert" || echo none )
      if [ "$now" != "$last" ]; then
        last="$now"
        render && nginx -s reload 2>/dev/null || true
      fi
    done
  ) &
fi
