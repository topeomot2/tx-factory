// factory.db: every task, the steps it finished, what its agents cost, and
// the leases that say who may act. SQLite (node:sqlite) in WAL mode.
//
// Each write for a running task names the lease it holds. A run that lost
// its lease gets LeaseLost instead of writing over the run that took over.
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { AutonomySchema, type Autonomy, type Role } from "./config.ts";
import { LeaseLost, type BlockedOn } from "./errors.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS fencing (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  token INTEGER NOT NULL
) STRICT;
INSERT INTO fencing (id, token) VALUES (1, 0) ON CONFLICT DO NOTHING;

-- Exactly one row per issue.
CREATE TABLE IF NOT EXISTS tasks (
  issue INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  state TEXT NOT NULL
    CHECK (state IN ('queued', 'running', 'done', 'blocked', 'failed')),
  reason TEXT NOT NULL DEFAULT '',
  blocked_on TEXT CHECK (blocked_on IN ('limit', 'plan')),
  -- A budget and a time window; a resumed task starts the next one.
  attempt INTEGER NOT NULL DEFAULT 1,
  autonomy TEXT NOT NULL CHECK (autonomy IN ('ask', 'review', 'full')),
  minutes INTEGER NOT NULL,
  budget_usd REAL NOT NULL,
  used_ms INTEGER NOT NULL DEFAULT 0,
  -- The owner's comments on a resumed task, input for its planners.
  owner_notes TEXT NOT NULL DEFAULT '',
  -- How many of this attempt's plans the owner approved (autonomy "ask").
  approved_plans INTEGER NOT NULL DEFAULT 0,
  stop INTEGER NOT NULL DEFAULT 0,
  -- The last "resume" event handled, so none is handled twice.
  cursor INTEGER NOT NULL DEFAULT 0,
  url TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
) STRICT;

-- What a task has finished. After a crash the flow runs from the top and
-- takes these results instead of doing the steps again.
CREATE TABLE IF NOT EXISTS steps (
  issue INTEGER NOT NULL,
  attempt INTEGER NOT NULL,
  key TEXT NOT NULL,
  start_sha TEXT NOT NULL,
  result TEXT,
  PRIMARY KEY (issue, attempt, key)
) STRICT;

CREATE TABLE IF NOT EXISTS agent_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  issue INTEGER NOT NULL,
  attempt INTEGER NOT NULL,
  role TEXT NOT NULL,
  model TEXT NOT NULL,
  outcome TEXT NOT NULL DEFAULT 'running',
  cost_usd REAL NOT NULL DEFAULT 0,
  tokens INTEGER NOT NULL DEFAULT 0,
  peak_bytes INTEGER,
  started_at INTEGER NOT NULL,
  ended_at INTEGER
) STRICT;

CREATE TABLE IF NOT EXISTS heavy_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  label TEXT NOT NULL,
  waited_ms INTEGER NOT NULL,
  ran_ms INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS leases (
  name TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  token INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;

-- The test queue: the lowest id goes next.
CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  label TEXT NOT NULL
) STRICT;
`;

const TaskStateSchema = z.enum([
  "queued",
  "running",
  "done",
  "blocked",
  "failed",
]);
export type TaskState = z.infer<typeof TaskStateSchema>;

const TaskRow = z
  .object({
    issue: z.number(),
    title: z.string(),
    body: z.string(),
    state: TaskStateSchema,
    reason: z.string(),
    blocked_on: z.enum(["limit", "plan"]).nullable(),
    attempt: z.number(),
    autonomy: AutonomySchema,
    minutes: z.number(),
    budget_usd: z.number(),
    used_ms: z.number(),
    owner_notes: z.string(),
    approved_plans: z.number(),
    stop: z.number(),
    cursor: z.number(),
    url: z.string(),
  })
  .transform((row) => ({
    issue: row.issue,
    title: row.title,
    body: row.body,
    state: row.state,
    reason: row.reason,
    blockedOn: row.blocked_on,
    attempt: row.attempt,
    autonomy: row.autonomy,
    minutes: row.minutes,
    budgetUsd: row.budget_usd,
    usedMs: row.used_ms,
    ownerNotes: row.owner_notes,
    approvedPlans: row.approved_plans,
    stop: row.stop !== 0,
    cursor: row.cursor,
    url: row.url,
  }));
export type Task = z.infer<typeof TaskRow>;

const LeaseRow = z
  .object({
    name: z.string(),
    run_id: z.string(),
    token: z.number(),
    expires_at: z.number(),
  })
  .transform((row) => ({
    name: row.name,
    runId: row.run_id,
    /** Rises with every lease, so an old holder can never pass for a new. */
    token: row.token,
    expiresAt: row.expires_at,
  }));
export type Lease = z.infer<typeof LeaseRow>;

const StepRow = z.object({
  start_sha: z.string(),
  result: z.string().nullable(),
});
export interface Step {
  /** The worktree's commit when the step began. */
  startSha: string;
  /** JSON, or undefined while the step has not finished. */
  result: string | undefined;
}

const SpentRow = z.object({ usd: z.number(), tokens: z.number() });
const AgentRow = z.object({
  role: z.string(),
  model: z.string(),
  attempt: z.number(),
  outcome: z.string(),
  cost_usd: z.number(),
  tokens: z.number(),
  peak_bytes: z.number().nullable(),
  started_at: z.number(),
  ended_at: z.number().nullable(),
});
const IdRow = z.object({ id: z.number() });
const TokenRow = z.object({ token: z.number() });

export interface NewTask {
  issue: number;
  title: string;
  body: string;
  autonomy: Autonomy;
  minutes: number;
  budgetUsd: number;
  cursor: number;
}

export type Db = ReturnType<typeof openDb>;

/** Opens (or creates) the database. `path` may be ":memory:" in tests. */
export function openDb(path: string, now: () => number = Date.now) {
  const sql = new DatabaseSync(path);
  // The timeout first: switching to WAL already takes a lock.
  sql.exec("PRAGMA busy_timeout = 10000; PRAGMA journal_mode = WAL;");
  sql.exec(SCHEMA);

  function transaction<T>(work: () => T): T {
    sql.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      sql.exec("COMMIT");
      return result;
    } catch (error) {
      sql.exec("ROLLBACK");
      throw error;
    }
  }

  function leaseNamed(name: string): Lease | undefined {
    const row = sql.prepare("SELECT * FROM leases WHERE name = ?").get(name);
    return row === undefined ? undefined : LeaseRow.parse(row);
  }

  /** Runs `write` only while `lease` is still the one in the table. */
  function fenced(lease: Lease, write: () => void): void {
    transaction(() => {
      if (leaseNamed(lease.name)?.token !== lease.token) {
        throw new LeaseLost(lease.name);
      }
      write();
    });
  }

  return {
    close: (): void => {
      sql.close();
    },

    // --- tasks ---------------------------------------------------------

    task: (issue: number): Task | undefined => {
      const row = sql.prepare("SELECT * FROM tasks WHERE issue = ?").get(issue);
      return row === undefined ? undefined : TaskRow.parse(row);
    },

    /** Tasks in any of `states` (all tasks if none is named), by issue. */
    tasks: (...states: TaskState[]): Task[] =>
      sql
        .prepare("SELECT * FROM tasks ORDER BY issue")
        .all()
        .map((row) => TaskRow.parse(row))
        .filter((row) => states.length === 0 || states.includes(row.state)),

    /** Adds a task for an issue that has none. Returns whether it did. */
    addTask: (task: NewTask): boolean =>
      sql
        .prepare(
          `INSERT INTO tasks (issue, title, body, state, autonomy, minutes,
             budget_usd, cursor, updated_at)
           VALUES (?, ?, ?, 'queued', ?, ?, ?, ?, ?)
           ON CONFLICT (issue) DO NOTHING`,
        )
        .run(
          task.issue,
          task.title,
          task.body,
          task.autonomy,
          task.minutes,
          task.budgetUsd,
          task.cursor,
          now(),
        ).changes === 1,

    /** The owner's latest limits and autonomy, from the issue's labels. */
    setControls: (
      issue: number,
      controls: { autonomy: Autonomy; minutes: number; budgetUsd: number },
    ): void => {
      sql
        .prepare(
          "UPDATE tasks SET autonomy = ?, minutes = ?, budget_usd = ? WHERE issue = ?",
        )
        .run(controls.autonomy, controls.minutes, controls.budgetUsd, issue);
    },

    /**
     * Queues a blocked or failed task again for one `resume` event. A plan
     * the owner approved carries on in the same attempt; anything else
     * starts a new one, with a fresh budget and time window. Returns false
     * if the event was handled before or the task is not waiting.
     */
    resumeTask: (issue: number, eventId: number, ownerNotes: string): boolean =>
      sql
        .prepare(
          `UPDATE tasks SET
             state = 'queued', reason = '', stop = 0, cursor = ?1,
             owner_notes = IIF(blocked_on IS 'plan', owner_notes, ?2),
             attempt = IIF(blocked_on IS 'plan', attempt, attempt + 1),
             approved_plans = IIF(blocked_on IS 'plan', approved_plans + 1, 0),
             used_ms = IIF(blocked_on IS 'plan', used_ms, 0),
             updated_at = ?3
           WHERE issue = ?4 AND cursor < ?1 AND state IN ('blocked', 'failed')`,
        )
        .run(eventId, ownerNotes, now(), issue).changes === 1,

    /** A `resume` nothing waits for is used up, not kept for a later stop. */
    skipResume: (issue: number, eventId: number): void => {
      sql
        .prepare(
          "UPDATE tasks SET cursor = MAX(cursor, ?) WHERE issue = ? AND state IN ('queued', 'running', 'done')",
        )
        .run(eventId, issue);
    },

    /**
     * The owner said stop. A running task is told so and ends itself; one
     * that is not running fails here.
     */
    stopTask: (issue: number, reason: string): void => {
      sql
        .prepare(
          `UPDATE tasks SET stop = 1, reason = ?1,
             state = IIF(state = 'running', state, 'failed'),
             blocked_on = NULL, updated_at = ?2
           WHERE issue = ?3 AND state IN ('queued', 'running', 'blocked')`,
        )
        .run(reason, now(), issue);
    },

    startTask: (lease: Lease, issue: number): void => {
      fenced(lease, () => {
        sql
          .prepare(
            "UPDATE tasks SET state = 'running', updated_at = ? WHERE issue = ?",
          )
          .run(now(), issue);
      });
    },

    /** Puts a task whose run died back in the queue, same attempt. */
    requeueTask: (issue: number): void => {
      sql
        .prepare(
          "UPDATE tasks SET state = 'queued', updated_at = ? WHERE issue = ? AND state = 'running'",
        )
        .run(now(), issue);
    },

    endTask: (
      lease: Lease,
      issue: number,
      end: {
        state: "done" | "blocked" | "failed";
        reason: string;
        blockedOn?: BlockedOn;
        url?: string;
      },
    ): void => {
      fenced(lease, () => {
        sql
          .prepare(
            `UPDATE tasks SET state = ?, reason = ?, blocked_on = ?,
               url = COALESCE(?, url), updated_at = ? WHERE issue = ?`,
          )
          .run(
            end.state,
            end.reason,
            end.blockedOn ?? null,
            end.url ?? null,
            now(),
            issue,
          );
      });
    },

    /** Adds running time to the task's attempt. */
    useTime: (lease: Lease, issue: number, ms: number): void => {
      fenced(lease, () => {
        sql
          .prepare("UPDATE tasks SET used_ms = used_ms + ? WHERE issue = ?")
          .run(Math.round(ms), issue);
      });
    },

    // --- steps ---------------------------------------------------------

    step: (issue: number, attempt: number, key: string): Step | undefined => {
      const row = sql
        .prepare(
          "SELECT start_sha, result FROM steps WHERE issue = ? AND attempt = ? AND key = ?",
        )
        .get(issue, attempt, key);
      if (row === undefined) return undefined;
      const step = StepRow.parse(row);
      return { startSha: step.start_sha, result: step.result ?? undefined };
    },

    startStep: (
      lease: Lease,
      step: { issue: number; attempt: number; key: string; startSha: string },
    ): void => {
      fenced(lease, () => {
        sql
          .prepare(
            "INSERT INTO steps (issue, attempt, key, start_sha) VALUES (?, ?, ?, ?)",
          )
          .run(step.issue, step.attempt, step.key, step.startSha);
      });
    },

    finishStep: (
      lease: Lease,
      step: { issue: number; attempt: number; key: string; result: string },
    ): void => {
      fenced(lease, () => {
        sql
          .prepare(
            "UPDATE steps SET result = ? WHERE issue = ? AND attempt = ? AND key = ?",
          )
          .run(step.result, step.issue, step.attempt, step.key);
      });
    },

    // --- what agents cost ----------------------------------------------

    startAgent: (run: {
      issue: number;
      attempt: number;
      role: Role;
      model: string;
    }): number =>
      Number(
        sql
          .prepare(
            "INSERT INTO agent_runs (issue, attempt, role, model, started_at) VALUES (?, ?, ?, ?, ?)",
          )
          .run(run.issue, run.attempt, run.role, run.model, now())
          .lastInsertRowid,
      ),

    /** Use so far, so a crash does not lose it. */
    agentTokens: (id: number, tokens: number, costUsd: number): void => {
      sql
        .prepare("UPDATE agent_runs SET tokens = ?, cost_usd = ? WHERE id = ?")
        .run(tokens, costUsd, id);
    },

    /** Closes the sessions of a run that died. */
    loseAgents: (): void => {
      sql
        .prepare(
          "UPDATE agent_runs SET outcome = 'lost', ended_at = ? WHERE outcome = 'running'",
        )
        .run(now());
    },

    endAgent: (
      id: number,
      end: {
        outcome: string;
        costUsd: number;
        tokens: number;
        peakBytes: number | undefined;
      },
    ): void => {
      sql
        .prepare(
          `UPDATE agent_runs SET outcome = ?, cost_usd = ?, tokens = MAX(tokens, ?),
             peak_bytes = ?, ended_at = ? WHERE id = ?`,
        )
        .run(
          end.outcome,
          end.costUsd,
          end.tokens,
          end.peakBytes ?? null,
          now(),
          id,
        );
    },

    /** What one attempt has cost so far, retries included. */
    spent: (issue: number, attempt: number): z.infer<typeof SpentRow> =>
      SpentRow.parse(
        sql
          .prepare(
            `SELECT COALESCE(SUM(cost_usd), 0.0) AS usd, COALESCE(SUM(tokens), 0) AS tokens
             FROM agent_runs WHERE issue = ? AND attempt = ?`,
          )
          .get(issue, attempt),
      ),

    agentRuns: (issue: number): z.infer<typeof AgentRow>[] =>
      sql
        .prepare("SELECT * FROM agent_runs WHERE issue = ? ORDER BY id")
        .all(issue)
        .map((row) => AgentRow.parse(row)),

    // --- leases and the test queue ---------------------------------------

    /**
     * Takes the lease on `name` if nobody has it. An expired lease is not
     * taken over here: its processes may still run, so someone must clean up
     * after it and `release` it first.
     */
    acquire: (name: string, runId: string, ttlMs: number): Lease | undefined =>
      transaction(() => {
        if (leaseNamed(name) !== undefined) return undefined;
        const { token } = TokenRow.parse(
          sql
            .prepare("UPDATE fencing SET token = token + 1 RETURNING token")
            .get(),
        );
        const lease = { name, runId, token, expiresAt: now() + ttlMs };
        sql
          .prepare(
            "INSERT INTO leases (name, run_id, token, expires_at) VALUES (?, ?, ?, ?)",
          )
          .run(name, runId, token, lease.expiresAt);
        return lease;
      }),

    /** Moves the expiry; throws LeaseLost if the lease is someone else's. */
    renew: (lease: Lease, ttlMs: number): void => {
      fenced(lease, () => {
        sql
          .prepare("UPDATE leases SET expires_at = ? WHERE name = ?")
          .run(now() + ttlMs, lease.name);
      });
    },

    /** Gives the lease up. Does nothing if it is already gone. */
    release: (lease: Lease): void => {
      sql
        .prepare("DELETE FROM leases WHERE name = ? AND token = ?")
        .run(lease.name, lease.token);
    },

    leases: (): (Lease & { expired: boolean })[] =>
      sql
        .prepare("SELECT * FROM leases ORDER BY token")
        .all()
        .map((row) => LeaseRow.parse(row))
        .map((lease) => ({ ...lease, expired: lease.expiresAt <= now() })),

    joinQueue: (runId: string, label: string): number =>
      Number(
        sql
          .prepare("INSERT INTO tickets (run_id, label) VALUES (?, ?)")
          .run(runId, label).lastInsertRowid,
      ),

    nextTicket: (): number | undefined => {
      const row = sql
        .prepare("SELECT id FROM tickets ORDER BY id LIMIT 1")
        .get();
      return row === undefined ? undefined : IdRow.parse(row).id;
    },

    leaveQueue: (ticket: number): void => {
      sql.prepare("DELETE FROM tickets WHERE id = ?").run(ticket);
    },

    clearQueue: (): void => {
      sql.exec("DELETE FROM tickets");
    },

    recordHeavy: (
      runId: string,
      label: string,
      waitedMs: number,
      ranMs: number,
    ): void => {
      sql
        .prepare(
          "INSERT INTO heavy_runs (run_id, label, waited_ms, ran_ms) VALUES (?, ?, ?, ?)",
        )
        .run(runId, label, Math.round(waitedMs), Math.round(ranMs));
    },
  };
}

/**
 * Holds a lock file until the process ends, however it ends: the operating
 * system drops SQLite's lock, so there is no stale lock and no process ID to
 * trust. Returns undefined when another process has it.
 */
export function lockProcess(path: string): { release(): void } | undefined {
  const sql = new DatabaseSync(path);
  try {
    sql.exec("PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE;");
  } catch {
    sql.close();
    return undefined;
  }
  return {
    release: () => {
      sql.close();
    },
  };
}
