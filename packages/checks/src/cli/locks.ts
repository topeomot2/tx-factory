// Each kind of work changes only what its role may (factory.json "locked"):
// rule work (spec/<topic>) anything; a factory task (task/<issue>) never
// the rules, and specs and contracts only before its approval commit; any
// other branch neither. Run in CI on pull requests: pnpm check:locks
import {
  APPROVAL_COMMIT,
  type Locks,
  lockViolations,
  workKind,
} from "../locks.ts";
import { baseRef, changedFiles, git, headBranch, report } from "./shared.ts";
import { manifestLocks } from "./hooks/context.ts";

const branch = headBranch();
const kind = workKind(branch);
const locks: Locks = manifestLocks();
const changed = changedFiles();

/** Lines of git output, without the empty ones. */
const lines = (...args: string[]) =>
  git(...args)
    .split("\n")
    .filter((line) => line !== "");

/**
 * The files this branch's own commits changed after its last approval
 * commit; every changed file when it has none. Commits main brought in
 * (CI checks out the PR merged into main) are left out.
 */
function changedSinceApproval(): string[] {
  const approval = lines(
    "log",
    "--no-merges",
    "--format=%H %s",
    `${baseRef()}..HEAD`,
  ).find((line) => APPROVAL_COMMIT.test(line.slice(line.indexOf(" ") + 1)));
  if (approval === undefined) {
    return changed;
  }
  const sha = approval.slice(0, approval.indexOf(" "));
  return [
    ...new Set(
      lines(
        "log",
        "--no-merges",
        "--name-only",
        "--format=",
        `${sha}..HEAD`,
        "--not",
        baseRef(),
      ),
    ),
  ];
}

const violations = lockViolations({
  kind,
  changedFiles: changed,
  sinceApproval: kind === "task" ? changedSinceApproval() : [],
  locks,
});

const title = {
  rules: "",
  task:
    `Task branch "${branch}" changes the rules or checks, or changes specs ` +
    "or contracts after its approval commit. The planner may change specs " +
    "and contracts; nobody on a task changes the rules.",
  other:
    `Branch "${branch}" changes locked files. Rule, check, spec and ` +
    "contract changes go on a spec/<topic> branch: run " +
    "`git branch -m spec/<topic>`, push that branch and open the PR from it.",
}[kind];

report(
  title,
  violations,
  `Branch "${branch}" (${kind} work) respects the locks`,
);
