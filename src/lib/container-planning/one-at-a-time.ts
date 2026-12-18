// Writes to one container run one after another, in the order they were asked
// for: a save from a DP screen, and a change read from Workbench. Each then
// reads the state the one before left. That holds within one server process,
// which is how the app is deployed (`pm2`, `next start`).

const inProgress = new Map<string, Promise<unknown>>();

export function oneAtATime<T>(containerId: string, task: () => Promise<T>): Promise<T> {
  const before = inProgress.get(containerId) ?? Promise.resolve();
  const result = before.then(task, task);
  const settled = result.catch(() => undefined);
  inProgress.set(containerId, settled);
  void settled.then(() => {
    if (inProgress.get(containerId) === settled) inProgress.delete(containerId);
  });
  return result;
}
