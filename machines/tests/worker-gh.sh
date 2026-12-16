#!/bin/sh
set -eu

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
worker_smolfile="$repo_root/machines/worker.smolfile"
wrapper_source="$repo_root/machines/worker-gh"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT HUP INT TERM

python3 - "$worker_smolfile" "$repo_root/machines/laptop.smolfile" "$tmp/startup-prefix" "$tmp" <<'PY'
import pathlib
import subprocess
import sys
import tomllib

worker_path = pathlib.Path(sys.argv[1])
laptop_path = pathlib.Path(sys.argv[2])
worker = tomllib.loads(worker_path.read_text())
laptop = tomllib.loads(laptop_path.read_text())

startup = worker["cmd"]
assert isinstance(startup, list) and len(startup) == 1
subprocess.run(["/bin/sh", "-n"], input=startup[0], text=True, check=True)

assert "install -m 0755 /root/bort/machines/worker-gh /usr/local/bin/gh" in worker["init"]
credentials = {item["name"]: item for item in worker["network"]["credentials"]}
assert credentials["github-api"] == {
    "name": "github-api",
    "environment_variable": "GH_TOKEN",
    "allowed_hosts": ["api.github.com"],
}
assert credentials["github-git"] == {
    "name": "github-git",
    "environment_variable": "GITHUB_BASIC_AUTH",
    "allowed_hosts": ["github.com"],
    "set_header": "authorization",
}
assert "credentials" not in laptop.get("network", {})

prefix, separator, _ = startup[0].partition("trap 'rm -f /run/ts-authkey' EXIT")
assert separator
root = sys.argv[4]
prefix = prefix.replace("/var/lib/tailscale", f"{root}/var/lib/tailscale")
prefix = prefix.replace("/run/tailscale", f"{root}/run/tailscale")
prefix = prefix.replace("/run/bort-worker", f"{root}/run/bort-worker")
pathlib.Path(sys.argv[3]).write_text(prefix)
PY

placeholder=SMOL_PLACEHOLDER_GITHUB_API_0123456789ABCDEF0123456789ABCDEF
GH_TOKEN="$placeholder" /bin/sh "$tmp/startup-prefix"
python3 - "$tmp/run/bort-worker" "$placeholder" <<'PY'
import pathlib
import stat
import sys

directory = pathlib.Path(sys.argv[1])
token = directory / "gh-token"
assert token.read_text() == sys.argv[2] + "\n"
assert stat.S_IMODE(directory.stat().st_mode) == 0o700
assert stat.S_IMODE(token.stat().st_mode) == 0o600
PY

set +e
GH_TOKEN=real-token /bin/sh "$tmp/startup-prefix" >"$tmp/startup-invalid.out" 2>"$tmp/startup-invalid.err"
status=$?
set -e
test "$status" -eq 1
grep -q 'credential placeholder is missing or invalid' "$tmp/startup-invalid.err"
test ! -e "$tmp/run/bort-worker/gh-token"

GH_TOKEN="$placeholder" /bin/sh "$tmp/startup-prefix"
mkdir -p "$tmp/usr/bin" "$tmp/capture"

cat > "$tmp/usr/bin/gh" <<'FAKE'
#!/bin/sh
: "${CAPTURE_DIR:?}"
if [ "${GH_TOKEN+x}" = x ]; then
  printf 'set:%s\n' "$GH_TOKEN" > "$CAPTURE_DIR/token"
else
  printf 'unset\n' > "$CAPTURE_DIR/token"
fi
: > "$CAPTURE_DIR/args"
for arg do
  printf '%s\n' "$arg" >> "$CAPTURE_DIR/args"
done
exit "${FAKE_EXIT:-0}"
FAKE
chmod 0755 "$tmp/usr/bin/gh"

python3 - "$wrapper_source" "$tmp/gh" "$tmp" <<'PY'
import pathlib
import sys

source = pathlib.Path(sys.argv[1]).read_text()
root = sys.argv[3]
source = source.replace("/run/bort-worker/gh-token", f"{root}/run/bort-worker/gh-token")
source = source.replace("/usr/bin/gh", f"{root}/usr/bin/gh")
pathlib.Path(sys.argv[2]).write_text(source)
PY
chmod 0755 "$tmp/gh"

rm -f "$tmp/capture/token" "$tmp/capture/args"
env -u GH_TOKEN CAPTURE_DIR="$tmp/capture" /bin/sh -c 'exec "$1" "arg one" --flag' sh "$tmp/gh"
test "$(cat "$tmp/capture/token")" = 'set:SMOL_PLACEHOLDER_GITHUB_API_0123456789ABCDEF0123456789ABCDEF'
printf 'arg one\n--flag\n' > "$tmp/expected-args"
cmp "$tmp/expected-args" "$tmp/capture/args"

rm -f "$tmp/capture/token"
env GH_TOKEN=caller-token CAPTURE_DIR="$tmp/capture" "$tmp/gh" auth status
test "$(cat "$tmp/capture/token")" = 'set:caller-token'

env GH_TOKEN= CAPTURE_DIR="$tmp/capture" "$tmp/gh" auth status
test "$(cat "$tmp/capture/token")" = 'set:'

set +e
env -u GH_TOKEN CAPTURE_DIR="$tmp/capture" FAKE_EXIT=23 "$tmp/gh" pr create >/dev/null 2>&1
status=$?
set -e
test "$status" -eq 23

printf '%s\n' 'not-a-placeholder' > "$tmp/run/bort-worker/gh-token"
rm -f "$tmp/capture/token"
set +e
env -u GH_TOKEN CAPTURE_DIR="$tmp/capture" "$tmp/gh" pr create >"$tmp/invalid.out" 2>"$tmp/invalid.err"
status=$?
set -e
test "$status" -eq 1
grep -q 'credential placeholder is invalid' "$tmp/invalid.err"
test ! -e "$tmp/capture/token"

rm -f "$tmp/run/bort-worker/gh-token" "$tmp/capture/token"
set +e
env -u GH_TOKEN CAPTURE_DIR="$tmp/capture" "$tmp/gh" pr create >"$tmp/missing.out" 2>"$tmp/missing.err"
status=$?
set -e
test "$status" -eq 1
grep -q 'credential placeholder is unavailable' "$tmp/missing.err"
test ! -e "$tmp/capture/token"

printf 'worker gh tests passed\n'
