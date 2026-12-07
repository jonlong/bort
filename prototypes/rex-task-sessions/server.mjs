import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { defineTool, defineSignal, defineExtension, section, LiveDoc } from '@earendil-works/pi-durable';
import { buildImport, ASK, ANSWER_COMMAND } from './shared.mjs';

const settings = JSON.parse(await readFile(process.argv[2], 'utf8'));
const dir = settings.dir;
const { runServe } = await buildImport(settings.buildDir, 'core/serve.js');
const { loadConfig } = await buildImport(settings.buildDir, 'core/config.js');
const { createDefaults } = await buildImport(settings.buildDir, 'core/defaults/index.js');
const { createCapabilities, loadCapabilitiesConfig } = await buildImport(settings.buildDir, 'extensions/bort-capabilities/index.js');
process.env.BORT_STATE_DIR = join(dir, 'state');
process.env.BORT_WORK_DIR = join(dir, 'work');
process.env.BORT_WORKER_WORK_DIR = settings.workerWorkDir;
const config = loadConfig();
const defaults = await createDefaults(config);
defaults.agent = { ...defaults.agent, thinkingLevel: 'low' };
const installation = createCapabilities(loadCapabilitiesConfig(config.stateDir), config.workDir);
const Answer = defineSignal({ name: 'prototype.answer', version: 1, schema: { type: 'string' } });
const ask = defineTool({
  name: ASK,
  description: 'Ask the user a question and wait for their answer in the task chat. Say the question briefly before calling this tool. Call this tool directly, not through codemode. Do not merely end your turn with a question.',
  parameters: { type: 'object', properties: { question: { type: 'string', maxLength: 300 } }, required: ['question'], additionalProperties: false },
  replay: 'safe',
  async execute(args, api, context) {
    const answer = await api.readSignal(Answer, 'answer', context);
    if (answer?.kind === 'value') return { output: [{ type: 'text', text: `User answered: ${answer.value}` }] };
    await api.details({ question: args.question }, context);
    return { kind: 'sleep', signals: [Answer.key('answer')] };
  },
});
installation.extension = defineExtension({
  ...installation.extension,
  tools: [...installation.extension.tools, ask],
  sections: [...installation.extension.sections, section('prototype_questions', () =>
    'For this live prototype, if you need a user decision, use prototype_ask_user to wait for the reply. Its returned value is the user answer. Continue the actual task afterward. Do not poll, invent an answer, or use worker files for status reporting.')],
});
let harness;
const initialize = installation.initialize;
installation.initialize = h => { harness = h; initialize(h); };
installation.commands = { ...installation.commands,
  [ANSWER_COMMAND]: {
    async execute(input, conversation, _requestId, context) {
      let taskId;
      for (let i = 0; i < 60; i++) {
        const live = await harness.snapshot(LiveDoc, conversation.id, context);
        const slot = [...(live?.tools ?? []), ...(live?.nestedTools ?? [])].find(tool => tool.name === ASK && tool.status !== 'done');
        if (!slot) throw new Error('This task is no longer waiting for an answer');
        if (slot.taskId) { taskId = slot.taskId; break; }
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      if (!taskId) throw new Error('Question tool is not ready');
      const task = await harness.getTask(taskId, context);
      if (task?.conversationId !== conversation.id) throw new Error('Question does not belong to this task');
      const result = await harness.signal(taskId, Answer, 'answer', input, context);
      if (result !== 'delivered' && result !== 'duplicate') throw new Error(`Answer could not be delivered: ${result}`);
      return { message: 'Answer delivered' };
    },
  },
};
await runServe(config, defaults, installation);
