// Implementation work may not change locked paths (factory.json "locked"),
// and may only fill in fill-only paths (factory.json "fill": test files and
// shared fakes): turn todos into tests and add lines, never change or
// remove a line that was there. Run in CI on pull requests: pnpm check:locks
import {
  fillOnlyFiles,
  fillProblems,
  lockViolations,
  workKind,
} from "../locks.ts";
import {
  baseRef,
  changedFiles,
  git,
  headBranch,
  readText,
  report,
} from "./shared.ts";

interface Manifest {
  locked: { hard: string[]; light: string[] };
  fill: string[];
}

const manifest = JSON.parse(readText("factory.json")) as Manifest;
const branch = headBranch();
const kind = workKind(branch);
const changed = changedFiles();
const deleted = new Set(changedFiles("D"));
const fill =
  kind === "impl"
    ? fillOnlyFiles({
        changedFiles: changed,
        fill: manifest.fill,
        hard: manifest.locked.hard,
      })
    : [];

const violations = lockViolations({
  kind,
  changedFiles: changed.filter((file) => !fill.includes(file)),
  locked: [...manifest.locked.hard, ...manifest.locked.light],
});

function atBase(file: string): string {
  try {
    return git("show", `${baseRef()}:${file}`);
  } catch {
    return ""; // New file: every line is added.
  }
}

const fillViolations = fill.flatMap((file) =>
  fillProblems(
    atBase(file),
    deleted.has(file) ? undefined : readText(file),
  ).map((problem) => `${file}: ${problem}`),
);

// A branch named neither spec/ nor impl/ (a person's or a chat agent's)
// counts as implementation work. Say so, and how to fix it, since that is
// almost always a rule or spec change on the wrong branch name.
const title = branch.startsWith("impl/")
  ? `Branch "${branch}" is implementation work but changes locked files, or ` +
    "changes test lines other than todos. Raise a change request instead, " +
    "or do this on a spec/ branch."
  : `Branch "${branch}" is not named spec/<topic> or impl/<topic>, so it ` +
    "counts as implementation work, which may not change locked files. " +
    "Rule, spec and factory changes go on a spec/<topic> branch: run " +
    "`git branch -m spec/<topic>`, push that branch and open the PR from it.";

report(
  title,
  [...violations, ...fillViolations],
  `Branch "${branch}" (${kind} work) respects the locks`,
);
