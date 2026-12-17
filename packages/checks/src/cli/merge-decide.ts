// What the merge workflow does with a PR (CHK-66 to CHK-69): prints JSON,
// {"action":"merge","sha","base","kind"}, {"action":"wait","reasons"} or
// {"action":"skip","reason"}. Reads the PR and the check runs on its head
// commit from GitHub; the required checks are factory.json "merge.checks".
// Run: pnpm merge:decide <pr>   (needs gh and GH_TOKEN)
import { type CheckRun, mergeAction } from "../merge.ts";
import { repository } from "./approval.ts";
import { agent, factoryList, ghApi, prArgument, prop, str } from "./github.ts";

const repo = repository();
const number = prArgument();
const [pr] = ghApi(
  `repos/${repo}/pulls/${String(number)}`,
  "{author: .user.login, head: .head.ref, base: .base.ref, sha: .head.sha, draft, state, labels: [.labels[].name]}",
);
if (str(pr, "state") !== "open") {
  console.log(JSON.stringify({ action: "skip", reason: "it is not open" }));
  process.exit();
}
const required = factoryList("merge", "checks");
if (required.length === 0) {
  console.error(
    "factory.json has no merge.checks: nothing would gate the merge",
  );
  process.exit(1);
}
const sha = str(pr, "sha");
const labels = prop(pr, "labels");
const checks: CheckRun[] = ghApi(
  `repos/${repo}/commits/${sha}/check-runs?per_page=100`,
  ".check_runs[] | {name, sha: .head_sha, status, conclusion, startedAt: .started_at, app: .app.slug}",
)
  .map((run) => ({
    name: str(run, "name"),
    sha: str(run, "sha"),
    status: str(run, "status"),
    conclusion: str(run, "conclusion") || null,
    startedAt: str(run, "startedAt"),
    app: str(run, "app"),
  }))
  // Agent review counts only from the reviewer app (also pinned by the
  // main: checks ruleset); other checks only from GitHub Actions.
  .filter((run) =>
    run.name === "Agent review"
      ? `${run.app}[bot]` === agent("reviewer")
      : run.app === "github-actions",
  );

console.log(
  JSON.stringify(
    mergeAction(
      {
        author: str(pr, "author"),
        head: str(pr, "head"),
        base: str(pr, "base"),
        sha,
        draft: prop(pr, "draft") === true,
        labels: Array.isArray(labels)
          ? labels.filter((l): l is string => typeof l === "string")
          : [],
      },
      checks,
      required,
      agent("builder"),
    ),
  ),
);
