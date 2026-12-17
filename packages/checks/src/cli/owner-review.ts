// Owner review: lists the ownerReview rules in factory.json that a PR
// matches, and writes the comment the workflow posts. Given the PR, it also
// writes whether the check passes (CHK-71); owner-review.yml fails while it
// does not. This CLI fails only when the rules themselves are wrong.
// Run: pnpm check:owner-review
//   DIFF_RANGE  commits to compare (default: <BASE_REF>...HEAD)
//   PR_BODY     the PR description (for its "Closes #n" / "Part of #n")
//   PR_LABELS   the PR's labels, comma-separated
//   PR_NUMBER, PR_AUTHOR, HEAD_SHA  the PR, who opened it, its head commit
// Writes reports/owner-review.md and reports/owner-review.json.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  labelMatch,
  linkedIssues,
  ownerReviewComment,
  ownerReviewRules,
  parseDiff,
  ruleMatches,
  sizeMatch,
} from "../owner-review.ts";
import { ownerApproved, ownerReviewVerdict } from "../merge.ts";
import { approvers, repository } from "./approval.ts";
import { reviewsOf } from "./github.ts";
import { baseRef, git, readText, report, root } from "./shared.ts";

const rules = ownerReviewRules(JSON.parse(readText("factory.json")));
if (!rules.ok) {
  report("factory.json ownerReview is not valid", rules.problems, "");
  process.exit();
}

const range = process.env["DIFF_RANGE"] ?? `${baseRef()}...HEAD`;
const changes = parseDiff(git("diff", "--no-color", "--no-ext-diff", range));

const labels = (process.env["PR_LABELS"] ?? "")
  .split(",")
  .map((label) => label.trim())
  .filter((label) => label !== "");

function issueLabels(issue: number): string[] {
  try {
    return execFileSync(
      "gh",
      [
        "api",
        `repos/${repository()}/issues/${String(issue)}/labels`,
        "--jq",
        ".[].name",
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    )
      .split("\n")
      .filter((label) => label !== "");
  } catch {
    console.error(`  (could not read the labels of #${String(issue)})`);
    return [];
  }
}

const issues = new Map(
  linkedIssues(process.env["PR_BODY"] ?? "").map((issue) => [
    issue,
    issueLabels(issue),
  ]),
);

const matches = [
  ...ruleMatches(rules.value.rules, changes),
  ...sizeMatch(rules.value.size, changes),
  ...labelMatch(labels, issues),
];
const prNumber = Number(process.env["PR_NUMBER"] ?? "");
const headSha = process.env["HEAD_SHA"] ?? "";
const verdict = ownerReviewVerdict({
  matched: matches.length > 0,
  author: process.env["PR_AUTHOR"] ?? "",
  approvers: approvers(),
  approved:
    Number.isInteger(prNumber) && prNumber > 0 && headSha !== ""
      ? ownerApproved(reviewsOf(repository(), prNumber), approvers(), headSha)
      : false,
});
const comment = ownerReviewComment(matches);
const reports = join(root, "reports");
mkdirSync(reports, { recursive: true });
writeFileSync(join(reports, "owner-review.md"), comment);
writeFileSync(
  join(reports, "owner-review.json"),
  JSON.stringify(
    {
      matched: matches.length > 0,
      pass: verdict.pass,
      reason: verdict.reason,
      rules: [...new Set(matches.map((m) => m.rule))],
      matches,
    },
    null,
    2,
  ),
);
console.log(comment);
console.log(`${verdict.pass ? "✓" : "✗"} ${verdict.reason}`);
