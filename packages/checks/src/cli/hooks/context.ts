// What the hook CLIs share: the locks from factory.json, the branch, and
// the check for one changed file. Every hook (git or agent) goes through
// these, so they agree.
import { existsSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { approvalProblems, editProblems } from "../../hooks.ts";
import type { Locks } from "../../locks.ts";
import { approvalOf } from "../approval.ts";
import { git, headBranch, readText, root } from "../shared.ts";

/** factory.json "locked": what each role may not change. */
export function manifestLocks(): Locks {
  const manifest: unknown = JSON.parse(readText("factory.json"));
  const list = (value: unknown): string[] =>
    Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
  const pick = (value: unknown, key: string): unknown =>
    typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)[key]
      : undefined;
  const locked = pick(manifest, "locked");
  return {
    planner: list(pick(locked, "planner")),
    implementer: list(pick(locked, "implementer")),
  };
}

/** `git show <ref>:<file>`, or undefined when the file is not there. */
export function atRef(ref: string, file: string): string | undefined {
  try {
    return git("show", `${ref}:${file}`);
  } catch {
    return undefined;
  }
}

export const branch = headBranch();

/**
 * A path as the repo sees it (relative, with forward slashes), or
 * undefined when it is outside the repo.
 */
export function repoPath(path: string, cwd = root): string | undefined {
  const full = isAbsolute(path) ? path : resolve(cwd, path);
  const inRepo = relative(root, full);
  if (inRepo === "" || inRepo.startsWith("..") || isAbsolute(inRepo)) {
    return undefined;
  }
  return inRepo.split(sep).join("/");
}

/**
 * Why changing `file` to `after` (undefined: deleted) breaks the rules on
 * this branch. Also refuses approving a spec, which only the owner does.
 * `checkApproval` is off in git hooks, where the owner commits approvals.
 */
export function checkEdit(
  file: string,
  after: string | undefined,
  { checkApproval }: { checkApproval: boolean },
): string[] {
  const problems = editProblems({ branch, file, locks: manifestLocks() });
  if (checkApproval && file.startsWith("specs/") && after !== undefined) {
    const before = existsSync(resolve(root, file))
      ? readText(file)
      : (atRef("HEAD", file) ?? "");
    problems.push(
      ...approvalProblems(
        before,
        after,
        (issue) => approvalOf(issue).approved,
      ).map((problem) => `${file}: ${problem}`),
    );
  }
  return problems;
}
