# bort machines

bort owns these VM definitions and guest boot behavior. Hosting, system services, secret storage/token refresh, and tailnet authorization belong to the host that runs them. They are not responsibilities of bort's conversation runtime.

| Definition | Purpose |
| --- | --- |
| `coordinator.smolfile` | Existing coordinator VM on hwat |
| `worker.smolfile` | Existing disposable execution worker on hwat |
| `mac-worker.smolfile` | Persistent development/deployment worker on a Mac |
| `boot.sh` | Coordinator/worker guest Tailscale and Rex startup |
| `create-mac-worker.sh` | Native local Mac create/start/readiness procedure |

## hwat-hosted machines

The coordinator and worker definitions are extracted from hwat's existing `agent.nix`, preserving resources, provisioning, network credential substitution, and guest startup. Their host supplies `TS_AUTHKEY`, `GH_TOKEN`, and `GITHUB_BASIC_AUTH` through native `machine create --secret-file NAME=/absolute/path` references, rather than embedding hwat's secret paths in these files. GitHub credential substitution and refresh remain host-owned; the GitHub App private key does not enter a guest.

hwat uses the normal `github:jonlong/bort` Nix input for its machine definitions, with no revision in the URL. Nix records the resolved source in `flake.lock`, like the other inputs; refresh that entry after machine definitions change. First provisioning intentionally clones current bort main and installs it; the application is not tied to the definition's revision. Restarting an existing machine does not fetch or upgrade bort because native init runs once. hwat owns its existing systemd units and reset/backup procedures; applying changed create-time definitions still requires explicit recreation. Merge the new machine files into bort main before first using these definitions, so the shared guest boot script is available.

## Mac-hosted worker

This is a persistent Linux development/deployment client hosted by your Mac, not a local copy of hwat. The Mac runs smolvm; project tools and files live inside the guest. hwat still builds and activates its own NixOS configuration remotely.

## Create it

On an Apple Silicon Mac, from the bort checkout:

```sh
brew install smol-machines/tap/smolvm jq
./machines/create-mac-worker.sh
smolvm machine shell --name bort-worker-mac
```

An optional first argument chooses another machine name. The script uses the local Smolfile as-is; there is no commit/push requirement or application revision parameter. First provisioning installs current bort main. The script refuses existing names rather than deleting, reconfiguring, or blindly retrying creation. After an interrupted first setup, inspect `smolvm machine logs --name bort-worker-mac` before deciding what to do.

`machines/mac-worker.smolfile` sets 4 CPUs, 4 GiB RAM, and persistent disk storage. Its native `init` installs development tools and bort's existing `setup.sh --worker` once. Nix and Tailscale daemons run on every boot. No nested virtualization, Docker daemon, Mac folder mounts, SSH-agent forwarding, or credentials are supplied. Direct private-network egress is blocked, as on the existing worker; tailnet access is through Tailscale in the guest.

## Enroll and authorize separately

```sh
smolvm machine exec --name bort-worker-mac -- \
  tailscale up --ssh --hostname=bort-worker-mac --advertise-tags=tag:bort-worker
```

Complete the interactive login and approve the tag/access in your tailnet. It must allow bort to SSH to this distinct worker and allow the development client to reach hwat as intended. This script does not mint auth keys, change tailnet rules, or replace the existing bort-worker identity.

Before using hwat's deployment commands, explicitly configure the needed GitHub, hwat SSH, and 1Password access **inside the VM** and clone the hwat repo there. No Mac credentials are copied automatically. The creation script does not change bort's production worker selection.

## Deployment commands are not ready yet

hwat's current `justfile` runs Nix through Docker with amd64 images and mounts SSH/1Password-derived material from the invoking machine. This guest has native Nix instead of Docker. Adapting those recipes to run inside this worker is separate work; creation alone does **not** make `just deploy` work here. The recipe names and remote `--build-host hwat` approach can remain, without booting hwat locally.

## Return later

```sh
smolvm machine stop --name bort-worker-mac
smolvm machine start --name bort-worker-mac
smolvm machine shell --name bort-worker-mac
```

The guest disk, packages, and Tailscale identity persist. Keep durable checkouts and credentials under `/root` or `/workspace`, not `/run` or `/tmp`. Never use `machine delete` unless you intend to discard the guest's work and identity.

## Basis and validation

Uses smolvm's native [persistent development machine pattern](https://github.com/smol-machines/smolvm/tree/main/docs/dev-env) and [Smolfile](https://github.com/smol-machines/smolvm/blob/main/docs/smolfile.md), and the existing hwat worker bootstrap in `configuration/modules/agent.nix` / bort's `setup.sh --worker`.

Worker-side checks passed for shell syntax, TOML parsing, fresh creation, existing-name refusal, failed/malformed machine listings, startup failure, unsupported host, and readiness timeout. These use a substitute smolvm CLI and do not boot a VM. Actual arm64 boot, first-start provisioning, and stop/start persistence still need verification on your Mac; a passing shell check is not VM acceptance.
