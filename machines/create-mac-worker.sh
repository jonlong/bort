#!/usr/bin/env bash
# Create and boot a new local Mac worker. Never deletes/reconfigures an existing VM.
set -euo pipefail

if [[ $# -gt 1 || ${1:-} == --help || ${1:-} == -h ]]; then
  echo "Usage: $0 [name]"
  echo "Default: bort-worker-mac. Requires native Apple Silicon macOS, smolvm, and jq."
  [[ $# -le 1 ]] && exit 0 || exit 2
fi

if [[ $(uname -s) != Darwin || $(uname -m) != arm64 ]]; then
  echo "Run this in a native arm64 shell on an Apple Silicon Mac." >&2
  exit 1
fi
for tool in smolvm jq git; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "Missing $tool. smolvm/jq: brew install smol-machines/tap/smolvm jq; Git: install Apple's command line tools." >&2
    exit 1
  fi
done

name=${1:-bort-worker-mac}
if [[ ! $name =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]*$ ]]; then
  echo "Use a machine name containing only letters, digits, underscores, or hyphens." >&2
  exit 2
fi
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
smolfile="$here/mac-worker.smolfile"
repo=$(git -C "$here" rev-parse --show-toplevel)
revision=$(git -C "$repo" rev-parse HEAD)
if [[ ! $revision =~ ^[0-9a-f]{40}$ ]] || ! git -C "$repo" diff --quiet HEAD -- machines; then
  echo "Use committed machine definitions; commit and push machines/ changes before creating a VM." >&2
  exit 1
fi

# A failed listing is not evidence that a name is free.
machines=$(smolvm machine ls --json)
if ! printf '%s\n' "$machines" | jq -e 'type == "array" and all(.[]; (.name | type) == "string")' >/dev/null; then
  echo "Could not read smolvm's machine list; refusing to create a VM." >&2
  exit 1
fi
if printf '%s\n' "$machines" | jq -e --arg name "$name" 'any(.[]; .name == $name)' >/dev/null; then
  echo "Machine '$name' already exists; it has not been changed." >&2
  echo "To start it: smolvm machine start --name $name" >&2
  echo "To inspect it: smolvm machine logs --name $name" >&2
  exit 1
fi

# Tailscale uses CGNAT addresses; avoid smolvm's default guest-subnet overlap.
smolvm machine create --name "$name" --guest-subnet 10.201.0.0/30 --smolfile "$smolfile" --env "BORT_SOURCE_REV=$revision"
smolvm machine start --name "$name"

# start can return before the workload is ready. Require a value from the guest.
ready=false
probe="test -S /run/tailscale/tailscaled.sock && command -v node >/dev/null && command -v nix >/dev/null && command -v just >/dev/null && test \"\$(git -C /root/bort rev-parse HEAD)\" = '$revision' && printf BORT_MAC_WORKER_READY"
for ((attempt = 0; attempt < 120; attempt++)); do
  if result=$(smolvm machine exec --name "$name" -- sh -c "$probe" 2>&1) && [[ ${result//$'\r'/} == BORT_MAC_WORKER_READY ]]; then
    ready=true
    break
  fi
  sleep 1
done
if [[ $ready != true ]]; then
  echo "Worker did not become ready. VM retained; inspect: smolvm machine logs --name $name" >&2
  exit 1
fi

printf '\nWorker %s is ready at bort revision %s. No credentials or host folders were imported.\n' "$name" "$revision"
printf 'Open a shell: smolvm machine shell --name %s\n' "$name"
printf 'Enroll explicitly: smolvm machine exec --name %s -- tailscale up --ssh --hostname=%s --advertise-tags=tag:bort-worker\n' "$name" "$name"
printf 'See machines/README.md for the remaining setup and deployment limitations.\n'
