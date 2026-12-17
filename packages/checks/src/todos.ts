import type { WorkKind } from "./locks.ts";

/** A requirement ID such as `HEALTH-1`. */
const ID = String.raw`[A-Z][A-Z0-9]*-\d+`;

/**
 * A todo marks a requirement whose test is not written yet: `it.todo` or
 * `test.todo` (Vitest), or `test.fixme` with an empty body (Playwright).
 */
const TODO_MEMBER = /\.(?:todo|fixme)\b/;

/** Requirement IDs a test file names, split into real tests and todos. */
export interface TestIds {
  real: string[];
  todo: string[];
}

/**
 * Reads the requirement IDs that test names start with, and whether each
 * test is real or a todo. An ID named by both a todo and a real test (for
 * example in an `it.each`) counts as real.
 */
export function testIds(source: string): TestIds {
  const testName = new RegExp(
    String.raw`(?:\b((?:it|test|describe)(?:\.\w+)*)|\))\(\s*["'\`](${ID}):`,
    "g",
  );
  const real = new Set<string>();
  const todo = new Set<string>();
  for (const match of source.matchAll(testName)) {
    const id = match[2] ?? "";
    if (TODO_MEMBER.test(match[1] ?? "")) {
      todo.add(id);
    } else {
      real.add(id);
    }
  }
  return {
    real: [...real],
    todo: [...todo].filter((id) => !real.has(id)),
  };
}

/** The full titles of the todo tests in one test file. */
export function todoTitles(source: string): string[] {
  const todoCall = /\b(?:it|test)\.(?:todo|fixme)\(\s*(["'`])(.*?)\1/gs;
  return [...source.matchAll(todoCall)].map((match) => match[2] ?? "");
}

/**
 * The requirement IDs that a test file turned into real tests: real now,
 * and not real before (a todo, or no test at all). These need a red proof.
 * `before` is undefined for a new file.
 */
export function idsToProve(
  before: string | undefined,
  after: string,
): string[] {
  const wasReal = new Set(before === undefined ? [] : testIds(before).real);
  return testIds(after).real.filter((id) => !wasReal.has(id));
}

/**
 * Todos may stay only on a spec PR that is still a draft: planning has
 * written the behaviours, and implementation has not filled them yet. They
 * block everything else: implementation PRs, a spec PR marked ready, and
 * `main`.
 */
export function todosAllowed({
  kind,
  draft,
}: {
  kind: WorkKind;
  draft: boolean;
}): boolean {
  return kind === "spec" && draft;
}
