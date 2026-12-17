// A spec PR says what the owner approved: for each spec issue its changed
// specs name, the requirements it adds or changes match the issue's Spec
// section, its contract changes match the Contracts section, and the issue
// is unchanged since the approval was recorded.
// Run in CI on pull requests: pnpm check:spec-matches-issue
import { specIssue } from "../hooks.ts";
import { workKind } from "../locks.ts";
import {
  approvalCurrentProblems,
  contractMatchProblems,
  issueSections,
  recordedBodyHash,
  requirementTexts,
  specMatchProblems,
} from "../spec-match.ts";
import { atRef } from "./hooks/context.ts";
import { builderLogin, issueBody, issueComments } from "./issue.ts";
import {
  baseRef,
  changedFiles,
  headBranch,
  readText,
  report,
} from "./shared.ts";

const branch = headBranch();
if (workKind(branch) !== "spec") {
  console.log(`✓ Branch "${branch}" is not spec work: nothing to match`);
  process.exit(0);
}

const changed = changedFiles("ACMR");
const specs = changed.filter(
  (path) =>
    /^specs\/.+\.md$/.test(path) &&
    !path.startsWith("specs/_templates/") &&
    path !== "specs/README.md",
);

/** Requirements each issue's specs add or change on this branch. */
const byIssue = new Map<number, Map<string, string>>();
for (const path of specs) {
  const after = readText(path);
  const issue = specIssue(after);
  if (issue === undefined) {
    continue;
  }
  const before = requirementTexts(atRef(baseRef(), path) ?? "");
  const requirements = byIssue.get(issue) ?? new Map<string, string>();
  for (const [id, text] of requirementTexts(after)) {
    if (before.get(id) !== text) {
      requirements.set(id, text);
    }
  }
  byIssue.set(issue, requirements);
}

if (byIssue.size === 0) {
  console.log("✓ No changed spec names a spec issue: nothing to match");
  process.exit(0);
}

const contracts = changed
  .filter(
    (path) =>
      path.startsWith("packages/contracts/") &&
      path.endsWith(".ts") &&
      !path.endsWith(".test.ts"),
  )
  .map(readText);

const problems: string[] = [];
for (const [issue, requirements] of byIssue) {
  const body = issueBody(issue);
  const sections = issueSections(body);
  const found = [
    ...specMatchProblems(requirementTexts(sections.spec), requirements),
    ...contractMatchProblems(sections.contracts, contracts),
    ...approvalCurrentProblems(
      body,
      recordedBodyHash(issueComments(issue), builderLogin()),
    ),
  ];
  problems.push(...found.map((problem) => `#${String(issue)}: ${problem}`));
}

report(
  "This spec PR does not match what the owner approved on its spec issue",
  problems,
  `The spec PR matches ${[...byIssue.keys()]
    .map((n) => `#${String(n)}`)
    .join(", ")} as approved`,
);
