const queues = new Map<string, Promise<unknown>>();

/**
 * Runs tasks with the same key one after the other. Messages are handled in parallel, so
 * without this the files of an album would all find no ticket and each open their own.
 */
export function oneAtATime<T>(key: string | number, task: () => Promise<T>): Promise<T> {
  const id = String(key);
  const result = (queues.get(id) ?? Promise.resolve()).then(task);
  // The next task starts even if this one failed
  const done = result.then(() => undefined, () => undefined);
  queues.set(id, done);
  done.then(() => {
    if (queues.get(id) === done) queues.delete(id);
  });
  return result;
}
