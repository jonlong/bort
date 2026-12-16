# bort machines

bort owns these VM definitions and guest boot behavior. Hosts own service management, secret storage/token refresh, tailnet authorization, and machine recreation. None of that is part of bort's conversation runtime.

| Definition | Purpose |
| --- | --- |
| `coordinator.smolfile` | Coordinator with Tailscale and Rex |
| `worker.smolfile` | Disposable execution worker with Tailscale SSH (no Rex server) |
| `laptop.smolfile` | Persistent development worker hosted on a laptop |
| `create-laptop.sh` | Local laptop creation and readiness checks |

## Coordinator and worker

The host supplies `TS_AUTHKEY`, `GH_TOKEN`, and `GITHUB_BASIC_AUTH` through native `machine create --secret-file NAME=/absolute/path` references. Secret paths and token refresh stay host-owned. GitHub credentials use smolvm's network substitution; the GitHub App private key and installation token do not enter the guest.

`TS_AUTHKEY` is an explicit exception to credential substitution: Tailscale requires the enrollment key in the guest. Use single-use, short-lived, narrowly tagged keys (bounded by restrictive tailnet grants). Startup keeps the temporary key file owner-only, cleans it on enrollment failure, and prevents `tailscaled` from inheriting the key variable. Guest root can still read it during enrollment. GitHub credentials use the host proxy instead.

Smolvm supplies credential placeholders to its own `start`, `exec`, `run`, `shell`, and SSH execution environments, but an in-guest Tailscale SSH session is not one of those paths. On `bort-worker`, startup therefore copies only the validated `GH_TOKEN` placeholder to a root-only file under `/run`; `/usr/local/bin/gh` restores it when an SSH command has no `GH_TOKEN`, then executes the packaged `/usr/bin/gh`. An explicitly supplied `GH_TOKEN` wins. The runtime file is non-persistent and contains no real credential. `GITHUB_BASIC_AUTH` remains limited to smolvm's separate `github.com` Git proxy path and is not exposed by the wrapper.

The GitHub credential is an App installation token. Repository-scoped operations allowed by the installation, including `gh pr create -R jonlong/<repo>` and `gh issue create -R jonlong/<repo>`, are supported. User-oriented operations such as `gh repo list` or direct `GET /user` calls are not: GitHub returns `403` for installation tokens, which does not indicate a worker authentication failure.

First provisioning clones and builds current bort main inside the VM (so npm dependencies only run in the sandbox). Restarting an existing machine does not fetch or upgrade bort because native `init` runs once; `tailscaled` reuses `/var/lib/tailscale/tailscaled.state` and skips `tailscale up` so a consumed single-use auth key is never reused. `block_private = true` keeps both guests off the host's LAN and private addresses. Changed create-time definitions require explicit recreation; protect coordinator state before replacing its VM.

Each Smolfile contains its own every-boot startup command; there is no shared role script. Choose a guest subnet that does not overlap Tailscale's CGNAT address space.

### Coordinator service lifetime

The coordinator starts Supervisor as its foreground workload after network enrollment. Supervisor starts Rex and `bort serve` without requiring an attached client and restarts either if it exits. During shutdown it stops bort before Rex, allowing up to 30 seconds for the harness to close; the machine allows 45 seconds overall.

`BORT_SERVICE_CONTROLLER` names the machine-owned lifecycle adapter. In this installation, `bort`, `bort stop`, and `bort restart` use that controller rather than spawning a detached daemon alongside the supervised one. A second `bort serve` for the same state directory refuses to start while one is answering. Standalone installs without the controller retain on-demand startup. The controller does not change models, task behavior, or database format.

Daemon output remains in `/var/lib/bort/bort.log`; supervisor diagnostics are in `/var/lib/bort/supervisor.log`. Existing VMs do not acquire this behavior merely by pulling the repo: the definition and its first-start provisioning must be applied through a state-preserving recreation. See [0011](../docs/architecture/0011-supervised-coordinator.md).

## Laptop

The Mac hosts a persistent Linux worker. Project files and tools live inside the guest, not in mounted Mac folders.

On an Apple Silicon Mac:

```sh
brew install smol-machines/tap/smolvm jq
./machines/create-laptop.sh
smolvm machine shell --name bort-laptop
```

An optional first argument chooses another machine name. The script uses the local Smolfile as-is, with no commit/push requirement or application revision parameter. It refuses existing names rather than deleting or reconfiguring them. After interrupted setup, inspect `smolvm machine logs --name bort-laptop` before deciding what to do.

The laptop definition sets 4 CPUs, 4 GiB RAM, and persistent disk storage. First-start provisioning installs development tools and runs `setup.sh --worker`. Nix, Tailscale, and Rex (`tailnet://:7297`) run on every boot. No nested virtualization, Docker daemon, Mac mounts, forwarded SSH agent, or credentials are supplied. Direct private-network egress is blocked; tailnet access uses Tailscale inside the guest.

### Authorize separately

```sh
smolvm machine exec -it --name bort-laptop -- \
  tailscale up --ssh --hostname=bort-laptop --advertise-tags=tag:bort-laptop
```

Complete login and authorize the required tag and SSH access in your tailnet. The script does not mint auth keys, modify tailnet rules, replace another worker's identity, or change bort's worker selection.

Configure project access and any required credentials explicitly inside the guest. No Mac credentials are copied automatically. Project-specific deployment commands may need adaptation to the guest's native Linux tools; provisioning this worker does not configure those workflows.

### Return later

```sh
smolvm machine stop --name bort-laptop
smolvm machine start --name bort-laptop
smolvm machine shell --name bort-laptop
```

Disk contents and Tailscale identity persist. Keep durable files under `/root` or `/workspace`, not `/run` or `/tmp`. `machine delete` discards the guest's work and identity.

## Validation

Uses smolvm's native [persistent development machine pattern](https://github.com/smol-machines/smolvm/tree/main/docs/dev-env) and [Smolfile](https://github.com/smol-machines/smolvm/blob/main/docs/smolfile.md).

Run `./machines/tests/worker-gh.sh` to parse the worker Smolfile, check startup shell syntax and credential host boundaries, and exercise the `gh` wrapper with a fake `/usr/bin/gh`. These checks do not boot a VM. Actual arm64 first-start provisioning and stop/start persistence still need verification on a Mac.
