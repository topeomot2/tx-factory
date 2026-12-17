// A spec PR into main closes the spec issues it carries: its description
// says "Closes #<n>" for each, so GitHub closes them when it merges.
import { specIssue } from "./hooks.ts";

/**
 * The issues a PR description closes, by GitHub's closing keywords
 * (close, closes, closed, fix, fixes, fixed, resolve, resolves, resolved),
 * in any case, before `#<n>` or `owner/repo#<n>`.
 */
export function closedIssues(body: string): number[] {
  const keyword =
    /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+(?:[\w.-]+\/[\w.-]+)?#(\d+)\b/gi;
  return [
    ...new Set([...body.matchAll(keyword)].map((match) => Number(match[1]))),
  ];
}

/** One spec file a PR changes: before (undefined if new) and after. */
export interface SpecChange {
  before: string | undefined;
  after: string | undefined;
}

/**
 * The spec issues a PR brings in: an `issue: <n>` header that a changed
 * spec has now and did not have before. A spec that keeps the issue it
 * already named brings nothing new, so later changes to it need no
 * closing line.
 */
export function issuesToClose(changes: readonly SpecChange[]): number[] {
  const issues = changes.flatMap(({ before, after }) => {
    const now = after === undefined ? undefined : specIssue(after);
    const was = before === undefined ? undefined : specIssue(before);
    return now !== undefined && now !== was ? [now] : [];
  });
  return [...new Set(issues)].sort((a, b) => a - b);
}

/** Why a PR description does not close the spec issues it brings in. */
export function closesProblems(
  toClose: readonly number[],
  body: string,
): string[] {
  const closed = new Set(closedIssues(body));
  return toClose
    .filter((issue) => !closed.has(issue))
    .map(
      (issue) =>
        `the specs name spec issue #${String(issue)}, so the description ` +
        `must say "Closes #${String(issue)}"`,
    );
}
