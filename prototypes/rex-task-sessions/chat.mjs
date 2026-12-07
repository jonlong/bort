import { readFile } from 'node:fs/promises';
import { buildImport, question, taskStatus, ANSWER_COMMAND } from './shared.mjs';

const [configPath, id, title] = process.argv.slice(2);
if (!/^\d+$/.test(id ?? '')) throw new Error('Expected task ID');
const settings = JSON.parse(await readFile(configPath, 'utf8'));
const { BortClient } = await buildImport(settings.buildDir, 'core/client.js');
const { runTui } = await buildImport(settings.buildDir, 'core/ui/tui.js');
const client = await BortClient.connect(settings.socket, id);

// Disposable input adapter. A reply resumes the parked native question tool;
// ordinary messages still use the normal conversation input path.
const send = client.send.bind(client);
client.send = (content, whenBusy) => {
  if (question(client.getView())) {
    void client.runCommand(ANSWER_COMMAND, content).catch(error => console.error(`[prototype] ${error.message}`));
    return `prototype-answer-${Date.now()}`;
  }
  return send(content, whenBusy);
};
try {
  await runTui(client, () => ({ ...taskStatus(client.getView()), title, app: 'bort' }));
} finally { client.close(); }
