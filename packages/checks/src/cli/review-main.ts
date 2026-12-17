// The Agent review a PR into main gets (CHK-72): prints {"summary"} for a
// passing check, or nothing. A spec PR carries over the review of an impl
// PR merged into it when the reviewed commit has the same tree as the spec
// PR's head; otherwise the owner opening or approving the PR counts.
// Run: pnpm review:main <pr>   (needs gh and GH_TOKEN)
import { agentReviewOnMain, ownerApproved } from "../merge.ts";
import { approvers, repository } from "./approval.ts";
import { agent, ghApi, prArgument, prop, reviewsOf, str } from "./github.ts";

const repo = repository();
const number = prArgument();
const [pr] = ghApi(
  `repos/${repo}/pulls/${String(number)}`,
  "{author: .user.login, head: .head.ref, base: .base.ref, sha: .head.sha, state}",
);
if (str(pr, "state") !== "open" || str(pr, "base") !== "main") {
  process.exit();
}
const sha = str(pr, "sha");
const treeOf = (commit: string) =>
  str(
    ghApi(`repos/${repo}/git/commits/${commit}`, "{tree: .tree.sha}")[0],
    "tree",
  );

const reviewer = agent("reviewer");
const head = str(pr, "head");
const reviewed: { pr: number; tree: string }[] = [];
if (head.startsWith("spec/")) {
  const merged = ghApi(
    `repos/${repo}/pulls?state=closed&base=${encodeURIComponent(head)}&per_page=100`,
    ".[] | select(.merged_at != null) | {number, sha: .head.sha}",
  );
  for (const impl of merged) {
    const implSha = str(impl, "sha");
    const passed = ghApi(
      `repos/${repo}/commits/${implSha}/check-runs?check_name=Agent%20review&per_page=100`,
      `[.check_runs[] | select(.app.slug + "[bot]" == "${reviewer}")] | sort_by(.started_at) | last | {conclusion: (.conclusion // "")}`,
    );
    if (str(passed[0], "conclusion") === "success") {
      reviewed.push({
        pr: Number(prop(impl, "number")),
        tree: treeOf(implSha),
      });
    }
  }
}

const result = agentReviewOnMain({
  author: str(pr, "author"),
  approvers: approvers(),
  approved: ownerApproved(reviewsOf(repo, number), approvers(), sha),
  tree: treeOf(sha),
  reviewed,
});
if (result !== undefined) {
  console.log(JSON.stringify({ sha, ...result }));
}
