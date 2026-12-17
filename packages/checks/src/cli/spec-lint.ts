// Checks that a spec issue has the shape planning reads, before the owner
// approves it. Run: pnpm spec:lint <issue number> (needs gh), or
// pnpm spec:lint --body-file <file> for a draft issue body.
// --comment prints the comment the spec lint workflow posts instead.
import { readFileSync } from "node:fs";
import { specIssueProblems, specLintComment } from "../spec-lint.ts";
import { issueBody } from "./issue.ts";
import { report } from "./shared.ts";

const args = process.argv.slice(2);
const at = args.indexOf("--body-file");
const file = at === -1 ? undefined : args[at + 1];
const issue = args.find((arg) => /^\d+$/.test(arg));
if (file === undefined && issue === undefined) {
  console.error(
    "usage: pnpm spec:lint <issue number> | --body-file <file> [--comment]",
  );
  process.exit(2);
}

const body =
  file === undefined ? issueBody(Number(issue)) : readFileSync(file, "utf8");
const problems = specIssueProblems(body);
const name = issue === undefined ? file : `#${issue}`;

if (args.includes("--comment")) {
  console.log(specLintComment(problems));
  process.exitCode = problems.length === 0 ? 0 : 1;
} else {
  report(
    `Spec issue ${name ?? ""} would fail planning`,
    problems,
    `Spec issue ${name ?? ""} has the shape planning needs`,
  );
}
