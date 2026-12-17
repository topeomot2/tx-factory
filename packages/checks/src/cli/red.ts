// Every todo that this branch turned into a real unit or property test has
// a red proof (red/<topic>.json, written by pnpm red:record), and the proof
// holds: re-run at the recorded commit, before the code, each new test
// fails for an acceptable reason. Run: pnpm check:red
// Integration and E2E tests are not run here (they need services and apps).
// Writes reports/red-check.json, and a table to the CI job summary.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  type FileChange,
  filesToRestore,
  parseProof,
  proofPath,
  redProblems,
  unprovenIds,
} from "../red.ts";
import { proofEntries, proofTable, runTests, testsToProve } from "./red-run.ts";
import { git, headBranch, readText, report, root } from "./shared.ts";

interface Manifest {
  locked: { hard: string[] };
}

const { files, ids, skipped } = testsToProve();
console.log(
  `- Skipped ${String(skipped)} contract and checks test IDs ` +
    "(their tests are expected to pass; see CHK-13)",
);
if (ids.size === 0) {
  console.log(
    "✓ No todo was turned into a test on this branch; no proof needed",
  );
  process.exit(0);
}

const path = proofPath(headBranch());
function fail(problem: string): never {
  report("RED check failed", [problem], "");
  process.exit(1);
}

if (!existsSync(join(root, path))) {
  fail(
    `${path} is missing. After turning the todos into tests and before ` +
      "writing code, run pnpm red:record and commit the proof.",
  );
}
const proof = parseProof(JSON.parse(readText(path)));
if (typeof proof === "string") {
  fail(`${path}: ${proof}`);
}

try {
  git("merge-base", "--is-ancestor", proof.commit, "HEAD");
} catch {
  fail(`${path}: commit ${proof.commit} is not on this branch`);
}

const unproven = unprovenIds(proof, ids);
if (unproven.length > 0) {
  fail(
    `${path} does not cover ${unproven.join(", ")}. Record the proof ` +
      "again after the last todo is filled, before any code.",
  );
}

const testsChanged = git(
  "diff",
  "--name-only",
  proof.commit,
  "HEAD",
  "--",
  ...files,
);
if (testsChanged !== "") {
  fail(
    `tests changed after the red proof was recorded: ` +
      `${testsChanged.split("\n").join(", ")}. Tests are locked once proved; ` +
      "raise a change request.",
  );
}

/** Files changed from one commit to another. */
function changesBetween(from: string, to: string): FileChange[] {
  const out = git("diff", "--name-status", "--no-renames", from, to);
  return out === ""
    ? []
    : out.split("\n").map((line) => {
        const [status = "", changed = ""] = line.split("\t");
        return { status, path: changed };
      });
}

function existsAt(commit: string, file: string): boolean {
  try {
    git("cat-file", "-e", `${commit}:${file}`);
    return true;
  } catch {
    return false;
  }
}

function restoreFrom(commit: string, paths: readonly string[]): void {
  if (paths.length > 0) {
    git("restore", `--source=${commit}`, "--worktree", "--", ...paths);
  }
}

function removeAll(paths: readonly string[]): void {
  for (const file of paths) {
    rmSync(join(root, file), { force: true });
  }
}

const manifest = JSON.parse(readText("factory.json")) as Manifest;
const head = git("rev-parse", "HEAD");
const plan = filesToRestore({
  changes: changesBetween(proof.commit, head),
  locked: [...manifest.locked.hard, "red/**"],
});
const touched = [...plan.restore, ...plan.remove];

if (
  touched.length > 0 &&
  git("status", "--porcelain", "--", ...touched) !== ""
) {
  fail(
    "RED check needs to restore files that have uncommitted changes. " +
      "Commit or stash them first.",
  );
}
console.log(
  `- Re-running RED at ${proof.commit.slice(0, 7)} (recorded ` +
    `${proof.recordedAt}): restoring ${String(plan.restore.length)} files, ` +
    `removing ${String(plan.remove.length)}`,
);

let run: ReturnType<typeof runTests>;
try {
  restoreFrom(proof.commit, plan.restore);
  removeAll(plan.remove);
  run = runTests(files);
} finally {
  // Put HEAD back exactly: files HEAD has are restored, the rest removed.
  const atHead = touched.filter((file) => existsAt(head, file));
  restoreFrom(head, atHead);
  removeAll(touched.filter((file) => !atHead.includes(file)));
}

const entries = proofEntries(ids, run.results);
mkdirSync(join(root, "reports"), { recursive: true });
writeFileSync(
  join(root, "reports/red-check.json"),
  `${JSON.stringify({ proof: path, commit: proof.commit, rerun: entries }, null, 2)}\n`,
);
const summary = process.env["GITHUB_STEP_SUMMARY"];
if (summary !== undefined && summary !== "") {
  appendFileSync(
    summary,
    `### Red proof: ${path} at ${proof.commit.slice(0, 7)}\n\n` +
      `Re-run in CI, before the code:\n\n${proofTable(entries)}`,
  );
}

report(
  "RED check failed: re-run at the proof's commit, new tests must fail " +
    "with an assertion or NotImplemented",
  [...run.suiteErrors, ...redProblems(ids, run.results)],
  `${String(ids.size)} new requirement tests failed for the right reason ` +
    `before the code (proof ${path})`,
);
