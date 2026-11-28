# bort

`bort` is a personal agent system built on [Pi Durable](https://www.npmjs.com/package/@earendil-works/pi-durable), starting with an always-on coordinator that owns the main conversation and accepts attached clients over a local Unix socket.

## VM bootstrap (`setup.sh`)

`setup.sh` is an idempotent root bootstrap script for a fresh Debian stable-slim VM:

1. Ensures `curl`, `ca-certificates`, and `xz-utils` are present.
2. Installs the pinned Node.js version from `.nvmrc` (`22.23.5`, satisfying both Pi and Pi Durable's `>=22.19.0` requirement) into `/usr/local/lib/node/` with SHA-256 verification and symlinks `node`, `npm`, `npx`, and `corepack` into `/usr/local/bin`.
3. Installs Pi via the official installer (`https://pi.dev/install.sh`).
