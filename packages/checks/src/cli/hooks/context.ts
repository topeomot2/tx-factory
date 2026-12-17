// What the hook CLIs share: the paths from factory.json, the branch and
// what it is compared with, the red proof, and the check for one changed
// file. Every hook (git or agent) goes through these, so they agree.
import { existsSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import {
  approvalProblems,
  baseFor,
  editProblems,
  type Paths,
} from "../../hooks.ts";
import { parseProof, proofPath } from "../../red.ts";
import { approvalOf } from "../approval.ts";
import { git, headBranch, readText, root } from "../shared.ts";

export function manifestPaths(): Paths {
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
    hard: list(pick(locked, "hard")),
    light: list(pick(locked, "light")),
    fill: list(pick(manifest, "fill")),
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

function refExists(ref: string): boolean {
  try {
    git("rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
    return true;
  } catch {
    return false;
  }
}

export const branch = headBranch();

/**
 * The ref this branch's work is compared with: BASE_REF when set (CI),
 * else `origin/spec/<topic>` for `impl/<topic>`, else `origin/main`.
 */
export function baseRefFor(name: string): string {
  const fromEnv = process.env["BASE_REF"];
  if (fromEnv !== undefined && fromEnv !== "") {
    return fromEnv;
  }
  const base = baseFor(name);
  return refExists(base) ? base : "origin/main";
}

/** Whether this branch's red proof is committed (in HEAD). */
export function hasProof(): boolean {
  return atRef("HEAD", proofPath(branch)) !== undefined;
}

/** The test files the committed red proof covers. */
export function provedFiles(): string[] {
  const text = atRef("HEAD", proofPath(branch));
  if (text === undefined) {
    return [];
  }
  const proof = parseProof(JSON.parse(text));
  return typeof proof === "string"
    ? []
    : [...new Set(proof.results.map((result) => result.file))];
}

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
 * `linesKnown` is off for shell commands, whose new lines are unknown.
 */
export function checkEdit(
  file: string,
  after: string | undefined,
  {
    checkApproval,
    linesKnown = true,
  }: { checkApproval: boolean; linesKnown?: boolean },
): string[] {
  const problems = editProblems({
    branch,
    file,
    paths: manifestPaths(),
    proved: provedFiles(),
    // A shell command's new lines are not known: check the paths only.
    before: linesKnown ? atRef(baseRefFor(branch), file) : undefined,
    after,
  });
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
