import { matchesGlob } from "node:path";

/**
 * The kind of work a branch carries. `spec/<topic>` is the owner's rule and
 * check work, which may change anything. `task/<issue>` is a factory task,
 * planned and built by the orchestrator's roles. Any other branch is a
 * person's or a chat agent's change, the strictest case.
 */
export type WorkKind = "rules" | "task" | "other";

export function workKind(branch: string): WorkKind {
  if (branch.startsWith("spec/")) {
    return "rules";
  }
  return /^task\/\d+$/.test(branch) ? "task" : "other";
}

/** What each role may not change (`factory.json` "locked"). */
export interface Locks {
  /** Locked for every role: the rules and the checks. */
  planner: readonly string[];
  /** Also locked for the implementer: specs and contracts. */
  implementer: readonly string[];
}

/** The implementer owns every test, also beside a locked contract. */
const IMPLEMENTER_OWNS = ["packages/contracts/**/*.test.ts"];

const matches = (file: string, globs: readonly string[]) =>
  globs.some((glob) => matchesGlob(file, glob));

/** Whether `role` may not change `file`. */
export function lockedFor(
  role: "planner" | "implementer",
  file: string,
  locks: Locks,
): boolean {
  if (matches(file, locks.planner)) {
    return true;
  }
  return (
    role === "implementer" &&
    matches(file, locks.implementer) &&
    !matches(file, IMPLEMENTER_OWNS)
  );
}

/**
 * The subject of the commit the orchestrator makes once the owner's approval
 * is recorded in a task's specs (`packages/orchestrator/src/task.ts`). The
 * planner's work comes before it, the implementer's after it.
 */
export const APPROVAL_COMMIT =
  /^Record the owner's approval of #\d+ in its specs$/;

/**
 * Changed files that break the locks. Rule work may change anything. A
 * task may never change the rules, and may change specs and contracts only
 * while planning: `sinceApproval` lists the files changed after its last
 * approval commit (every changed file when it has none), and those may not
 * be specs or contracts. Other work may change neither.
 */
export function lockViolations({
  kind,
  changedFiles,
  sinceApproval,
  locks,
}: {
  kind: WorkKind;
  changedFiles: readonly string[];
  sinceApproval: readonly string[];
  locks: Locks;
}): string[] {
  switch (kind) {
    case "rules":
      return [];
    case "task":
      return [
        ...new Set([
          ...changedFiles.filter((file) => lockedFor("planner", file, locks)),
          ...sinceApproval.filter((file) =>
            lockedFor("implementer", file, locks),
          ),
        ]),
      ];
    case "other":
      return changedFiles.filter((file) =>
        lockedFor("implementer", file, locks),
      );
  }
}
