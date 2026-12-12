# bort machines

bort owns these VM definitions and guest boot behavior. Hosts own service management, secret storage/token refresh, tailnet authorization, and machine recreation. None of that is part of bort's conversation runtime.

| Definition | Purpose |
| --- | --- |
| `coordinator.smolfile` | Coordinator with Tailscale and Rex |
| `worker.smolfile` | Disposable execution worker with Tailscale SSH (no Rex server) |
| `laptop.smolfile` | Persistent development worker hosted on a laptop |
| `create-laptop.sh` | Local laptop creation and readiness checks |

## Coordinator and worker

The host supplies `TS_AUTHKEY`, `GH_TOKEN`, and `GITHUB_BASIC_AUTH` through native `machine create --secret-file NAME=/absolute/path` references. Secret paths and token refresh stay host-owned. GitHub credentials use smolvm's network substitution; the GitHub App private key does not enter the guest.

Enable **Device approval** in the Tailscale admin console and supply enrollment keys **without preapproval**. Verify and approve each newly created device there before it can exchange tailnet traffic. A matching hostname/tag alone is not proof of identity. Existing approved devices remain approved; this is an enrollment gate, not a restriction on traffic after approval.

`TS_AUTHKEY` is an explicit exception to credential substitution: Tailscale requires the enrollment key in the guest. Use single-use, short-lived, narrowly tagged keys. Startup keeps the temporary key file owner-only, cleans it on enrollment failure, and prevents `tailscaled` from inheriting the key variable. Guest root can still read it during enrollment. GitHub credentials use the host proxy instead.

First provisioning installs current bort main. Restarting an existing machine does not fetch or upgrade bort because native `init` runs once. Changed create-time definitions require explicit recreation; protect coordinator state before replacing its VM.

Each Smolfile contains its own every-boot startup command; there is no shared role script. Choose a guest subnet that does not overlap Tailscale's CGNAT address space.

## Laptop

The Mac hosts a persistent Linux worker. Project files and tools live inside the guest, not in mounted Mac folders.

On an Apple Silicon Mac:

```sh
brew install smol-machines/tap/smolvm jq
./machines/create-laptop.sh
smolvm machine shell --name laptop
```

An optional first argument chooses another machine name. The script uses the local Smolfile as-is, with no commit/push requirement or application revision parameter. It refuses existing names rather than deleting or reconfiguring them. After interrupted setup, inspect `smolvm machine logs --name laptop` before deciding what to do.

The laptop definition sets 4 CPUs, 4 GiB RAM, and persistent disk storage. First-start provisioning installs development tools and runs `setup.sh --worker`. Nix and Tailscale daemons run on every boot. No nested virtualization, Docker daemon, Mac mounts, forwarded SSH agent, or credentials are supplied. Direct private-network egress is blocked; tailnet access uses Tailscale inside the guest.

### Authorize separately

```sh
smolvm machine exec --name laptop -- \
  tailscale up --ssh --hostname=laptop --advertise-tags=tag:bort-worker
```

Complete login, verify and approve the device in the admin console, and authorize the required tag and SSH access in your tailnet. The script does not mint auth keys, modify tailnet rules, replace another worker's identity, or change bort's worker selection.

Configure project access and any required credentials explicitly inside the guest. No Mac credentials are copied automatically. Project-specific deployment commands may need adaptation to the guest's native Linux tools; provisioning this worker does not configure those workflows.

### Return later

```sh
smolvm machine stop --name laptop
smolvm machine start --name laptop
smolvm machine shell --name laptop
```

Disk contents and Tailscale identity persist. Keep durable files under `/root` or `/workspace`, not `/run` or `/tmp`. `machine delete` discards the guest's work and identity.

## Validation

Uses smolvm's native [persistent development machine pattern](https://github.com/smol-machines/smolvm/tree/main/docs/dev-env) and [Smolfile](https://github.com/smol-machines/smolvm/blob/main/docs/smolfile.md).

Shell syntax, TOML parsing, and simulated creation/failure checks passed away from the Mac. Those checks do not boot a VM. Actual arm64 first-start provisioning and stop/start persistence still need verification on a Mac.
