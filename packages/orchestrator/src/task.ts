// Binds the flow to one real task: its worktree, agents, commands, test
// queue and database rows.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { parseOutput, runAgent, type AgentRun, type Query } from "./agent.ts";
import { runCodex, runsOnCodex } from "./codex.ts";
import type { Env, Factory, Role } from "./config.ts";
import type { Db, Lease, Task } from "./db.ts";
import {
  abortReason,
  Blocked,
  Failed,
  messageOf,
  Transient,
  withRetries,
} from "./errors.ts";
import { childEnv, createExec } from "./exec.ts";
import { logFindings } from "./findings.ts";
import type { Helpers, Shipped, StepContext } from "./flow.ts";
import { planGates, workGates, type GateTools, type Pnpm } from "./gates.ts";
import { asText, newRequirements, settle } from "./ledger.ts";
import { createProver, isWritten } from "./proof.ts";
import type { Processes } from "./processes.ts";
import { buildPrompt, type Input } from "./prompts.ts";
import type { HeavyQueue } from "./queue.ts";
import type { Redact } from "./redact.ts";
import { planPathOf } from "./roles.ts";
import {
  CritiqueSchema,
  PlanSchema,
  ReviewSchema,
  WorkSchema,
} from "./schemas.ts";
import type { Shipper } from "./ship.ts";
import { approveSpec } from "./specs.ts";
import { createWorktree, MAIN, type Worktree } from "./worktree.ts";

/** How long one run of a reviewer's test may take. */
const PROOF_MS = 5 * 60_000;

export interface TaskDeps {
  env: Env;
  factory: Factory;
  db: Db;
  queue: HeavyQueue;
  processes: Processes;
  query: Query;
  redact: Redact;
  ship: Shipper;
  /** First wait before a transient failure is tried again. */
  retryMs?: number;
}

export interface TaskRun {
  task: Task;
  runId: string;
  lease: Lease;
  signal: AbortSignal;
}

export function worktreePath(env: Env, issue: number): string {
  return join(env.stateDir, "worktrees", String(issue));
}

const OwnerReviewSchema = z.object({
  matched: z.boolean(),
  rules: z.array(z.string()),
});

/** Opens the task's worktree and returns the helpers its flow runs on. */
export async function openTask(
  deps: TaskDeps,
  run: TaskRun,
): Promise<{ helpers: Helpers; worktree: Worktree }> {
  const { env, factory, db, queue, processes } = deps;
  const { task, runId, signal } = run;
  const { issue, attempt } = task;
  const exec = createExec(processes, runId);
  const commandEnv = childEnv(process.env, runId, factory.bot);
  const retry = <T>(work: () => Promise<T>) =>
    withRetries(work, {
      signal,
      ...(deps.retryMs === undefined ? {} : { baseMs: deps.retryMs }),
    });

  const worktree = await retry(() =>
    createWorktree({
      exec,
      env: commandEnv,
      signal,
      repoDir: env.repoDir,
      path: worktreePath(env, issue),
      issue,
      broker: { url: env.brokerUrl, token: env.orchestratorToken },
      runId,
    }),
  );
  const planPath = planPathOf(issue);

  const pnpmWith =
    (within: AbortSignal): Pnpm =>
    (args, folder = "") =>
      exec("pnpm", args, {
        cwd: join(worktree.path, folder),
        env: commandEnv,
        signal: within,
      });
  const pnpm = pnpmWith(signal);
  const tools: GateTools = {
    worktree,
    pnpm,
    heavy: (args, folder) =>
      queue.heavy(runId, args.join(" "), signal, (within) =>
        pnpmWith(within)(args, folder),
      ),
    locked: factory.locked,
  };
  const prover = createProver(worktree.path, (args, folder, heavy) => {
    // Code that never ends is a bug a test may show, but not for half an hour.
    const test = (within: AbortSignal) =>
      exec("pnpm", args, {
        cwd: join(worktree.path, folder),
        env: commandEnv,
        signal: within,
        timeoutMs: PROOF_MS,
      });
    return heavy
      ? queue.heavy(runId, args.join(" "), signal, test)
      : test(signal);
  });
  const install = async () => {
    const result = await pnpm(["install", "--frozen-lockfile"]);
    if (result.code !== 0) {
      throw new Transient(`pnpm install failed: ${result.output.slice(-2000)}`);
    }
  };

  /** Running sessions, and what each may still spend. */
  const open = new Map<number, number>();

  async function agent<T extends z.ZodType>(
    role: Role,
    schema: T,
    facts: readonly string[],
    data: readonly Input[],
  ): Promise<z.infer<T>> {
    const model = factory.settings.models[role];
    return retry(async () => {
      const budget = db.task(issue)?.budgetUsd ?? task.budgetUsd;
      const unspent = budget - db.spent(issue, attempt).usd;
      // What the sessions running now may still spend is not ours to give.
      const maxBudgetUsd = unspent - sum([...open.values()]);
      if (maxBudgetUsd <= 0) {
        throw new Blocked(
          `the budget of $${String(budget)} is spent ($${(budget - unspent).toFixed(2)})`,
        );
      }
      const over = new AbortController();
      const id = db.startAgent({ issue, attempt, role, model });
      open.set(id, maxBudgetUsd);
      const group = processes.group(`${runId}.agent${String(id)}`);
      const session: AgentRun = {
        role,
        model,
        effort: factory.settings.effort[role],
        prompt: buildPrompt(role, { facts, data }),
        cwd: worktree.path,
        env: {
          ...commandEnv,
          ANTHROPIC_BASE_URL: `${env.brokerUrl}/anthropic`,
          ANTHROPIC_AUTH_TOKEN: env.agentToken,
          CLAUDE_CONFIG_DIR: join(env.stateDir, "claude", String(issue)),
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
          // The E2E and mutation runs take longer than the default 2 minutes.
          BASH_DEFAULT_TIMEOUT_MS: String(15 * 60_000),
          BASH_MAX_TIMEOUT_MS: String(45 * 60_000),
        },
        locked: factory.locked,
        maxBudgetUsd,
        signal: AbortSignal.any([signal, over.signal]),
        group,
        enterHeavy: (within, onLost) =>
          queue.enter(runId, `${role}'s tests`, within, onLost),
        transcript: join(
          env.stateDir,
          "transcripts",
          `issue-${String(issue)}-${String(attempt)}-${String(id)}-${role}.jsonl`,
        ),
        redact: deps.redact,
        onTokens: (tokens, costUsd) => {
          db.agentTokens(id, tokens, costUsd);
          open.set(id, Math.max(0, maxBudgetUsd - costUsd));
          const used = db.spent(issue, attempt).tokens;
          if (used > factory.settings.tokens) {
            over.abort(
              new Blocked(`the token budget is spent (${String(used)} tokens)`),
            );
          }
        },
      };
      const end = runsOnCodex(model)
        ? await runCodex({
            ...session,
            command: env.codex,
            brokerUrl: env.brokerUrl,
            agentToken: env.agentToken,
            home: join(env.stateDir, "codex", String(issue), String(id)),
          })
        : await runAgent(deps.query, session);
      open.delete(id);
      const close = (outcome: string) => {
        db.endAgent(id, {
          outcome,
          costUsd: end.costUsd,
          tokens: end.tokens,
          peakBytes: group.peakBytes(),
        });
      };
      try {
        if (end.error !== undefined) throw end.error;
        const output = parseOutput(schema, end.output);
        close("ok");
        return output;
      } catch (error) {
        close(deps.redact(messageOf(error)));
        throw error;
      }
    });
  }

  const issueData: Input = {
    label: `GitHub issue #${String(issue)}`,
    text: `${task.title}\n\n${task.body}`,
  };
  const facts = [
    `Issue: #${String(issue)}`,
    `Plan file: ${planPath}`,
    worktree.main === MAIN
      ? `Main is \`origin/main\`.`
      : `This is a test task pinned to an older start: main is \`${worktree.main}\`, not \`origin/main\`. Compare with it, and ignore what origin/main already has.`,
  ];

  /** Puts back anything a role that may change nothing has changed. */
  async function unchanged<T>(work: () => Promise<T>): Promise<T> {
    const before = await worktree.head();
    const result = await work();
    if (
      (await worktree.head()) !== before ||
      (await worktree.dirty()).length > 0
    ) {
      await worktree.reset(before);
    }
    return result;
  }

  const helpers: Helpers = {
    autonomy: task.autonomy,
    ownerNotes: task.ownerNotes,

    step: async (key, schema, work) => {
      if (signal.aborted) throw abortReason(signal);
      const stored = db.step(issue, attempt, key);
      if (stored?.result !== undefined) {
        return schema.parse(JSON.parse(stored.result));
      }
      const context: StepContext = {
        startSha: stored?.startSha ?? (await worktree.head()),
        interrupted: stored !== undefined,
      };
      if (stored === undefined) {
        db.startStep(run.lease, {
          issue,
          attempt,
          key,
          startSha: context.startSha,
        });
      }
      const result = await work(context);
      db.finishStep(run.lease, {
        issue,
        attempt,
        key,
        result: JSON.stringify(result),
      });
      return result;
    },

    baseline: async () => {
      try {
        await retry(install);
      } catch (error) {
        if (!(error instanceof Transient)) throw error;
        throw new Failed(`main does not install: ${error.message}`);
      }
      // A resumed task already has work on its branch; this is about main.
      if ((await worktree.ahead()) > 0) return;
      const check = await pnpm(["check"]);
      if (check.code !== 0) {
        throw new Failed(
          `main does not pass pnpm check:\n${check.output.slice(-2000)}`,
        );
      }
    },

    plan: async (extra, context) => {
      if (context.interrupted) await worktree.reset(context.startSha);
      return agent("planner", PlanSchema, facts, [issueData, ...extra]);
    },

    critique: (plan) =>
      unchanged(async () => {
        const critique = await agent(
          "critic",
          CritiqueSchema,
          [
            ...facts,
            `The plan's commit: ${plan.commit} (see \`git show ${plan.commit}\`)`,
            `Requirements: ${plan.requirements.map((x) => x.id).join(", ")}`,
          ],
          [
            issueData,
            { label: "the plan", text: JSON.stringify(plan, null, 2) },
          ],
        );
        logFindings(env, {
          issue,
          attempt,
          source: "critic",
          findings: critique.findings,
        });
        return critique;
      }),

    planGates: (startSha) => planGates(tools, { startSha, planPath }),

    ownerApproval: (plan, version) => {
      if ((db.task(issue)?.approvedPlans ?? 0) >= version) return;
      throw new Blocked(
        `The plan is ready for your approval:\n\n${plan.plan}`,
        "plan",
      );
    },

    lockSpecs: async (plan) => {
      // Every spec planning changed, not only the files this plan lists:
      // a re-plan lists what it changed itself, so the specs an earlier
      // plan changed would keep the requirements it adds as drafts.
      // Only the plan's requirement IDs lose their [draft].
      const specs = (await worktree.changed(worktree.main)).filter((file) =>
        /^specs\/(product|modules)\/[^/]+\.md$/.test(file),
      );
      for (const file of specs) {
        const path = join(worktree.path, file);
        const ids = plan.requirements.map((requirement) => requirement.id);
        writeFileSync(
          path,
          approveSpec(readFileSync(path, "utf8"), issue, ids),
        );
      }
      if ((await worktree.dirty()).length > 0) {
        await worktree.commitAll(
          `Record the owner's approval of #${String(issue)} in its specs`,
        );
      }
      return worktree.head();
    },

    implement: async (plan, feedback, context) =>
      agent(
        "implementer",
        WorkSchema,
        [
          ...facts,
          `Requirements: ${plan.requirements.map((x) => x.id).join(", ")}`,
          ...(context.interrupted
            ? [
                `An earlier run of this step was cut off. Its commits since ${context.startSha} and its uncommitted changes are in the worktree: check them and go on from there.`,
              ]
            : []),
        ],
        feedback,
      ),

    gates: async (lockedAt) => {
      // A changed lockfile needs its packages before anything can run.
      await retry(install);
      return workGates(tools, { lockedAt });
    },

    review: (plan, work, past) =>
      unchanged(async () => {
        const base = await worktree.mergeBase();
        const review = await agent(
          "reviewer",
          ReviewSchema,
          [
            ...facts,
            `Base commit: ${base} (see \`git diff ${base} HEAD\`)`,
            `Requirements: ${plan.requirements.map((x) => x.id).join(", ")}`,
            ...(past === undefined
              ? []
              : [
                  `You reviewed this work before, at commit ${past.head}: your findings are below. Follow "A repeat review": answer each open one, then check what changed since (\`git diff ${past.head} HEAD\`).`,
                  `Requirements the plan added or changed since: ${[...newRequirements(past.requirements, plan.requirements)].join(", ") || "none"}`,
                ]),
          ],
          [
            issueData,
            {
              label: "the implementer's report",
              text: JSON.stringify(work, null, 2),
            },
            ...(past === undefined
              ? []
              : [
                  {
                    label: "your findings so far",
                    text: asText(past.ledger.items),
                  },
                ]),
          ],
        );
        logFindings(env, {
          issue,
          attempt,
          source: "reviewer",
          findings: review.findings.filter(
            (finding) => finding.severity === "blocker",
          ),
        });
        const ledger = await settle(review, {
          past,
          requirements: plan.requirements,
          minConfidence: factory.minBlockerConfidence,
          facts: {
            changed: (path) =>
              past === undefined
                ? Promise.resolve([])
                : worktree.changedLines(past.head, path),
            prove: (id, test) => prover.prove(id, test),
            isFixed: (id, test) => prover.isFixed(id, test),
            isWritten: (source) =>
              isWritten(source, {
                issue: [task.title, task.body, task.ownerNotes].join("\n"),
                text: (path) => worktree.text(path),
              }),
          },
        });
        return { ...review, ledger };
      }),

    sync: async (context) => {
      // Someone else may have merged an answer to this issue by now.
      if (env.mode === "shadow") return { status: "current" };
      if (context.interrupted) await worktree.reset(context.startSha);
      return retry(() => worktree.sync());
    },

    ship: async (built): Promise<Shipped> => {
      const rules = await ownerReviewRules();
      const { ownerReview } = built.review;
      if (ownerReview.needed) rules.push(`reviewer: ${ownerReview.reason}`);
      return retry(() =>
        deps.ship({
          task: db.task(issue) ?? task,
          built,
          worktree,
          ownerReview: rules,
          signal,
        }),
      );
    },
  };

  /** The owner-review rules (factory.json) this branch matches. */
  async function ownerReviewRules(): Promise<string[]> {
    const result = await pnpm(["check:owner-review"]);
    if (result.code !== 0) {
      throw new Error(
        `pnpm check:owner-review failed: ${result.output.slice(-2000)}`,
      );
    }
    const report = OwnerReviewSchema.parse(
      JSON.parse(
        readFileSync(join(worktree.path, "reports/owner-review.json"), "utf8"),
      ),
    );
    return report.matched ? report.rules : [];
  }

  return { helpers, worktree };
}

function sum(numbers: readonly number[]): number {
  return numbers.reduce((total, number) => total + number, 0);
}
