// Implementation work, step 2: after turning the todos into real tests and
// committing them, and before writing any code, record that the new tests
// fail for the right reason. Run: pnpm red:record
// Writes red/<topic>.json; commit it. CI (pnpm check:red) re-runs the tests
// at the recorded commit to confirm the proof.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { proofPath, type RedProof, redProblems } from "../red.ts";
import { proofEntries, runTests, testsToProve } from "./red-run.ts";
import { git, headBranch, report, root } from "./shared.ts";

if (git("status", "--porcelain") !== "") {
  console.error(
    "✗ Commit the filled tests first: the proof names the commit whose " +
      "tests failed, so the working tree must be clean.",
  );
  process.exit(1);
}

const { files, ids } = testsToProve();
if (ids.size === 0) {
  console.log(
    "✓ No todo was turned into a test on this branch; no proof needed",
  );
  process.exit(0);
}

const { results, suiteErrors } = runTests(files);
const problems = [...suiteErrors, ...redProblems(ids, results)];
if (problems.length > 0) {
  report(
    "No proof written: new tests must fail with an assertion or " +
      "NotImplemented before the code exists. Fix the tests (or the stub) " +
      "and run this again.",
    problems,
    "",
  );
  process.exit(1);
}

const path = proofPath(headBranch());
const proof: RedProof = {
  commit: git("rev-parse", "HEAD"),
  recordedAt: new Date().toISOString(),
  results: proofEntries(ids, results),
};
mkdirSync(dirname(join(root, path)), { recursive: true });
writeFileSync(join(root, path), `${JSON.stringify(proof, null, 2)}\n`);
execFileSync("pnpm", ["exec", "prettier", "--write", path], {
  cwd: root,
  stdio: "ignore",
});

console.log(
  `✓ ${String(proof.results.length)} tests for ${String(ids.size)} ` +
    `requirements fail for the right reason. Proof written to ${path}.\n` +
    `  Commit it now, before any code: git add ${path} && ` +
    `git commit -m "Red proof"`,
);
