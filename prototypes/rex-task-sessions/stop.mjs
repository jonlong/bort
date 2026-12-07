import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

const configPath = process.argv[2];
if (!configPath) throw new Error('Usage: node stop.mjs /path/to/prototype/config.json');
const settings = JSON.parse(await readFile(configPath, 'utf8'));
const exec = promisify(execFile);
// Only close windows recorded by this prototype. Never destroy a shared session by label.
for (const entry of settings.sessions ?? []) {
  if (!entry.windowId || !settings.sessionId) continue;
  try { await exec('rex', ['--autostart=false', '--timeout', '5s', 'window', 'close', entry.windowId, '-s', settings.sessionId], { timeout: 10000 }); }
  catch (error) { console.error(`View may already be closed: ${error.message}`); }
}
if (settings.sessionId) {
  try {
    const { stdout } = await exec('rex', ['window', 'ls', '-s', settings.sessionId, '--json']);
    if (JSON.parse(stdout).windows?.length === 0) await exec('rex', ['kill', settings.sessionId]);
  } catch { /* Deleted sessions need no cleanup. */ }
}
const pid = settings.daemonPid;
let command = '';
try { command = await readFile(`/proc/${pid}/cmdline`, 'utf8'); } catch {}
if (command) {
  const args = command.split('\0');
  if (!args.includes(settings.serverScript) || !args.includes(configPath)) throw new Error('PID no longer belongs to this prototype; refusing to signal it');
  process.kill(pid, 'SIGTERM');
  let exited = false;
  for (let i = 0; i < 150; i++) {
    try {
      const state = await readFile(`/proc/${pid}/stat`, 'utf8');
      if (/\) Z /.test(state)) { exited = true; break; }
    } catch { exited = true; break; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!exited) throw new Error('Prototype has not stopped; credential copy retained rather than breaking a live daemon');
}
await rm(join(settings.dir, 'state/auth.json'), { force: true });
console.log(`Prototype stopped; credential copy removed. Diagnostics and task history retained in ${settings.dir}. Worker files retained under ${settings.workerWorkDir}.`);
