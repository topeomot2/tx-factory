// The broker's rules, as pure functions: which branches the orchestrator may
// push, which labels count as the owner's controls, and when a PR may merge.
// No I/O here, so every rule is tested directly (policy.test.ts).

/** One labeled or unlabeled event on an issue, oldest first. */
export interface LabelEvent {
  event: string;
  actor: string;
  label: string | undefined;
  /** GitHub's event id, recorded so every decision names its source. */
  id?: number;
}

/** The labels on an issue now, each with who added it last. */
export function currentLabels(
  events: readonly LabelEvent[],
): Map<string, LabelEvent> {
  const labels = new Map<string, LabelEvent>();
  for (const event of events) {
    if (event.label === undefined) continue;
    if (event.event === "labeled") {
      labels.set(event.label, event);
    } else if (event.event === "unlabeled") {
      labels.delete(event.label);
    }
  }
  return labels;
}

export const APPROVED = "approved";

/** Whether an owner added the `approved` label, and it is still there. */
export function ownerApproved(
  events: readonly LabelEvent[],
  owners: readonly string[],
): boolean {
  const added = currentLabels(events).get(APPROVED);
  return added !== undefined && owners.includes(added.actor);
}

/** A task branch: `<prefix>/<issue>`, e.g. `task/42`. */
export interface TaskBranch {
  prefix: string;
  issue: number;
}

/** The task branch a branch name stands for, or undefined if none. */
export function parseTaskBranch(
  branch: string,
  prefixes: readonly string[],
): TaskBranch | undefined {
  const match = /^([a-z][a-z0-9-]*)\/([1-9]\d{0,8})$/.exec(branch);
  if (match?.[1] === undefined || match[2] === undefined) return undefined;
  if (!prefixes.includes(match[1])) return undefined;
  return { prefix: match[1], issue: Number(match[2]) };
}

/** One ref update in a push: `<old> <new> <ref>`. */
export interface RefUpdate {
  oldSha: string;
  newSha: string;
  ref: string;
}

const ZERO = /^0+$/;

export type RefCheck =
  { ok: true; branch: TaskBranch } | { ok: false; reason: string };

/**
 * Whether one ref update may go through, before the issue is checked: only
 * a branch named `<prefix>/<issue>` for an allowed prefix, never a tag, and
 * never a deletion. The caller then checks the owner approved that issue.
 */
export function checkRefUpdate(
  update: RefUpdate,
  prefixes: readonly string[],
): RefCheck {
  if (!update.ref.startsWith("refs/heads/")) {
    return { ok: false, reason: `${update.ref} is not a branch` };
  }
  if (ZERO.test(update.newSha)) {
    return { ok: false, reason: `deleting ${update.ref} is not allowed` };
  }
  const name = update.ref.slice("refs/heads/".length);
  const branch = parseTaskBranch(name, prefixes);
  if (branch === undefined) {
    return {
      ok: false,
      reason:
        `${name} is not a task branch ` +
        `(${prefixes.map((p) => `${p}/<issue>`).join(", ")})`,
    };
  }
  return { ok: true, branch };
}

/** Autonomy levels, from most to least owner involvement. */
export const AUTONOMY = ["ask", "review", "full"] as const;
export type Autonomy = (typeof AUTONOMY)[number];

/** Raising autonomy to `full` counts only with this label from an owner too. */
export const CONFIRM_FULL = "autonomy:confirm-full";

/** A control the owner set, and the label event it came from. */
export interface Accepted<T> {
  value: T;
  by: string;
  eventId: number | undefined;
}

export interface Controls {
  approved: Accepted<true> | undefined;
  resume: Accepted<true> | undefined;
  stop: Accepted<true> | undefined;
  /** Minutes of wall-clock time. */
  time: Accepted<number> | undefined;
  /** Whole US dollars. */
  budget: Accepted<number> | undefined;
  autonomy: Accepted<Autonomy> | undefined;
  /** Control-looking labels that do not count, and why. */
  ignored: { label: string; actor: string; reason: string }[];
}

export interface ControlCaps {
  maxTimeMinutes: number;
  maxBudgetUsd: number;
}

const FLAGS = ["approved", "resume", "stop"] as const;
type Flag = (typeof FLAGS)[number];

function isFlag(label: string): label is Flag {
  return (FLAGS as readonly string[]).includes(label);
}

function isAutonomy(value: string): value is Autonomy {
  return (AUTONOMY as readonly string[]).includes(value);
}

/** `time:90m` or `time:4h` -> minutes; undefined if it is not that shape. */
export function parseTime(label: string): number | undefined {
  const match = /^time:([1-9]\d{0,3})([mh])$/.exec(label);
  if (match?.[1] === undefined) return undefined;
  const amount = Number(match[1]);
  return match[2] === "h" ? amount * 60 : amount;
}

/** `budget:25` -> 25 (US dollars); undefined if it is not that shape. */
export function parseBudget(label: string): number | undefined {
  const match = /^budget:([1-9]\d{0,5})$/.exec(label);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

/**
 * The controls the owner set on an issue (approved, resume, stop, time:,
 * budget:, autonomy:). Only labels an owner added count. Values are parsed
 * strictly and capped; two labels of one kind cancel each other, because
 * the broker will not guess which one the owner meant. `autonomy:full`
 * counts only if the owner also added `autonomy:confirm-full`.
 */
export function parseControls(
  events: readonly LabelEvent[],
  owners: readonly string[],
  caps: ControlCaps,
): Controls {
  const controls: Controls = {
    approved: undefined,
    resume: undefined,
    stop: undefined,
    time: undefined,
    budget: undefined,
    autonomy: undefined,
    ignored: [],
  };
  const ignore = (event: LabelEvent, label: string, reason: string) => {
    controls.ignored.push({ label, actor: event.actor, reason });
  };
  const byKind = new Map<string, [string, LabelEvent][]>();
  for (const [label, event] of currentLabels(events)) {
    const kind = isFlag(label)
      ? label
      : /^(time|budget|autonomy):/.exec(label)?.[1];
    if (kind === undefined || label === CONFIRM_FULL) continue;
    if (!owners.includes(event.actor)) {
      ignore(event, label, `added by ${event.actor}, who is not an owner`);
      continue;
    }
    byKind.set(kind, [...(byKind.get(kind) ?? []), [label, event]]);
  }
  const accept = <T>(value: T, event: LabelEvent): Accepted<T> => ({
    value,
    by: event.actor,
    eventId: event.id,
  });
  for (const [kind, found] of byKind) {
    if (found.length > 1) {
      for (const [label, event] of found) {
        ignore(event, label, `more than one ${kind}: label`);
      }
      continue;
    }
    const [label, event] = found[0] ?? [];
    if (label === undefined || event === undefined) continue;
    if (isFlag(label)) {
      controls[label] = accept(true, event);
    } else if (kind === "time") {
      const minutes = parseTime(label);
      if (minutes === undefined) {
        ignore(event, label, "not time:<n>m or time:<n>h");
      } else if (minutes > caps.maxTimeMinutes) {
        ignore(event, label, `over the cap of ${String(caps.maxTimeMinutes)}m`);
      } else {
        controls.time = accept(minutes, event);
      }
    } else if (kind === "budget") {
      const dollars = parseBudget(label);
      if (dollars === undefined) {
        ignore(event, label, "not budget:<whole dollars>");
      } else if (dollars > caps.maxBudgetUsd) {
        ignore(event, label, `over the cap of $${String(caps.maxBudgetUsd)}`);
      } else {
        controls.budget = accept(dollars, event);
      }
    } else {
      const level = label.slice("autonomy:".length);
      if (!isAutonomy(level)) {
        ignore(event, label, `not one of ${AUTONOMY.join(", ")}`);
      } else if (level === "full" && !confirmedFull(events, owners)) {
        ignore(event, label, `needs ${CONFIRM_FULL} from an owner too`);
      } else {
        controls.autonomy = accept(level, event);
      }
    }
  }
  return controls;
}

function confirmedFull(
  events: readonly LabelEvent[],
  owners: readonly string[],
): boolean {
  const confirm = currentLabels(events).get(CONFIRM_FULL);
  return confirm !== undefined && owners.includes(confirm.actor);
}

/** One check run on a commit, as the checks API reports it. */
export interface CheckRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
}

/**
 * The required checks that are not green on a commit: each name's latest
 * run (highest id) must have completed with success. Empty means green.
 */
export function failingChecks(
  runs: readonly CheckRun[],
  required: readonly string[],
): string[] {
  return required.flatMap((name) => {
    const latest = runs
      .filter((run) => run.name === name)
      .reduce<CheckRun | undefined>(
        (best, run) => (best === undefined || run.id > best.id ? run : best),
        undefined,
      );
    if (latest === undefined) return [`${name}: has not run`];
    if (latest.status !== "completed") return [`${name}: ${latest.status}`];
    return latest.conclusion === "success"
      ? []
      : [`${name}: ${latest.conclusion ?? "no conclusion"}`];
  });
}

/** The PR fields a merge decision reads. */
export interface PullFacts {
  state: string;
  draft: boolean;
  base: string;
  head: string;
  headRepo: string | undefined;
  headSha: string;
}

/**
 * Why a PR may not merge at `sha` before its checks are read: it must be an
 * open, non-draft PR from a task branch in this repository into the base
 * branch, and its head must be exactly `sha`. Empty means it may.
 */
export function mergeProblems(
  pr: PullFacts,
  sha: string,
  rules: { repo: string; base: string; prefixes: readonly string[] },
): string[] {
  const problems: string[] = [];
  if (pr.state !== "open") problems.push(`the PR is ${pr.state}`);
  if (pr.draft) problems.push("the PR is a draft");
  if (pr.base !== rules.base) {
    problems.push(`it goes into ${pr.base}, not ${rules.base}`);
  }
  if (pr.headRepo !== rules.repo) {
    problems.push("its branch is not in this repository");
  }
  if (parseTaskBranch(pr.head, rules.prefixes) === undefined) {
    problems.push(`${pr.head} is not a task branch`);
  }
  if (pr.headSha !== sha) {
    problems.push(`its head is ${pr.headSha}, not ${sha}`);
  }
  return problems;
}

/** Patterns of secrets that must never be posted (factory.json "secrets"). */
const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{20,}/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
];

/**
 * Whether text holds a secret: one of the known shapes, or any of the
 * broker's own secrets verbatim. Comments and PR bodies are checked before
 * they are posted.
 */
export function holdsSecret(text: string, known: readonly string[]): boolean {
  return (
    SECRET_PATTERNS.some((pattern) => pattern.test(text)) ||
    known.some((secret) => secret.length >= 8 && text.includes(secret))
  );
}
