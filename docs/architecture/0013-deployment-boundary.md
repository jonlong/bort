# 0013: Deployment boundary

## Decision

The infrastructure host owns machine declarations, resources, lifecycle,
network identity, credential delivery, and state handoff. Bort owns deploying a
coordinator or worker role into a prepared Linux system and the application
behavior installed with that role.

The deployment interfaces are:

```text
./deployment/install --role coordinator|worker --source-commit <sha>
./deployment/coordinator/update --source-commit <sha>
bort-coordinator
/var/lib/bort-install/receipt.json
```

The installer verifies the exact checkout, installs the selected role, and
writes the receipt. A coordinator installation includes its foreground process
entry point and supervision configuration. A worker installation has no Bort
runtime process; it installs the GitHub credential adapter used by commands on
the worker. The infrastructure host supplies that adapter an opaque credential
file and retains ownership of the worker's network process.

The coordinator updater applies a checkout already selected and staged by the
infrastructure host. It builds before changing the active installation, switches
all installed Bort files through `/opt/bort/current`, restarts only the Bort
Supervisor program, checks that program is running, and then replaces the same
receipt atomically. A build failure leaves the running release and receipt
unchanged. A failed restart switches back to the preceding release. Applying a
previous exact commit through this interface is rollback; there is no separate
rollback system.

## Source policy

Source selection belongs to the infrastructure host. For both installation and
routine update, hwat resolves current `bort/main` once to a full commit (or
accepts a previously recorded full commit), stages only that checkout, invokes
the matching Bort-owned interface, and records the resulting guest receipt.
Moving a branch never changes a running guest by itself.

Routine coordinator changes update the existing guest in place. The smolvm,
Tailscale identity, `/var/lib/bort` state, credentials, MCP configuration, and
conversations are outside the update operation. VM recreation remains reserved
for changes to the machine declaration or foundational bootstrap/runtime that
cannot be applied by the checkout updater. Worker updates remain deliberately
out of scope until they are needed.

## Change handling

The installation receipt records the exact source commit. hwat retains the same
receipt as current and per-commit host-side history. Breaking deployment
contract changes use ordered Bort and infrastructure-host changes; there is one
caller, so no compatibility-version layer is maintained. A retained commit
provides the rollback target.

Coordinator and worker Smolfiles do not live in Bort. hwat's existing lock still
contains its previously selected definitions until hwat merges its own
replacements, so the ordered two-PR migration needs no duplicate files in
current Bort main. The laptop Smolfile remains because Bort itself defines that
local development machine.

`bort backup` also carries `mcp.json` when present. The infrastructure host
continues to treat the archive as opaque, while a recreated coordinator retains
all current application configuration needed at startup.

## Effect on 0011

0011 placed Supervisor configuration in the coordinator Smolfile. Process
supervision remains coordinator behavior, but is now installed by the deployment
module and started through `bort-coordinator`; the infrastructure host only
starts that entry point and manages the surrounding machine.
