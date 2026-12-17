// A spec issue must have the shape planning and pnpm check:spec-matches-issue
// read, before the owner approves it: the template's sections, at least one
// requirement heading in Spec, no requirement written another way, and
// contracts in code blocks. Problems found here would otherwise only show
// once the approved issue's planning run fails.
import {
  ISSUE_SECTIONS,
  issueSections,
  linesOutsideCode,
  missingSections,
  REQUIREMENT_HEADING,
  scanCode,
} from "./spec-match.ts";

/** An ID such as `SHOP-1`, followed by a colon. */
const ID = /([A-Z][A-Z0-9]*-\d+):/;

/** Every problem with the shape of a spec issue's body. */
export function specIssueProblems(body: string): string[] {
  const problems: string[] = [];

  if (scanCode(body).open) {
    problems.push(
      "a code block is never closed (a line of ``` is missing), so " +
        "everything after it is read as code",
    );
  }

  for (const section of missingSections(body)) {
    problems.push(
      `the "## ${section}" section is missing (the template's sections ` +
        `are ${ISSUE_SECTIONS.map((s) => `"## ${s}"`).join(", ")})`,
    );
  }

  const { spec, contracts } = issueSections(body);
  const ids = linesOutsideCode(spec)
    .filter(({ code }) => !code)
    .map(({ line }) => REQUIREMENT_HEADING.exec(line)?.[1])
    .filter((id): id is string => id !== undefined);
  if (ids.length === 0) {
    problems.push(
      "the Spec section has no requirements: write each one as a heading, " +
        'such as "### SHOP-1: Adds an item"',
    );
  }
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) {
      problems.push(`${id} is written twice in the Spec section`);
    }
    seen.add(id);
  }

  for (const { line, code } of linesOutsideCode(spec)) {
    if (code || REQUIREMENT_HEADING.test(line)) {
      continue;
    }
    const lookalike =
      /^(?:#\s+|#{5,6}\s+|\s*(?:[-*+]\s+|\d+\.\s+)?(?:\*\*|__))(?:~~)?[A-Z][A-Z0-9]*-\d+:/.test(
        line,
      );
    const id = ID.exec(line)?.[1];
    if (lookalike && id !== undefined) {
      problems.push(
        `"${line.trim().slice(0, 60)}" looks like requirement ${id} but is ` +
          'not read as one: make it a heading, such as "### ' +
          `${id}: ..."`,
      );
    }
  }

  const contractText = contracts.replace(/<!--[\s\S]*?-->/g, "").trim();
  const hasCode = /```[^\n]*\n[\s\S]*?```/.test(contractText);
  if (contractText === "") {
    problems.push(
      'the Contracts section is empty: write "None." or each schema in a ' +
        "code block",
    );
  } else if (!hasCode && !/^none\b/i.test(contractText)) {
    problems.push(
      'the Contracts section has no code block: write "None." or put each ' +
        "schema in a ``` code block (only code blocks are compared with " +
        "the spec PR)",
    );
  }

  return problems;
}

/** Marks the lint comment, so the workflow updates it instead of adding more. */
export const LINT_MARKER = "<!-- spec-issue-lint -->";

/** The comment the spec lint workflow posts on the issue. */
export function specLintComment(problems: readonly string[]): string {
  if (problems.length === 0) {
    return [
      LINT_MARKER,
      "✓ This spec issue has the shape planning needs. It is ready for " +
        'the owner to approve with the "approved" label.',
    ].join("\n");
  }
  return [
    LINT_MARKER,
    "✗ This spec issue would fail planning once approved. Fix these " +
      "first, then edit the issue to check again:",
    "",
    ...problems.map((problem) => `- ${problem}`),
    "",
    'If the issue already has the "approved" label, remove and add it ' +
      "again after the fix.",
  ].join("\n");
}
