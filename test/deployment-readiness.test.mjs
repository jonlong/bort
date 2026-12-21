import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:net";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { BortClient } from "../dist/src/core/client.js";
import { Installation, execute, installationPaths } from "../dist/deployment/coordinator/installation.js";
import { loadConfig } from "../dist/src/core/config.js";

const exec = promisify(execFile);
const probe = resolve("dist/deployment/coordinator/probe.js");

async function directory(t) {
  const path = await mkdtemp(join(tmpdir(), "bort-probe-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

async function serveSocket(t, path, onConnection) {
  const sockets = new Set();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    onConnection(socket);
  });
  await new Promise(resolve => server.listen(path, resolve));
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
  });
}

test("the package entry point runs from the built source layout", async () => {
  const { bin } = JSON.parse(await readFile("package.json", "utf8"));
  const { stdout } = await exec(resolve(bin.bort), ["--help"], { timeout: 5000 });
  assert.match(stdout, /Usage: bort/);
  assert.match(stdout, /update \[status\|rollback\]/);
});

test("a missing socket cannot pass readiness or spawn a daemon", async t => {
  const root = await directory(t);
  await assert.rejects(exec(process.execPath, [probe, join(root, "missing.sock")], { timeout: 5000 }));
});

test("a listening socket without a conversation snapshot cannot pass readiness", async t => {
  const root = await directory(t);
  const socket = join(root, "silent.sock");
  let request = "";
  await serveSocket(t, socket, connection => connection.on("data", chunk => { request += chunk; }));
  await assert.rejects(exec(process.execPath, [probe, socket], { timeout: 1000, killSignal: "SIGKILL" }), error => error.killed);
  assert.deepEqual(JSON.parse(request), { type: "attach" });
});

test("an attachment error cannot pass readiness", async t => {
  const root = await directory(t);
  const socket = join(root, "error.sock");
  await serveSocket(t, socket, connection => connection.once("data", () => {
    connection.write(JSON.stringify({ type: "error", message: "fixture attachment failure" }) + "\n");
  }));
  await assert.rejects(exec(process.execPath, [probe, socket], { timeout: 5000 }), /fixture attachment failure/);
});

test("daemon, update readiness, and backup share a configured state directory across restart", async t => {
  const root = await directory(t);
  const paths = installationPaths(root);
  const env = { ...process.env, BORT_STATE_DIR: join(root, "custom-state"), BORT_WORK_DIR: join(root, "work") };
  const config = loadConfig(env);
  const installation = new Installation(config, paths, (command, args, options) =>
    command === "supervisorctl" ? Promise.resolve("bort RUNNING pid 123") : execute(command, args, options));
  await mkdir(paths.state, { recursive: true });
  await mkdir(dirname(paths.administration), { recursive: true });
  await symlink(resolve("."), paths.administration);
  const socket = config.sockPath;
  const code = `
    import { createModels } from '@earendil-works/pi-ai/models';
    import { loadConfig } from ${JSON.stringify(pathToFileURL(resolve("dist/src/core/config.js")).href)};
    import { runServe } from ${JSON.stringify(pathToFileURL(resolve("dist/src/core/serve.js")).href)};
    await runServe(loadConfig(), { models: createModels() });
  `;
  let daemon;
  let client;
  const stop = async () => {
    if (client) { client.close(); client = undefined; }
    if (!daemon) return;
    const process = daemon;
    daemon = undefined;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { process.kill("SIGKILL"); reject(new Error("Fixture daemon would not stop")); }, 10_000);
      process.once("close", code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`Daemon exited ${code}`)); });
      process.kill("SIGTERM");
    });
  };
  t.after(async () => {
    client?.close();
    if (daemon) {
      const process = daemon;
      await new Promise(resolve => { process.once("close", resolve); process.kill("SIGKILL"); });
    }
  });
  const start = async () => {
    daemon = spawn(process.execPath, ["--input-type=module", "-e", code], { env, stdio: ["ignore", "pipe", "pipe"] });
    await new Promise((resolve, reject) => {
      let output = "";
      const timer = setTimeout(() => reject(new Error(`Fixture startup timed out: ${output}`)), 10_000);
      daemon.stdout.on("data", chunk => {
        output += chunk;
        if (output.includes("bort serve listening")) { clearTimeout(timer); resolve(); }
      });
      daemon.stderr.on("data", chunk => { output += chunk; });
      daemon.once("exit", () => { clearTimeout(timer); reject(new Error(output)); });
    });
    await installation.ready(5000);
    client = await BortClient.connect(socket);
  };
  await start();
  const id = client.getView().conversation.id;
  await client.configure({ thinkingLevel: "high" });
  client.send("This isolated conversation must survive application restart.");
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && (client.isBusy() || !JSON.stringify(client.getView().entries).includes("must survive"))) await delay(20);
  const entries = JSON.stringify(client.getView().entries);
  assert.match(entries, /must survive/);
  await writeFile(join(config.stateDir, "mcp.json"), '{"mcpServers":{}}');
  await installation.backup("real-daemon");
  const archive = join(paths.state, "backups/real-daemon.tar");
  const listing = (await exec("tar", ["-tf", archive])).stdout;
  assert.match(listing, /bort.sqlite/);
  assert.match(listing, /mcp.json/);
  await stop();
  await start();
  assert.equal(client.getView().conversation.id, id);
  assert.equal(JSON.stringify(client.getView().entries), entries);
  assert.match(JSON.stringify(client.getView().docs), /high/);
  assert.equal(await readFile(join(config.stateDir, "mcp.json"), "utf8"), '{"mcpServers":{}}');
  await stop();
});
