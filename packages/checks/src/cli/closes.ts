// A spec PR into main says "Closes #<n>" for every spec issue its specs
// newly name (issue: <n>), so GitHub closes the issue when the PR merges.
// Run in CI on pull requests: pnpm check:closes (CI sets PR_BODY).
// Locally: pnpm check:closes --body-file <file>
import { readFileSync } from "node:fs";
import { closesProblems } from "../closes.ts";
import { branchIssuesToClose } from "./closing.ts";
import { baseRef, report } from "./shared.ts";

const at = process.argv.indexOf("--body-file");
const file = at === -1 ? undefined : process.argv[at + 1];
const body =
  file === undefined ? process.env["PR_BODY"] : readFileSync(file, "utf8");
if (body === undefined) {
  console.log("✓ Not a pull request: no description to check");
  process.exit(0);
}

if (baseRef() !== "origin/main") {
  // GitHub closes issues only from PRs into the default branch.
  console.log(`✓ Not a PR into main (${baseRef()}): no closing line needed`);
  process.exit(0);
}

const toClose = branchIssuesToClose();

report(
  "The description does not close the spec issues this PR brings in",
  closesProblems(toClose, body),
  toClose.length === 0
    ? "No new spec issue: no closing line needed"
    : `The description closes ${toClose.map((n) => `#${String(n)}`).join(", ")}`,
);
