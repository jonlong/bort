import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';

export const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
export const ASK = 'prototype_ask_user';
export const ANSWER_COMMAND = 'prototype-answer';
export const buildImport = (buildDir, file) => import(pathToFileURL(join(buildDir, 'dist', file)).href);
export const tools = view => [...(view.docs['pi.live']?.tools ?? []), ...(view.docs['pi.live']?.nestedTools ?? [])];
export const question = view => tools(view).find(tool => tool.name === ASK && tool.status !== 'done');

// Typed runtime state and a real parked tool—not screen contents or guessed question text.
export function taskStatus(view) {
  const live = view.docs['pi.live'];
  if (!live?.run && live?.runFailure) {
    const stopped = ['aborted', 'reset'].includes(live.runFailure.reason);
    return { state: stopped ? 'idle' : 'error', message: stopped ? 'Stopped; ready for another instruction' : live.runFailure.detail || live.runFailure.reason };
  }
  const waiting = tools(view).find(tool => tool.name === ASK && tool.status === 'sleeping');
  if (waiting) return { state: 'blocked', kind: 'question', message: waiting.details?.question || 'Waiting for your answer' };
  if (live?.run || live?.compactions?.length) {
    const running = tools(view).find(tool => tool.status === 'running');
    return { state: 'working', message: running ? `Running ${running.name}` : live?.compactions?.length ? 'Compacting' : 'Thinking' };
  }
  return { state: 'idle', message: 'Ready for your next instruction' };
}
