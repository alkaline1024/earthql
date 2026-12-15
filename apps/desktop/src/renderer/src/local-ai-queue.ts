// SQL tabs share one local model. Hold the slot until each request settles, including cancellation.
let tail = Promise.resolve();
let queued = 0;

export function localAiQueueBusy(): boolean {
  return queued > 0;
}

export function enqueueLocalAiTask(run: () => Promise<void>): Promise<void> {
  queued += 1;
  const next = tail.then(run).finally(() => { queued -= 1; });
  tail = next.catch(() => {});
  return next;
}
