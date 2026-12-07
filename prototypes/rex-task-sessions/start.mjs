import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chmod, copyFile, mkdir, mkdtemp, open, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { buildImport, repoRoot } from './shared.mjs';

const authPath = process.env.BORT_REX_PROTO_AUTH_PATH;
if (!authPath) throw new Error('Set BORT_REX_PROTO_AUTH_PATH to explicitly authorize live model calls');
const buildDir = process.env.BORT_REX_PROTO_BUILD_DIR || repoRoot;
await stat(join(buildDir, 'dist/core/ui/program-status.js')); // Require a build containing the generic UI hook.
const { BortClient } = await buildImport(buildDir, 'core/client.js');
const exec = promisify(execFile);
const dir = await mkdtemp('/var/tmp/bort-rex-prototype-');
await mkdir(join(dir, 'state'), { mode: 0o700 });
await mkdir(join(dir, 'work'), { mode: 0o700 });
const config = {
  dir, buildDir, socket: join(dir, 'state/bort.sock'),
  workerWorkDir: `${dir}-tasks`, groupLabel: process.env.BORT_REX_PROTO_LABEL || 'bort tasks',
  idempotencyKey: `bort-prototype-${randomUUID()}`, sessions: [],
  serverScript: fileURLToPath(new URL('./server.mjs', import.meta.url)),
};
const configPath = join(dir, 'config.json');
const save = () => writeFile(configPath, JSON.stringify(config, null, 2), { mode: 0o600 });
await copyFile(authPath, join(dir, 'state/auth.json'));
await chmod(join(dir, 'state/auth.json'), 0o600);
const log = await open(join(dir, 'server.log'), 'a', 0o600);
const daemon = spawn(process.execPath, [config.serverScript, configPath], {
  detached: true, stdio: ['ignore', log.fd, log.fd],
});
config.daemonPid = daemon.pid;
daemon.unref();
await log.close();
await save();
console.log(`Prototype config: ${configPath}`);
console.log('Credentials stay on the coordinator; use stop.mjs with this config to clean up.');
let root;
try {
  for (let i = 0; i < 150; i++) {
    try { if ((await stat(config.socket)).isSocket()) break; } catch {}
    if (daemon.exitCode !== null) throw new Error(`Prototype daemon failed; inspect ${dir}/server.log`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  root = await BortClient.connect(config.socket);
  const { stdout } = await exec('rex', ['--autostart=false', '--timeout', '8s', 'api', 'call', 'session.create', JSON.stringify({ label: config.groupLabel, initial_windows: [], idempotency_key: config.idempotencyKey })], { timeout: 15000 });
  config.sessionId = JSON.parse(stdout).session_id;
  await save();
  const jobs = [
    { title: 'Welcome page', goal: 'Create a small standalone welcome.html page introducing bort, with a heading, short paragraph, and simple inline styling. Save with native write and verify with read. Run hostname and pwd to confirm its worker location. No dependencies or outside files. Finish with the file path.' },
    { title: 'Choose a greeting style', goal: 'Create greeting.txt, but first genuinely ask the user to choose formal or casual. Say the question and call prototype_ask_user directly, not through codemode. WAIT for its returned answer; do not decide or merely end with a question. After the answer, write the chosen greeting and read it back. Finish briefly.' },
  ];
  for (const job of jobs) {
    const task = (await root.runCommand('task', `${job.title}. ${job.goal} This is real disposable prototype work; stay inside your worker task workspace.`)).data;
    const entry = { title: job.title, taskId: task.id };
    config.sessions.push(entry);
    await save();
    const { stdout } = await exec('rex', ['--autostart=false', '--timeout', '8s', 'window', 'new', '-s', config.sessionId, job.title, '--focus=false', '--json', '--shell=none', '--keep-open', '--', process.execPath, fileURLToPath(new URL('./chat.mjs', import.meta.url)), configPath, task.id, job.title], { timeout: 15000 });
    const created = JSON.parse(stdout);
    Object.assign(entry, { windowId: created.window_id, blockId: created.block_ids[0] });
    await save();
    console.log(`${job.title}: task ${task.id}`);
  }
  console.log(`Open “${config.groupLabel}” in Rex. Reply formal/casual in the greeting task to see waiting → working → idle.`);
} catch (error) {
  console.error(`Prototype startup failed: ${error.message}. State/receipts are in ${configPath}; do not blindly rerun creation. Stop with stop.mjs if discarding it.`);
  process.exitCode = 1;
} finally { root?.close(); }
