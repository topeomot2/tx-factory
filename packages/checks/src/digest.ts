// The weekly digest (phase 4): PRs that merged without an approver, so
// the owner can take a quick look after the fact.

/** A PR merged in the digest's week. */
export interface MergedPr {
  number: number;
  title: string;
  url: string;
  mergedBy: string;
  /** Everyone who approved it at any point. */
  approvedBy: readonly string[];
}

/**
 * The digest issue's body, listing the PRs no approver approved or
 * merged; undefined when every merged PR had one (CHK-74).
 */
export function digestBody(
  prs: readonly MergedPr[],
  approvers: readonly string[],
  week: { from: string; to: string },
): string | undefined {
  const without = prs.filter(
    (pr) =>
      !approvers.includes(pr.mergedBy) &&
      !pr.approvedBy.some((login) => approvers.includes(login)),
  );
  if (without.length === 0) {
    return undefined;
  }
  return [
    `PRs merged from ${week.from} to ${week.to}: ${String(without.length)} of ${String(prs.length)} merged PRs had no approver (${approvers.map((a) => `\`${a}\``).join(", ")}) approve or merge them.`,
    "",
    ...without.map(
      (pr) =>
        `- [#${String(pr.number)}](${pr.url}) ${pr.title} (merged by \`${pr.mergedBy}\`)`,
    ),
    "",
    "Take a quick look after the fact. Close this issue once you have.",
    "",
  ].join("\n");
}
