# Laptop development machine

On an Apple Silicon Mac:

```sh
brew install smol-machines/tap/smolvm jq
./machines/create-laptop.sh
smolvm machine shell --name bort-laptop
```

Pass a machine name to `create-laptop.sh` to override `bort-laptop`. The script
refuses to modify an existing machine. After an interrupted creation, inspect
`smolvm machine logs --name bort-laptop`.

Enroll Tailscale separately:

```sh
smolvm machine exec -it --name bort-laptop -- \
  tailscale up --ssh --hostname=bort-laptop --advertise-tags=tag:bort-laptop
```

No host folders or credentials are imported. Configure project access inside
the VM.

The machine is persistent:

```sh
smolvm machine stop --name bort-laptop
smolvm machine start --name bort-laptop
smolvm machine shell --name bort-laptop
```

`machine delete` discards its files and Tailscale identity.
