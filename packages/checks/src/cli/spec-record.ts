// Prints the comment the approval workflow posts when the owner approves a
// spec issue: the hash of the issue body that was approved. The workflow
// posts it as the builder app; pnpm check:spec-matches-issue reads it back.
// Usage: pnpm --silent spec:record <issue>
import { bodyHash } from "../spec-match.ts";
import { issueBody } from "./issue.ts";

const issue = Number(process.argv[2]);
if (!Number.isInteger(issue) || issue <= 0) {
  console.error("Usage: pnpm spec:record <issue number>");
  process.exit(1);
}

console.log(
  [
    `approved-body: sha256:${bodyHash(issueBody(issue))}`,
    "",
    "Recorded when the owner added the `approved` label. A spec PR must " +
      "match this issue as it is now. To change it, edit the issue, then " +
      "remove and add the `approved` label again.",
  ].join("\n"),
);
