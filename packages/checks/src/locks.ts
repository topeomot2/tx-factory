import { matchesGlob } from "node:path";

/** Spec and test work, or implementation work. */
export type WorkKind = "spec" | "impl";

/**
 * Branches named `spec/...` carry spec and test work. Every other branch is
 * treated as implementation work, the strictest case.
 */
export function workKind(branch: string): WorkKind {
  return branch.startsWith("spec/") ? "spec" : "impl";
}

/** Changed files that the given kind of work may not touch. */
export function lockViolations({
  kind,
  changedFiles,
  locked,
}: {
  kind: WorkKind;
  changedFiles: readonly string[];
  locked: readonly string[];
}): string[] {
  if (kind === "spec") {
    return [];
  }
  return changedFiles.filter((file) =>
    locked.some((glob) => matchesGlob(file, glob)),
  );
}

/**
 * Changed files that implementation work may fill in but not rewrite: test
 * files and shared fakes, matched by `fill` and by no `hard` glob. Planning
 * leaves a todo for each requirement in them; implementation turns the
 * todos into real tests and may add lines, but may not change or remove
 * anything else (see `fillProblems`).
 */
export function fillOnlyFiles({
  changedFiles,
  fill,
  hard,
}: {
  changedFiles: readonly string[];
  fill: readonly string[];
  hard: readonly string[];
}): string[] {
  const matches = (file: string, globs: readonly string[]) =>
    globs.some((glob) => matchesGlob(file, glob));
  return changedFiles.filter(
    (file) => matches(file, fill) && !matches(file, hard),
  );
}

/** Todo calls (`it.todo(...)`, `test.fixme(..., () => {})`), over any lines. */
const TODO_CALL = /\b(?:it|test)\.(?:todo|fixme)\([\s\S]*?\);/g;

/** Import statements, which change when a filled test needs a new name. */
const IMPORT = /^import\b[\s\S]*?;[ \t]*$/gm;

/**
 * The lines of a fill-only file that implementation changed or removed.
 * Every line of `before` must still be in `after`, in order, except todo
 * calls (which become real tests), imports and blank lines. Lines may be
 * added anywhere. `after` is undefined when the file was deleted.
 */
export function fillProblems(
  before: string,
  after: string | undefined,
): string[] {
  if (after === undefined) {
    return ["deleted"];
  }
  const kept = before
    .replace(TODO_CALL, "")
    .replace(IMPORT, "")
    .split("\n")
    .filter((line) => line.trim() !== "");
  const lines = after.split("\n");
  const problems: string[] = [];
  let at = 0;
  for (const line of kept) {
    const found = lines.indexOf(line, at);
    if (found === -1) {
      problems.push(`changed or removed: ${line.trim()}`);
    } else {
      at = found + 1;
    }
  }
  return problems;
}
