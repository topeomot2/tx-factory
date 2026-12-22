// How many tasks and heavy runs fit on this box, from its own size. Resize
// the Sprite and the next start picks the new size up, with no setting.
import { availableParallelism, totalmem } from "node:os";

const GB = 1024 ** 3;

export interface Box {
  cpus: number;
  /** Total memory, not free: an idle Sprite gives memory back to its host. */
  memoryBytes: number;
}

export function readBox(): Box {
  return { cpus: availableParallelism(), memoryBytes: totalmem() };
}

/**
 * What one task and one heavy run are allowed for. Estimates: a spike
 * measured 2.1 GB for integration and E2E tests together. `agent_runs` in
 * factory.db records real peaks, to replace these with.
 */
export const ALLOWANCE = {
  /** The system, Docker and the orchestrator. */
  reservedGb: 1,
  task: { cpus: 1, gb: 1.5 },
  heavy: { cpus: 3, gb: 2 },
} as const;

export interface Slots {
  tasks: number;
  heavy: number;
}

/** Optional caps (factory.json); they only ever lower the result. */
export interface Caps {
  maxTasks?: number | undefined;
  maxHeavy?: number | undefined;
}

/**
 * The most tasks that fit while at least half of them (rounded up) can have
 * a heavy run at the same time, then as many heavy runs as still fit, never
 * more than tasks. Always at least one of each, so a small box still works.
 */
export function slotsFor(box: Box, caps: Caps = {}): Slots {
  const gb = box.memoryBytes / GB - ALLOWANCE.reservedGb;
  const { task, heavy } = ALLOWANCE;
  const fits = (tasks: number, runs: number) =>
    tasks * task.gb + runs * heavy.gb <= gb &&
    tasks * task.cpus + runs * heavy.cpus <= box.cpus;

  let tasks = 1;
  while (fits(tasks + 1, Math.ceil((tasks + 1) / 2))) tasks++;
  tasks = Math.min(tasks, caps.maxTasks ?? tasks);
  let runs = 1;
  while (runs < tasks && fits(tasks, runs + 1)) runs++;
  return { tasks, heavy: Math.min(runs, caps.maxHeavy ?? runs) };
}
