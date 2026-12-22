// Owner review (CHK-70, CHK-71): whether an approver approved a PR's
// head commit, and what the Owner review check says.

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
