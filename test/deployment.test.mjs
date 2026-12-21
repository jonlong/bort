import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { Installation, atomicJson, execute, installationPaths } from "../dist/deployment/installation.js";
import { lastUpdate, requestUpdate, runUpdate } from "../dist/deployment/update.js";

const exec = promisify(execFile);
const git = async (cwd, ...args) => (await exec("git", args, { cwd })).stdout.trim();
const repository = resolve(".");

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "bort-update-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = installationPaths(root);
  const origin = join(root, "origin");
  const bootstrap = join(root, "bootstrap");
  await mkdir(origin);
  await git(origin, "init", "-b", "main");
  await git(origin, "config", "user.name", "Update test");
  await git(origin, "config", "user.email", "update@example.invalid");
  const put = async (path, content) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  };
  for (const [name, content] of Object.entries({
    ".nvmrc": process.version.slice(1), ".gitignore": "dist/\nnode_modules/\n",
    "package.json": '{"type":"module"}', "src/app.ts": "old", "AGENTS.md": "old steering",
    "setup.sh": "fixture setup", "deployment/install": "fixture install",
    "deployment/coordinator/service": "fixture service", "src/deployment/cli.ts": "fixture controller",
  })) await put(join(origin, name), content);
  await git(origin, "add", ".");
  await git(origin, "commit", "-qm", "initial");
  const initialCommit = await git(origin, "rev-parse", "HEAD");
  await git(root, "clone", origin, bootstrap);
  for (const dir of [paths.state, dirname(paths.application), paths.conversationState]) await mkdir(dir, { recursive: true });
  await writeFile(join(paths.state, "role"), "coordinator\n");
  await symlink(bootstrap, paths.application);
  await symlink(bootstrap, paths.administration);
  await atomicJson(paths.receipt, { role: "coordinator", sourceCommit: initialCommit, sourceDirectory: bootstrap,
    deploymentCommit: initialCommit, installedAt: "before" });
  await writeFile(join(paths.conversationState, "sentinel"), "conversation, credentials, settings stay here");
  const calls = [];
  const fault = { build: false, backup: false, candidate: false, recovery: false, stop: false };
  const run = async (command, args, options = {}) => {
    calls.push({ command, args, options });
    if (command === "npm") {
      if (fault.build) throw new Error("test build failure");
      return "";
    }
    if (command === "supervisorctl") {
      if (fault.stop && args.includes("stop")) throw new Error("test stop failure");
      return "bort RUNNING pid 123";
    }
    if (command === process.execPath) {
      if (args.includes("backup")) {
        if (fault.backup) throw new Error("test backup failure");
        assert.equal(args[0], join(paths.administration, "dist/cli.js"));
        assert.equal(options.env.BORT_STATE_DIR, paths.conversationState);
        await writeFile(options.stdoutFile, "fixture state archive");
      } else if (args[0].endsWith("/probe.js")) {
        const original = await realpath(paths.application) === bootstrap;
        if (original ? fault.recovery : fault.candidate) throw new Error("test missing snapshot");
      }
      return "";
    }
    return (await exec(command, args, options)).stdout.trim();
  };
  const installation = new Installation(paths, run);
  const ready = installation.ready.bind(installation);
  installation.ready = () => ready(20);
  const advance = async (name = "src/app.ts", content = "new") => {
    await put(join(origin, name), content);
    await git(origin, "add", ".");
    await git(origin, "commit", "-qm", `change ${name}`);
    return git(origin, "rev-parse", "HEAD");
  };
  return { root, paths, origin, bootstrap, initialCommit, advance, installation, calls, fault };
}

async function apply(f, action = "update") {
  const update = await requestUpdate(f.installation, action);
  await runUpdate(f.installation, update);
  return update;
}

function serviceCalls(f) { return f.calls.filter(c => c.command === "supervisorctl"); }

test("exact release, backup, readiness, retained administration, and explicit rollback", async t => {
  const f = await fixture(t);
  const latest = await f.advance();
  const update = await apply(f);
  const receipt = await f.installation.receipt();
  assert.equal(receipt.sourceCommit, latest);
  assert.equal(receipt.deploymentCommit, f.initialCommit);
  assert.equal(await realpath(f.paths.application), update.to.directory);
  assert.equal(await realpath(f.paths.administration), f.bootstrap);
  assert.equal(await readFile(join(f.paths.conversationState, "sentinel"), "utf8"), "conversation, credentials, settings stay here");
  assert.equal(await readFile(join(f.paths.state, "backups", `${update.id}.tar`), "utf8"), "fixture state archive");
  assert.equal((await lastUpdate(f.installation)).phase, "succeeded");
  assert.deepEqual(serviceCalls(f).map(c => c.args[2]), ["stop", "start", "status"]);
  // Main moving after this request does not affect its recorded release or rollback target.
  await f.advance("src/app.ts", "even newer");
  await apply(f, "rollback");
  assert.equal((await f.installation.receipt()).sourceCommit, f.initialCommit);
  assert.equal(await realpath(f.paths.application), f.bootstrap);
});

test("already current does not build, back up, or restart", async t => {
  const f = await fixture(t);
  const update = await apply(f);
  assert.match(update.message, /Already/);
  assert.equal(serviceCalls(f).length, 0);
  assert.equal(f.calls.some(c => c.command === "npm"), false);
});

for (const failure of ["build", "backup"]) test(`${failure} failure leaves active code and receipt untouched`, async t => {
  const f = await fixture(t);
  await f.advance();
  const before = await readFile(f.paths.receipt, "utf8");
  f.fault[failure] = true;
  await assert.rejects(apply(f), new RegExp(failure));
  assert.equal(await readFile(f.paths.receipt, "utf8"), before);
  assert.equal(await realpath(f.paths.application), f.bootstrap);
  assert.equal(serviceCalls(f).length, 0);
  assert.equal((await lastUpdate(f.installation)).phase, "failed");
});

for (const name of [".nvmrc", "setup.sh", "deployment/install", "deployment/coordinator/service", "src/deployment/cli.ts"]) {
  test(`changed installed requirement ${name} refuses application-only update`, async t => {
    const f = await fixture(t);
    await f.advance(name, "changed requirement");
    await assert.rejects(apply(f), /hwat/);
    assert.equal(serviceCalls(f).length, 0);
    assert.equal(await realpath(f.paths.application), f.bootstrap);
  });
}

test("an unready candidate restores the prior pointer and receipt and verifies recovery", async t => {
  const f = await fixture(t);
  await f.advance();
  f.fault.candidate = true;
  const before = await readFile(f.paths.receipt, "utf8");
  await assert.rejects(apply(f), /Previous release restored/);
  assert.equal(await readFile(f.paths.receipt, "utf8"), before);
  assert.equal(await realpath(f.paths.application), f.bootstrap);
  assert.equal((await lastUpdate(f.installation)).phase, "failed");
  assert.equal(serviceCalls(f).filter(c => c.args.includes("start")).length, 2);
});

test("failed recovery is not success and blocks another normal update", async t => {
  const f = await fixture(t);
  await f.advance();
  f.fault.candidate = f.fault.recovery = true;
  await assert.rejects(apply(f), /Recovery also failed/);
  assert.equal((await lastUpdate(f.installation)).phase, "recovery-failed");
  await assert.rejects(requestUpdate(f.installation, "update"), /needs recovery/);
  f.fault.candidate = f.fault.recovery = false;
  await apply(f, "rollback");
  assert.equal((await lastUpdate(f.installation)).phase, "succeeded");
});

test("interrupted activation recovers the last confirmed release, not the selected candidate", async t => {
  const f = await fixture(t);
  await f.advance();
  const intent = await requestUpdate(f.installation, "update");
  intent.to = await f.installation.prepare(intent.id, intent.from);
  intent.phase = "activating";
  await atomicJson(f.paths.operation, intent);
  await f.installation.select(intent.to); // crash before receipt commit
  await assert.rejects(requestUpdate(f.installation, "update"), /needs recovery/);
  const recovery = await apply(f, "rollback");
  assert.equal(recovery.to.directory, f.bootstrap);
  assert.equal(await realpath(f.paths.application), f.bootstrap);
});

test("pointer ahead of receipt remains recoverable without an intent record", async t => {
  const f = await fixture(t);
  await f.advance();
  const intent = await requestUpdate(f.installation, "update");
  const candidate = await f.installation.prepare(intent.id, intent.from);
  await f.installation.select(candidate);
  await rm(f.paths.operation);
  await assert.rejects(requestUpdate(f.installation, "update"), /needs recovery/);
  await apply(f, "rollback");
  assert.equal(await realpath(f.paths.application), f.bootstrap);
});

test("explicit rollback works when the active application has been lost", async t => {
  const f = await fixture(t);
  await f.advance();
  const update = await apply(f);
  await rm(update.to.directory, { recursive: true });
  await apply(f, "rollback");
  assert.equal(await realpath(f.paths.application), f.bootstrap);
});

test("receipt write failure restores the original receipt and application", async t => {
  const f = await fixture(t);
  await f.advance();
  const before = await readFile(f.paths.receipt, "utf8");
  f.installation.record = async () => { throw new Error("fixture receipt write failure"); };
  await assert.rejects(apply(f), /receipt write failure.*Previous release restored/);
  assert.equal(await readFile(f.paths.receipt, "utf8"), before);
  assert.equal(await realpath(f.paths.application), f.bootstrap);
});

test("bounded deployment commands cannot hang indefinitely", async () => {
  await assert.rejects(execute(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { timeout: 50 }), /timed out/);
});

test("dirty active release is not overwritten", async t => {
  const f = await fixture(t);
  await writeFile(join(f.bootstrap, "src/app.ts"), "local edit");
  await assert.rejects(requestUpdate(f.installation, "update"), /modified tracked files/);
  assert.equal(serviceCalls(f).length, 0);
});

test("no worker application or transport is involved", async t => {
  const f = await fixture(t);
  await f.advance("deployment/worker/gh", "changed worker independently");
  await apply(f);
  assert.equal(f.calls.some(c => ["ssh", "tailscale", "hwat"].includes(c.command)), false);
});

async function eventually(predicate) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try { if (await predicate()) return; } catch { /* Not yet created. */ }
    await delay(20);
  }
  throw new Error("Timed out waiting for fixture");
}

test("installed entry point retains its kernel lock across detachment and parent death", { skip: process.getuid?.() !== 0 }, async t => {
  const f = await fixture(t);
  // Relocate the real built controller and shell entry point into an isolated installation.
  // No test path override exists in the production command.
  await cp(join(repository, "dist/deployment"), join(f.bootstrap, "dist/deployment"), { recursive: true });
  const codePath = join(f.bootstrap, "dist/deployment/installation.js");
  const code = await readFile(codePath, "utf8");
  assert.ok(code.includes('installationPaths(root = "/")'));
  await writeFile(codePath, code.replace('installationPaths(root = "/")', `installationPaths(root = ${JSON.stringify(f.root)})`));
  const wrapper = join(f.root, "bort-update");
  const script = (await readFile("deployment/coordinator/update", "utf8"))
    .replaceAll("/var/lib/bort-install", f.paths.state).replaceAll("/opt/bort/administration", f.paths.administration);
  await writeFile(wrapper, script, { mode: 0o755 });
  const bin = join(f.root, "bin");
  await mkdir(bin);
  const pidPath = join(f.root, "runner.pid");
  const gate = join(f.root, "finish-clone");
  const realGit = (await exec("which", ["git"])).stdout.trim();
  await writeFile(join(bin, "git"), `#!/bin/bash\nif [[ $1 == clone ]]; then\n echo "$PPID" > '${pidPath}'\n while [[ ! -e '${gate}' ]]; do sleep 0.05; done\n exit 1\nfi\nexec '${realGit}' "$@"\n`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  const invoke = (...args) => exec(wrapper, args, { env, timeout: 10_000 });
  let runner;
  t.after(async () => {
    await writeFile(gate, "finish").catch(() => {});
    if (runner) { try { process.kill(runner, "SIGKILL"); } catch {} }
  });
  await writeFile(join(f.paths.state, "role"), "worker\n");
  await assert.rejects(invoke("start"), /requires an installed coordinator/);
  await writeFile(join(f.paths.state, "role"), "coordinator\n");
  assert.match((await invoke("start")).stdout, /Started update/);
  await eventually(async () => { runner = Number(await readFile(pidPath, "utf8")); return runner > 0; });
  const running = JSON.parse((await invoke("status")).stdout);
  assert.match(running.activity, /running/);
  await assert.rejects(invoke("start"), error => error.code === 75);
  process.kill(runner, "SIGKILL");
  // The surviving Git command holds the same lock until it exits too.
  await assert.rejects(invoke("start"), error => error.code === 75);
  await writeFile(gate, "finish");
  await eventually(async () => /interrupted/.test(JSON.parse((await invoke("status")).stdout).activity));
  await assert.rejects(invoke("start"), /needs recovery/);
  assert.equal(await realpath(f.paths.application), f.bootstrap);
});
