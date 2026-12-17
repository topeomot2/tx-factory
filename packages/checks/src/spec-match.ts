// A spec PR must say what the owner approved on its spec issue: the same
// requirements, the same contracts, and an issue body unchanged since the
// owner added the "approved" label (recorded by the approval workflow).
import { createHash } from "node:crypto";

/** The Spec and Contracts sections of a spec issue's body. */
export interface IssueSections {
  spec: string;
  contracts: string;
}

/** The `##` headings that divide a spec issue (`.github/ISSUE_TEMPLATE/spec.md`). */
export const ISSUE_SECTIONS = ["Files", "Spec", "Contracts", "Open questions"];

/** One line of text, and whether it is inside a fenced code block. */
export interface Line {
  line: string;
  code: boolean;
}

/**
 * Each line of `text` with whether it is inside a fenced code block (the
 * fence lines themselves count as inside), so a `#` line in code is never
 * taken for a heading; and whether a block is still open at the end.
 */
export function scanCode(text: string): { lines: Line[]; open: boolean } {
  let fence: string | undefined;
  // Inside an HTML comment (outside code), a ``` line is not a fence: the
  // templates' instructions mention code blocks in comments.
  let comment = false;
  const lines = text.split(/\r?\n/).map((line): Line => {
    if (fence === undefined) {
      if (comment) {
        comment = !line.includes("-->");
        return { line, code: false };
      }
      const opened = line.lastIndexOf("<!--");
      if (opened !== -1 && !line.slice(opened).includes("-->")) {
        comment = true;
        return { line, code: false };
      }
    }
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence === undefined) {
      fence = marker;
      return { line, code: marker !== undefined };
    }
    if (
      marker?.startsWith(fence.charAt(0)) === true &&
      marker.length >= fence.length &&
      line.trim() === marker
    ) {
      fence = undefined;
    }
    return { line, code: true };
  });
  return { lines, open: fence !== undefined };
}

/** The lines of `text`, each marked when inside a fenced code block. */
export function linesOutsideCode(text: string): Line[] {
  return scanCode(text).lines;
}

/**
 * Where each of the issue's sections starts: the line index of its `##`
 * heading, outside code. A spec copied into the Spec section may hold
 * `##` headings of its own, even its own `## Open questions`, so only the
 * first `## Files`, `## Spec` and `## Contracts` and the last
 * `## Open questions` divide the issue.
 */
function sectionStarts(lines: readonly Line[]) {
  const starts = new Map<string, number>();
  lines.forEach(({ line, code }, index) => {
    const name = code
      ? undefined
      : /^##\s+(.+?)\s*#*\s*$/.exec(line)?.[1]?.toLowerCase();
    const section = ISSUE_SECTIONS.find((s) => s.toLowerCase() === name);
    if (section === undefined) {
      return;
    }
    if (section === "Open questions" || !starts.has(section)) {
      starts.set(section, index);
    }
  });
  return starts;
}

/** The issue's section headings that are missing. */
export function missingSections(body: string): string[] {
  const starts = sectionStarts(linesOutsideCode(body));
  return ISSUE_SECTIONS.filter((section) => !starts.has(section));
}

/**
 * The text under the issue's `## Spec` and `## Contracts` headings, each
 * up to the next heading that divides the issue (`sectionStarts`). Any
 * other heading, at any level, stays inside. A missing section is empty.
 */
export function issueSections(body: string): IssueSections {
  const lines = linesOutsideCode(body);
  const starts = sectionStarts(lines);
  const boundaries = [...starts.values()].sort((a, b) => a - b);
  const text = (name: string) => {
    const start = starts.get(name);
    if (start === undefined) {
      return "";
    }
    const end = boundaries.find((index) => index > start) ?? lines.length;
    return lines
      .slice(start + 1, end)
      .map(({ line }) => line)
      .join("\n")
      .trim();
  };
  return { spec: text("Spec"), contracts: text("Contracts") };
}

/** Whitespace collapsed to one space, trimmed. */
function normalise(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** A requirement heading at any level from `##` to `####`. */
export const REQUIREMENT_HEADING =
  /^#{2,4}\s+(?:~~)?([A-Z][A-Z0-9]*-\d+):\s*(.*)$/;

/**
 * Each requirement in a spec (`### SHOP-1: title`; `##` and `####` work
 * too), with its title and body up to the next heading of any level,
 * outside code. The `[draft]` mark at the end of the heading is dropped
 * and whitespace collapsed, so wrapping never counts as a change.
 */
export function requirementTexts(spec: string): Map<string, string> {
  const requirements = new Map<string, string>();
  let id: string | undefined;
  let lines: string[] = [];
  const close = () => {
    if (id !== undefined) {
      requirements.set(id, normalise(lines.join("\n")));
    }
  };
  for (const { line, code } of linesOutsideCode(spec)) {
    if (!code && /^#{1,6}\s/.test(line)) {
      close();
      const match = REQUIREMENT_HEADING.exec(line);
      id = match?.[1];
      lines = [(match?.[2] ?? "").replace(/\s*\[draft\]\s*$/, "")];
    } else {
      lines.push(line);
    }
  }
  close();
  return requirements;
}

/**
 * Requirements a spec PR adds or changes that differ from the approved
 * issue, are missing from it, or that the issue has and the PR lacks.
 */
export function specMatchProblems(
  approved: ReadonlyMap<string, string>,
  changed: ReadonlyMap<string, string>,
): string[] {
  const problems: string[] = [];
  for (const [id, text] of changed) {
    const wanted = approved.get(id);
    if (wanted === undefined) {
      problems.push(`${id} is not in the approved issue`);
    } else if (wanted !== text) {
      problems.push(`${id} differs from the approved issue`);
    }
  }
  for (const id of approved.keys()) {
    if (!changed.has(id)) {
      problems.push(`${id} is in the approved issue but not in this PR`);
    }
  }
  return problems;
}

/**
 * Contract code in the issue's Contracts section that the PR's changed
 * contract files do not contain (whitespace ignored). An empty section or
 * "None." approves no contract change at all.
 */
export function contractMatchProblems(
  contracts: string,
  changedContracts: readonly string[],
): string[] {
  const blocks = [...contracts.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map(
    (match) => normalise(match[1] ?? ""),
  );
  if (blocks.length === 0) {
    return changedContracts.length === 0
      ? []
      : ["a contract changed that the issue did not approve"];
  }
  const files = normalise(changedContracts.join("\n"));
  return blocks
    .filter((block) => !files.includes(block))
    .map(
      (block) =>
        `the PR's contract files do not contain the approved contract ` +
        `"${block.slice(0, 60)}${block.length > 60 ? "…" : ""}"`,
    );
}

/** One comment on an issue: who wrote it, and what it says. */
export interface IssueComment {
  author: string;
  body: string;
}

const RECORD = /approved-body: sha256:([0-9a-f]+)/;

/**
 * The issue body hash recorded when the owner approved the issue: the
 * last `approved-body: sha256:<hex>` line written by the builder app.
 * Records by anyone else do not count.
 */
export function recordedBodyHash(
  comments: readonly IssueComment[],
  builder: string,
): string | undefined {
  return comments
    .filter((comment) => comment.author === builder)
    .map((comment) => RECORD.exec(comment.body)?.[1])
    .filter((hash): hash is string => hash !== undefined)
    .at(-1);
}

/** The hash the approval workflow records for an issue body. */
export function bodyHash(body: string): string {
  return createHash("sha256").update(body, "utf8").digest("hex");
}

/** Whether the issue still says what the owner approved. */
export function approvalCurrentProblems(
  body: string,
  recorded: string | undefined,
): string[] {
  if (recorded === undefined) {
    return [
      "no approval was recorded for this issue; the owner removes and adds " +
        'the "approved" label to record it',
    ];
  }
  return bodyHash(body) === recorded
    ? []
    : [
        "the issue changed after approval; the owner must remove and add " +
          'the "approved" label again',
      ];
}
