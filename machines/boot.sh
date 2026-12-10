#!/bin/sh
# Guest boot behavior shared by the coordinator and hwat-hosted worker.
set -e
case "${1:-}" in
  coordinator) hostname=bort; tag=tag:bort; serve=true ;;
  worker) hostname=bort-worker; tag=tag:bort-worker; serve=false ;;
  *) echo "Usage: boot.sh coordinator|worker" >&2; exit 2 ;;
esac

mkdir -p /var/lib/tailscale /run/tailscale /run/rex
tailscaled --state=/var/lib/tailscale/tailscaled.state --socket=/run/tailscale/tailscaled.sock &
until [ -S /run/tailscale/tailscaled.sock ]; do sleep 0.2; done
if ! tailscale status >/dev/null 2>&1; then
  (umask 077 && printf '%s' "$TS_AUTHKEY" > /run/ts-authkey)
  tailscale up --auth-key=file:/run/ts-authkey --hostname="$hostname" --advertise-tags="$tag"
  rm -f /run/ts-authkey
fi
unset TS_AUTHKEY

if [ "$serve" = true ]; then
  tailscale serve --bg --https=443 unix:/run/rex/serve.sock
  exec /usr/local/bin/rex server run --state-dir /var/lib/rex --tailscaled-socket /run/tailscale/tailscaled.sock --tailnet-allow-identified --extra-listen tailnet-serve:///run/rex/serve.sock
else
  exec /usr/local/bin/rex server run --state-dir /var/lib/rex --tailscaled-socket /run/tailscale/tailscaled.sock --tailnet-allow-identified --extra-listen tailnet://:7297
fi
