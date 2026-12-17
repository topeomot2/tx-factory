// Before planning writes a spec PR for a spec issue, check that the owner
// approved it: the last change to the issue's "approved" label added it,
// and an approver (factory.json "approvers") made that change. Any agent
// can run it. Run: pnpm spec:approved <issue number>
// Needs the GitHub CLI (gh), signed in.
import { approvalOf } from "./approval.ts";

const issue = process.argv[2] ?? "";
if (!/^\d+$/.test(issue)) {
  console.error("usage: pnpm spec:approved <issue number>");
  process.exit(2);
}

const approval = approvalOf(Number(issue));
if (approval.approved) {
  console.log(`✓ Issue #${issue} is approved by ${approval.by}`);
} else {
  console.error(
    `✗ Issue #${issue} is not approved: ${approval.reason}. Do not write ` +
      "its spec PR or tests yet.",
  );
  process.exitCode = 1;
}
