// The end of a task on GitHub, as far as the mode and the autonomy level
// let it go, and the report when it stops instead.
import { Refused, type Broker } from "./broker.ts";
import type { Env, Mode } from "./config.ts";
import type { Db, Task } from "./db.ts";
import { sleep } from "./errors.ts";
import type { Built, Shipped } from "./flow.ts";
import { openItems, questions, type Item } from "./ledger.ts";
import type { Redact } from "./redact.ts";
import type { Worktree } from "./worktree.ts";

export interface ShipCall {
  task: Task;
  built: Built;
  worktree: Pick<Worktree, "push" | "head">;
  /** Why the owner must look first; empty when no rule matched. */
  ownerReview: readonly string[];
  signal: AbortSignal;
}
export type Shipper = (call: ShipCall) => Promise<Shipped>;

/** How long CI may take before a PR is left for the owner to merge. */
const CI_WAIT_MS = 60 * 60_000;

/** A check that has not failed, only not ended (broker policy.ts). */
const PENDING =
  /: (?:has not run|queued|in_progress|waiting|pending|requested)$/;

export function createShipper({
  mode,
  broker,
  redact,
  costOf,
  pollMs = 60_000,
  waitMs = CI_WAIT_MS,
}: {
  mode: Mode;
  broker: Broker;
  redact: Redact;
  costOf: (task: Task) => string;
  pollMs?: number;
  waitMs?: number;
}): Shipper {
  return async ({ task, built, worktree, ownerReview, signal }) => {
    const issue = String(task.issue);
    const gaps = openItems(built.ledger).length;
    const asked = questions(built.ledger).length;
    const verdict = [
      gaps === 0
        ? "approved by the reviewer"
        : `not approved, with ${String(gaps)} open test or rule gaps`,
      ...(asked === 0 ? [] : [`${String(asked)} question(s) for the owner`]),
    ].join(", ");
    if (mode === "dry-run") {
      return { reason: `${verdict}; a dry run pushes nothing` };
    }
    if (mode === "shadow") {
      await worktree.push(`shadow/${issue}`);
      return { reason: `${verdict}; pushed to shadow/${issue}` };
    }

    const branch = `task/${issue}`;
    await worktree.push(branch);
    // A run that died after opening the PR finds it here.
    const pull =
      (await broker.openPullFor(branch)) ??
      (await broker.openPull({
        issue: task.issue,
        branch,
        title: redact(task.title).slice(0, 250),
        body: redact(pullBody(task, built, ownerReview, costOf(task))),
      }));
    const opened = { url: pull.html_url };
    if (
      task.autonomy !== "full" ||
      ownerReview.length > 0 ||
      gaps + asked > 0
    ) {
      return { ...opened, reason: "the PR waits for the owner" };
    }

    const sha = await worktree.head();
    const end = Date.now() + waitMs;
    for (;;) {
      try {
        await broker.merge(pull.number, sha);
        return { ...opened, reason: "merged" };
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        const failing = error.reasons.filter((why) => !PENDING.test(why));
        if (failing.length > 0 || Date.now() >= end) {
          return {
            ...opened,
            reason: `the PR waits for the owner: ${error.reasons.join("; ")}`,
          };
        }
      }
      await sleep(pollMs, signal);
    }
  };
}

function list(items: readonly string[]): string {
  return items.length === 0
    ? "None."
    : items.map((item) => `- ${item}`).join("\n");
}

export function pullBody(
  task: Task,
  { plan, work, review, ledger }: Built,
  ownerReview: readonly string[],
  cost: string,
): string {
  const guesses = plan.rulings.filter((ruling) => ruling.kind === "what");
  const line = ({ id, state, why, finding }: Item) =>
    `${id} \`${finding.path}:${String(finding.line)}\` (${finding.category}) ${finding.body}${why === "" ? "" : ` (${state}: ${why})`}`;
  const open = openItems(ledger);
  const asked = questions(ledger);
  const first = [
    ...(open.length === 0 ? [] : ["the reviewer's open gaps, above"]),
    ...(asked.length === 0 ? [] : ["the reviewer's questions, above"]),
  ];
  const notes = ledger.items.filter(
    ({ state }) => state === "note" || state === "declined",
  );
  return [
    `Closes #${String(task.issue)}`,
    ...(open.length === 0
      ? []
      : [
          `## Open gaps\n\nThe reviewer still found these gaps in the tests or rules after the last round.\n\n${list(open.map(line))}`,
        ]),
    ...(asked.length === 0
      ? []
      : [
          `## Is this a bug?\n\nThe reviewer says this code is wrong, but nobody has shown that it is. Please decide.\n\n${list(asked.map(line))}`,
        ]),
    work.summary,
    `## Needs your review because\n\n${list([...first, ...ownerReview])}`,
    `## Requirements\n\n${list(work.requirements.map((x) => `${x.id}: ${x.tests.join(", ")}`))}`,
    `## Behaviour the issue did not pin down\n\n${list(guesses.map((x) => `${x.what} (${x.why}; if wrong: ${x.costIfWrong})`))}`,
    `## What the plan critic found\n\n${list(plan.criticAnswers.map((x) => `${x.finding}: ${x.decision} (${x.why})`))}`,
    `## Safeguards\n\n${list(work.safeguards.map((x) => `${x.rule}: ${x.where}`))}`,
    `## Review\n\n${review.summary}\n\n${list(notes.map(line))}`,
    cost,
  ]
    .join("\n\n")
    .slice(0, 60_000);
}

/** What an attempt used, in one line. */
export function costLine(db: Db, env: Pick<Env, "mode">, task: Task): string {
  const { usd, tokens } = db.spent(task.issue, task.attempt);
  const minutes = Math.round((db.task(task.issue)?.usedMs ?? 0) / 60_000);
  return `Attempt ${String(task.attempt)} (${env.mode}): $${usd.toFixed(2)}, ${String(tokens)} tokens, ${String(minutes)} minutes.`;
}

/**
 * Tells the owner a task stopped: pushes the work so far to wip/<issue>,
 * comments on the issue and labels it. Only in `ship` mode.
 */
export async function reportStop({
  mode,
  broker,
  redact,
  task,
  state,
  reason,
  waitsForPlan,
  cost,
  worktree,
}: {
  mode: Mode;
  broker: Broker;
  redact: Redact;
  task: Task;
  state: "blocked" | "failed";
  reason: string;
  waitsForPlan: boolean;
  cost: string;
  worktree: Pick<Worktree, "push"> | undefined;
}): Promise<void> {
  if (mode !== "ship") return;
  const branch = `wip/${String(task.issue)}`;
  await worktree?.push(branch);
  const next = waitsForPlan
    ? "Add the `resume` label to approve this plan. To change it, add `stop`, comment what should change, then remove `stop` and add `resume`."
    : "To go on, comment anything the planners should know, then remove and add the `resume` label. That grants a fresh budget and time window.";
  await broker.comment(
    task.issue,
    redact(
      [
        `**${waitsForPlan ? "Waiting for you" : state.toUpperCase()}**`,
        reason.slice(0, 50_000),
        ...(worktree === undefined ? [] : [`Work so far: \`${branch}\`.`]),
        cost,
        next,
      ].join("\n\n"),
    ),
  );
  await broker.label(task.issue, {
    add: ["needs-human"],
    remove: ["factory:working"],
  });
}
