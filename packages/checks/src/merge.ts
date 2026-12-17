// The merge workflow (phase 4): which PRs it merges, and when. It merges
// only the builder's PRs of the shape the build makes: impl/<topic> into
// spec/<topic>, then spec/<topic> into main. A PR merges when every
// required check passed on its head commit; the merge names that commit,
// so GitHub refuses it if anything was pushed since.

/** The PR fields the merge decision reads. */
export interface PullRequest {
  author: string;
  head: string;
  base: string;
  sha: string;
  draft: boolean;
  labels: readonly string[];
}

/** One check run on a commit, as the checks API reports it. */
export interface CheckRun {
  name: string;
  sha: string;
  status: string;
  conclusion: string | null;
  /** When it started (ISO 8601); the later of two runs counts. */
  startedAt?: string;
}

export type FactoryKind =
  { kind: "impl" | "spec" } | { kind: undefined; reason: string };

/** Whether a PR is the builder's impl or spec PR, or why not (CHK-66). */
export function factoryPr(
  pr: Pick<PullRequest, "author" | "head" | "base">,
  builder: string,
): FactoryKind {
  if (pr.author !== builder) {
    return { kind: undefined, reason: `${builder} did not open it` };
  }
  if (pr.head.startsWith("impl/")) {
    const spec = `spec/${pr.head.slice("impl/".length)}`;
    return pr.base === spec
      ? { kind: "impl" }
      : { kind: undefined, reason: `${pr.head} must go into ${spec}` };
  }
  if (pr.head.startsWith("spec/")) {
    return pr.base === "main"
      ? { kind: "spec" }
      : { kind: undefined, reason: `${pr.head} must go into main` };
  }
  return {
    kind: undefined,
    reason: `${pr.head} is not a factory branch (impl/ or spec/)`,
  };
}

export type MergeAction =
  | { action: "merge"; sha: string; base: string; kind: "impl" | "spec" }
  | { action: "wait"; reasons: string[] }
  | { action: "skip"; reason: string };

/** The check run that counts for a name on a commit: the latest one. */
function latest(
  checks: readonly CheckRun[],
  name: string,
  sha: string,
): CheckRun | undefined {
  let found: CheckRun | undefined;
  for (const check of checks) {
    if (check.name !== name || check.sha !== sha) continue;
    if (
      found === undefined ||
      (check.startedAt ?? "") >= (found.startedAt ?? "")
    ) {
      found = check;
    }
  }
  return found;
}

/**
 * What the merge workflow does with a PR now (CHK-66 to CHK-69): merge it
 * at its head commit, wait for the required checks, or skip it.
 */
export function mergeAction(
  pr: PullRequest,
  checks: readonly CheckRun[],
  required: readonly string[],
  builder: string,
): MergeAction {
  const factory = factoryPr(pr, builder);
  if (factory.kind === undefined) {
    return { action: "skip", reason: `not a factory PR: ${factory.reason}` };
  }
  if (pr.draft) {
    return { action: "skip", reason: "it is a draft" };
  }
  if (pr.labels.includes("needs-human")) {
    return { action: "skip", reason: "it is labelled needs-human" };
  }
  const reasons = required.flatMap((name) => {
    const check = latest(checks, name, pr.sha);
    if (check === undefined) return [`${name} has not reported`];
    if (check.status !== "completed") return [`${name} is still running`];
    if (check.conclusion !== "success") {
      return [`${name} failed (${check.conclusion ?? "no conclusion"})`];
    }
    return [];
  });
  return reasons.length > 0
    ? { action: "wait", reasons }
    : { action: "merge", sha: pr.sha, base: pr.base, kind: factory.kind };
}

/** A PR review, as the reviews API lists it, oldest first. */
export interface Review {
  author: string;
  state: string;
  commit: string;
}

/**
 * Whether an approver approved the PR's head commit (CHK-70). Each
 * approver's last approval, request for changes or dismissal is their
 * decision; comments do not change it. A request for changes from any
 * approver outweighs an approval.
 */
export function ownerApproved(
  reviews: readonly Review[],
  approvers: readonly string[],
  sha: string,
): boolean {
  const decisive = new Set(["APPROVED", "CHANGES_REQUESTED", "DISMISSED"]);
  const decisions = new Map<string, Review>();
  for (const review of reviews) {
    if (approvers.includes(review.author) && decisive.has(review.state)) {
      decisions.set(review.author, review);
    }
  }
  const last = [...decisions.values()];
  return (
    last.some((r) => r.state === "APPROVED" && r.commit === sha) &&
    !last.some((r) => r.state === "CHANGES_REQUESTED")
  );
}

export interface Verdict {
  pass: boolean;
  reason: string;
}

/** Whether Owner review passes, or what it waits for (CHK-71). */
export function ownerReviewVerdict(input: {
  matched: boolean;
  author: string;
  approvers: readonly string[];
  approved: boolean;
}): Verdict {
  const who = input.approvers.map((a) => `\`${a}\``).join(", ");
  if (!input.matched) {
    return { pass: true, reason: "No owner review rule matched." };
  }
  if (input.approved) {
    return {
      pass: true,
      reason: `An approver (${who}) approved the latest commit.`,
    };
  }
  if (input.approvers.includes(input.author)) {
    return {
      pass: true,
      reason: `The owner (\`${input.author}\`) opened this PR, so only the owner merges it.`,
    };
  }
  return {
    pass: false,
    reason: `Waiting for an approver (${who}) to approve the latest commit.`,
  };
}

/**
 * The Agent review a PR into main gets, if any (CHK-72): carried over
 * from an impl PR whose reviewed commit has the same tree, or given by
 * the owner opening or approving it. Undefined means none: the PR waits.
 */
export function agentReviewOnMain(input: {
  author: string;
  approvers: readonly string[];
  approved: boolean;
  tree: string;
  reviewed: readonly { pr: number; tree: string }[];
}): { summary: string } | undefined {
  const same = input.reviewed.find((r) => r.tree === input.tree);
  if (same !== undefined) {
    return {
      summary: `Carried over from impl PR #${String(same.pr)}: its Agent review passed on a commit with the same tree as this PR's head.`,
    };
  }
  if (input.approvers.includes(input.author)) {
    return {
      summary: `Opened by the owner (\`${input.author}\`), who reviews and merges it by hand.`,
    };
  }
  if (input.approved) {
    return { summary: "Approved by the owner at its latest commit." };
  }
  return undefined;
}
