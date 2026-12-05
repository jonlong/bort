#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NODE_VERSION="$(tr -d '[:space:]' < "${SCRIPT_DIR}/.nvmrc")"
MODE="coordinator"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --worker)
      MODE="worker"
      shift
      ;;
    *)
      echo "Usage: setup.sh [--worker]" >&2
      exit 2
      ;;
  esac
done

if [ "$(id -u)" -ne 0 ]; then
  echo "setup.sh must be run as root" >&2
  exit 1
fi

ensure_apt_packages() {
  local missing=()
  for cmd_pkg in "$@"; do
    local cmd="${cmd_pkg%%:*}"
    local pkg="${cmd_pkg##*:}"
    if ! command -v "$cmd" >/dev/null 2>&1; then
      missing+=("$pkg")
    fi
  done
  if [ ! -e /etc/ssl/certs/ca-certificates.crt ]; then
    missing+=("ca-certificates")
  fi
  if [ "${#missing[@]}" -gt 0 ]; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    apt-get install -y -qq --no-install-recommends "${missing[@]}"
  fi
}

install_node() {
  local target_dir="/usr/local/lib/node/v${NODE_VERSION}"
  if [ -x /usr/local/bin/node ] && [ "$(/usr/local/bin/node --version)" = "v${NODE_VERSION}" ]; then
    echo "Node v${NODE_VERSION} already installed at /usr/local/bin/node"
    return
  fi

  local arch
  case "$(uname -m)" in
    x86_64) arch="x64" ;;
    aarch64|arm64) arch="arm64" ;;
    *)
      echo "Unsupported architecture: $(uname -m)" >&2
      exit 1
      ;;
  esac

  local tarball="node-v${NODE_VERSION}-linux-${arch}.tar.xz"
  local base_url="https://nodejs.org/dist/v${NODE_VERSION}"
  local tmpdir
  tmpdir="$(mktemp -d)"
  trap 'rm -rf "${tmpdir:-}"' RETURN

  echo "Installing Node v${NODE_VERSION} (${arch})..."
  curl -fsSL "${base_url}/${tarball}" -o "${tmpdir}/${tarball}"
  curl -fsSL "${base_url}/SHASUMS256.txt" -o "${tmpdir}/SHASUMS256.txt"

  (cd "${tmpdir}" && grep " ${tarball}$" SHASUMS256.txt | sha256sum -c -)

  rm -rf "${target_dir}"
  mkdir -p "${target_dir}"
  tar -xJf "${tmpdir}/${tarball}" --strip-components=1 -C "${target_dir}"

  for bin in node npm npx corepack; do
    if [ -e "${target_dir}/bin/${bin}" ]; then
      ln -sf "${target_dir}/bin/${bin}" "/usr/local/bin/${bin}"
    fi
  done

  echo "Installed Node $(/usr/local/bin/node --version)"
}

install_pi() {
  if [ ! -x /root/.pi/agent/bin/pi ] && ! command -v pi >/dev/null 2>&1; then
    echo "Installing Pi..."
    curl -fsSL https://pi.dev/install.sh | sh
  else
    echo "Pi already installed"
  fi

  if [ -x /root/.pi/agent/bin/pi ]; then
    ln -sf /root/.pi/agent/bin/pi /usr/local/bin/pi
    echo "Linked /usr/local/bin/pi"
  fi
}

install_bort() {
  echo "Building and linking bort..."
  (cd "${SCRIPT_DIR}" && npm ci --no-audit --no-fund && npm run build)
  ln -sf "${SCRIPT_DIR}/dist/cli.js" /usr/local/bin/bort
  echo "Linked /usr/local/bin/bort"
}

# Commands that arrive over SSH (how bort runs a task's tools here) do not inherit the VM's own environment, which
# carries the CA bundle paths and credential placeholders that make git, gh, curl, and npm work through the VM's
# network proxy. Login shells pick them up from PID 1 through this profile script.
install_worker_env() {
  cat > /etc/profile.d/bort-worker-env.sh <<'PROFILE'
# Installed by bort's setup.sh --worker. See the comment there.
if [ -r /proc/1/environ ]; then
  while IFS= read -r kv; do
    case "$kv" in
      GH_TOKEN=*|GITHUB_BASIC_AUTH=*|SSL_CERT_FILE=*|CURL_CA_BUNDLE=*|REQUESTS_CA_BUNDLE=*|GIT_SSL_CAINFO=*|NODE_EXTRA_CA_CERTS=*|DENO_CERT=*)
        export "$kv"
        ;;
    esac
  done <<VARS
$(tr '\0' '\n' < /proc/1/environ)
VARS
fi
PROFILE
  chmod 0644 /etc/profile.d/bort-worker-env.sh
  echo "Installed /etc/profile.d/bort-worker-env.sh"
}

configure_git() {
  if command -v git >/dev/null 2>&1; then
    git config --global user.name "bort-agent[bot]"
    git config --global user.email "362788619+bort-agent[bot]@users.noreply.github.com"
    echo "Configured git identity as bort-agent[bot]"
  fi
}

if [ "${MODE}" = "worker" ]; then
  ensure_apt_packages "curl:curl" "xz:xz-utils" "rg:ripgrep" "jq:jq"
  configure_git
  install_node
  install_worker_env
else
  ensure_apt_packages "curl:curl" "xz:xz-utils" "ssh:openssh-client"
  configure_git
  install_node
  install_pi
  install_bort
fi
