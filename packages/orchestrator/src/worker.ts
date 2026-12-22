// The long-running half: runs queued tasks, as many at once as the box
// holds, and ends when none is left. One process per box (db.ts
// lockProcess), so whatever an earlier one left is dead and safe to clean.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Broker } from "./broker.ts";
import type { Task, Lease } from "./db.ts";
import {
  abortReason,
  Blocked,
  Failed,
  LeaseLost,
  messageOf,
  sleep,
  withRetries,
  type BlockedOn,
} from "./errors.ts";
import { childEnv, createExec } from "./exec.ts";
import { runFlow } from "./flow.ts";
import { costLine, reportStop } from "./ship.ts";
import { openTask, worktreePath, type TaskDeps } from "./task.ts";
import { createWorktree } from "./worktree.ts";

const TRANSCRIPT_DAYS = 30;

export interface WorkerDeps extends TaskDeps {
  broker: Broker;
  /** Tasks at once (box.ts). */
  maxTasks: number;
  /** Removes the containers of the runs whose ID starts with this. */
  cleanContainers: (runPrefix: string) => Promise<void>;
  log: (line: string) => void;
  /** How often a run renews its lease and checks its limits. */
  tickMs?: number;
  leaseMs?: number;
}

/** Puts right whatever a worker that died in the middle left behind. */
export async function recover(deps: WorkerDeps): Promise<void> {
  const { db, processes, log } = deps;
  await processes.killLeftovers("");
  await deps.cleanContainers("");
  for (const lease of db.leases()) db.release(lease);
  db.clearQueue();
  db.loseAgents();
  for (const task of db.tasks("running")) {
    log(`#${String(task.issue)}: the last run was cut off, going on`);
    db.requeueTask(task.issue);
  }
  pruneTranscripts(join(deps.env.stateDir, "transcripts"));
}

/** Runs every queued task, then returns. An abort stops and requeues them. */
export async function work(
  deps: WorkerDeps,
  signal: AbortSignal,
): Promise<void> {
  const { db, log } = deps;
  await recover(deps);
  const running = new Map<number, Promise<void>>();
  const awake = keepAwake(deps.env.spriteEnv, log);
  try {
    while (!signal.aborted) {
      const waiting = db
        .tasks("queued")
        .filter((task) => !running.has(task.issue))
        .slice(0, deps.maxTasks - running.size);
      for (const task of waiting) {
        const run = runTask(deps, task, signal)
          .catch((error: unknown) => {
            log(`#${String(task.issue)}: ${messageOf(error)}`);
          })
          .finally(() => running.delete(task.issue));
        running.set(task.issue, run);
      }
      if (running.size === 0) return;
      // A poll may queue more while these run.
      await Promise.race([...running.values(), sleep(deps.tickMs ?? 5_000)]);
    }
  } finally {
    await Promise.all(running.values());
    await awake.stop();
  }
}

interface End {
  state: "done" | "blocked" | "failed";
  reason: string;
  blockedOn?: BlockedOn;
  url?: string | undefined;
}

async function runTask(
  deps: WorkerDeps,
  task: Task,
  signal: AbortSignal,
): Promise<void> {
  const { db, log, redact, tickMs = 15_000, leaseMs = 120_000 } = deps;
  const { issue } = task;
  const name = `#${String(issue)}`;
  const runId = `t${String(issue)}-a${String(task.attempt)}-${randomBytes(3).toString("hex")}`;
  const lease = db.acquire(`task:${String(issue)}`, runId, leaseMs);
  if (lease === undefined) return;

  const limit = new AbortController();
  const heartbeat = watch(deps, { task, lease, limit, tickMs, leaseMs });
  const stopped = AbortSignal.any([signal, limit.signal]);
  let lost = false;
  try {
    db.startTask(lease, issue);
    log(`${name}: ${runId} starts`);
    await showWorking(deps, issue, true);
    const end = await outcome(deps, { task, lease, runId, signal: stopped });
    if (end === "interrupted") {
      db.requeueTask(issue);
      log(`${name}: interrupted, queued again`);
      return;
    }
    if (end.state === "done") await showWorking(deps, issue, false);
    else await tellOwner(deps, task, runId, end);
    db.endTask(lease, issue, {
      state: end.state,
      reason: redact(end.reason),
      ...(end.blockedOn === undefined ? {} : { blockedOn: end.blockedOn }),
      ...(end.url === undefined ? {} : { url: end.url }),
    });
    log(`${name}: ${end.state}: ${redact(end.reason)}`);
  } catch (error) {
    lost = error instanceof LeaseLost;
    throw error;
  } finally {
    clearInterval(heartbeat);
    await deps.processes.killLeftovers(runId);
    await deps.cleanContainers(runId);
    if (!lost) db.release(lease);
  }
}

/** Renews the lease and aborts `limit` when the task must stop. */
function watch(
  { db }: WorkerDeps,
  run: {
    task: Task;
    lease: Lease;
    limit: AbortController;
    tickMs: number;
    leaseMs: number;
  },
): NodeJS.Timeout {
  const { task, lease, limit, tickMs, leaseMs } = run;
  let last = Date.now();
  const heartbeat = setInterval(() => {
    const now = Date.now();
    // A Sprite that slept did no work in that time, so it does not count.
    const passed = Math.min(now - last, tickMs * 2);
    last = now;
    try {
      db.renew(lease, leaseMs);
      db.useTime(lease, task.issue, passed);
      const current = db.task(task.issue) ?? task;
      if (current.stop) {
        limit.abort(new Failed(current.reason));
      } else if (current.usedMs >= current.minutes * 60_000) {
        limit.abort(
          new Blocked(
            `the time limit of ${String(current.minutes)} minutes is reached`,
          ),
        );
      }
    } catch (error) {
      limit.abort(error instanceof Error ? error : new Error(messageOf(error)));
    }
    if (limit.signal.aborted) clearInterval(heartbeat);
  }, tickMs);
  return heartbeat;
}

/** Runs the flow and turns however it ends into a task state. */
async function outcome(
  deps: WorkerDeps,
  run: { task: Task; lease: Lease; runId: string; signal: AbortSignal },
): Promise<End | "interrupted"> {
  try {
    const { helpers } = await openTask(deps, run);
    const shipped = await runFlow(helpers);
    return { state: "done", ...shipped };
  } catch (thrown) {
    // Why the run was stopped says more than what broke when it was.
    const error = run.signal.aborted ? abortReason(run.signal) : thrown;
    if (error instanceof LeaseLost) throw error;
    if (error instanceof Blocked) {
      return { state: "blocked", reason: error.message, blockedOn: error.on };
    }
    if (error instanceof Failed) {
      return { state: "failed", reason: error.message };
    }
    if (error instanceof Shutdown) return "interrupted";
    return {
      state: "blocked",
      reason: `unexpected: ${messageOf(error)}`,
      blockedOn: "limit",
    };
  }
}

/** The service is stopping: tasks go back in the queue as they are. */
export class Shutdown extends Error {
  constructor() {
    super("the orchestrator is stopping");
    this.name = "Shutdown";
  }
}

/**
 * Puts `factory:working` on the issue while a task runs, in `ship` mode only.
 * The label is only a sign for the owner, so failing to set it only logs.
 */
async function showWorking(
  { env, broker, redact, log }: WorkerDeps,
  issue: number,
  working: boolean,
): Promise<void> {
  if (env.mode !== "ship") return;
  try {
    await broker.label(
      issue,
      working
        ? { add: ["factory:working"], remove: ["needs-human"] }
        : { remove: ["factory:working"] },
    );
  } catch (error) {
    log(`#${String(issue)}: could not label: ${redact(messageOf(error))}`);
  }
}

/** GitHub being down must not keep a stopped task running, so it only logs. */
async function tellOwner(
  deps: WorkerDeps,
  task: Task,
  runId: string,
  end: End,
): Promise<void> {
  const { env, db, broker, redact, log } = deps;
  if (end.state === "done") return;
  const state = end.state;
  const path = worktreePath(env, task.issue);
  // The run's own signal is spent by now.
  const signal = AbortSignal.timeout(5 * 60_000);
  try {
    await withRetries(
      async () => {
        const worktree = existsSync(path)
          ? await createWorktree({
              exec: createExec(deps.processes, `${runId}.report`),
              env: childEnv(process.env, runId, deps.factory.bot),
              signal,
              repoDir: env.repoDir,
              path,
              issue: task.issue,
              broker: { url: env.brokerUrl, token: env.orchestratorToken },
              runId,
            })
          : undefined;
        await reportStop({
          mode: env.mode,
          broker,
          redact,
          task,
          state,
          reason: end.reason,
          waitsForPlan: end.blockedOn === "plan",
          cost: costLine(db, env, task),
          worktree,
        });
      },
      {
        signal,
        ...(deps.retryMs === undefined ? {} : { baseMs: deps.retryMs }),
      },
    );
  } catch (error) {
    log(
      `#${String(task.issue)}: could not report: ${redact(messageOf(error))}`,
    );
  }
}

function pruneTranscripts(directory: string): void {
  if (!existsSync(directory)) return;
  const oldest = Date.now() - TRANSCRIPT_DAYS * 24 * 3600_000;
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    if (statSync(path).mtimeMs < oldest) rmSync(path);
  }
}

/** A Sprite sleeps when nothing outside talks to it, even with work on. */
function keepAwake(
  program: string | undefined,
  log: (line: string) => void,
): { stop(): Promise<void> } {
  if (program === undefined) return { stop: () => Promise.resolve() };
  const call = async (...args: string[]) => {
    try {
      await promisify(execFile)(program, ["keep-awake", ...args]);
    } catch (error) {
      log(`keep-awake failed: ${messageOf(error)}`);
    }
  };
  void call("--for", "15m");
  const timer = setInterval(() => {
    void call("--for", "15m");
  }, 5 * 60_000);
  return {
    stop: () => {
      clearInterval(timer);
      return call("--release");
    },
  };
}
