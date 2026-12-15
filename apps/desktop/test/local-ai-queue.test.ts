import { expect, it } from 'vitest';
import { enqueueLocalAiTask, localAiQueueBusy } from '../src/renderer/src/local-ai-queue';

it('waits for the current task, then runs queued requests in order even after an error', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const events: string[] = [];
  const first = enqueueLocalAiTask(async () => {
    events.push('first started');
    await gate;
    events.push('first settled');
    throw new Error('Model request failed');
  });
  const failed = expect(first).rejects.toThrow('Model request failed');
  const second = enqueueLocalAiTask(async () => { events.push('second'); });
  const third = enqueueLocalAiTask(async () => { events.push('third'); });
  expect(localAiQueueBusy()).toBe(true);
  await Promise.resolve();
  expect(events).toEqual(['first started']);
  release();
  await Promise.all([failed, second, third]);
  expect(events).toEqual(['first started', 'first settled', 'second', 'third']);
  expect(localAiQueueBusy()).toBe(false);
});
