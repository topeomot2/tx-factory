// Owner review: which changes the owner looks at before they merge. The
// rules live in factory.json ("ownerReview"); this matches a PR's files,
// added lines, size and labels against them. When a rule matches, the
// Owner review check fails until an approver approves (merge.ts).
import { matchesGlob } from "node:path";
import { closedIssues } from "./closes.ts";

/** One rule: it matches a changed path, or a pattern in an added line. */
export interface OwnerReviewRule {
  name: string;
  paths: string[];
  patterns: RegExp[];
}

export interface OwnerReviewRules {
  rules: OwnerReviewRule[];
  size: { files: number; lines: number };
}

export type RulesResult =
  { ok: true; value: OwnerReviewRules } | { ok: false; problems: string[] };

type Json = Record<string, unknown>;

function asObject(value: unknown): Json | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Json)
    : undefined;
}

function strings(value: unknown): string[] | undefined {
  if (value === undefined) {
    return [];
  }
  return Array.isArray(value) && value.every((v) => typeof v === "string")
    ? value
    : undefined;
}

/**
 * The `ownerReview` rules of a parsed factory.json, or what is wrong with
 * them. Patterns are case-insensitive regular expressions.
 */
export function ownerReviewRules(factory: unknown): RulesResult {
  const config = asObject(asObject(factory)?.["ownerReview"]);
  if (config === undefined) {
    return { ok: false, problems: ['factory.json has no "ownerReview"'] };
  }
  const problems: string[] = [];
  const rules: OwnerReviewRule[] = [];
  const list = Array.isArray(config["rules"]) ? config["rules"] : [];
  if (list.length === 0) {
    problems.push('"ownerReview.rules" must list at least one rule');
  }
  for (const [index, raw] of list.entries()) {
    const rule = asObject(raw);
    const name = rule?.["name"];
    const label =
      typeof name === "string" && name !== ""
        ? `rule "${name}"`
        : `rule ${String(index + 1)}`;
    const paths = strings(rule?.["paths"]);
    const sources = strings(rule?.["patterns"]);
    if (typeof name !== "string" || name === "") {
      problems.push(`${label} has no name`);
    }
    if (paths === undefined || sources === undefined) {
      problems.push(`${label}: "paths" and "patterns" must be lists of text`);
      continue;
    }
    if (paths.length === 0 && sources.length === 0) {
      problems.push(`${label} has no paths and no patterns`);
    }
    const patterns: RegExp[] = [];
    for (const source of sources) {
      try {
        patterns.push(new RegExp(source, "i"));
      } catch {
        problems.push(`${label}: "${source}" is not a valid pattern`);
      }
    }
    if (typeof name === "string" && name !== "") {
      rules.push({ name, paths, patterns });
    }
  }
  const size = asObject(config["size"]);
  const files = size?.["files"];
  const lines = size?.["lines"];
  if (typeof files !== "number" || typeof lines !== "number") {
    problems.push(
      '"ownerReview.size" must give "files" and "lines" as numbers',
    );
  }
  if (problems.length > 0) {
    return { ok: false, problems };
  }
  return {
    ok: true,
    value: { rules, size: { files: Number(files), lines: Number(lines) } },
  };
}

/** One added line of a diff. */
export interface AddedLine {
  line: number;
  text: string;
}

/** One file a diff changes. */
export interface FileChange {
  path: string;
  added: AddedLine[];
  addedCount: number;
  removedCount: number;
}

function unquote(path: string): string {
  return path.startsWith('"') && path.endsWith('"') ? path.slice(1, -1) : path;
}

/**
 * The files of a unified diff (`git diff`), each by its new path (its old
 * path when deleted), with its added lines and line numbers, and how many
 * lines it adds and removes.
 */
export function parseDiff(diff: string): FileChange[] {
  const files: FileChange[] = [];
  let current: FileChange | undefined;
  let oldPath = "";
  let line = 0;
  let inHunk = false;
  for (const text of diff.split("\n")) {
    const header = /^diff --git a\/(.+) b\/(.+)$/.exec(text);
    if (header !== null) {
      oldPath = unquote(header[1] ?? "");
      current = {
        path: unquote(header[2] ?? ""),
        added: [],
        addedCount: 0,
        removedCount: 0,
      };
      files.push(current);
      inHunk = false;
      continue;
    }
    if (current === undefined) {
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk !== null) {
      line = Number(hunk[1]);
      inHunk = true;
      continue;
    }
    if (!inHunk) {
      if (text === "+++ /dev/null") {
        current.path = oldPath;
      }
      continue;
    }
    if (text.startsWith("+")) {
      current.added.push({ line, text: text.slice(1) });
      current.addedCount += 1;
      line += 1;
    } else if (text.startsWith("-")) {
      current.removedCount += 1;
    } else if (text.startsWith(" ")) {
      line += 1;
    }
  }
  return files;
}

/** Why a rule matched: a file, and the added line when a pattern did. */
export interface OwnerReviewMatch {
  rule: string;
  file?: string;
  line?: number;
  text?: string;
  detail?: string;
}

/**
 * Each rule that covers a changed file by path, or finds one of its
 * patterns in an added line (never a removed one). A rule matches each
 * file at most once.
 */
export function ruleMatches(
  rules: readonly OwnerReviewRule[],
  changes: readonly FileChange[],
): OwnerReviewMatch[] {
  const matches: OwnerReviewMatch[] = [];
  for (const rule of rules) {
    for (const change of changes) {
      if (rule.paths.some((glob) => matchesGlob(change.path, glob))) {
        matches.push({ rule: rule.name, file: change.path });
        continue;
      }
      const hit = change.added.find((added) =>
        rule.patterns.some((pattern) => pattern.test(added.text)),
      );
      if (hit !== undefined) {
        matches.push({
          rule: rule.name,
          file: change.path,
          line: hit.line,
          text: hit.text.trim(),
        });
      }
    }
  }
  return matches;
}

/** The `size` match when a change has more files or lines than allowed. */
export function sizeMatch(
  size: { files: number; lines: number },
  changes: readonly FileChange[],
): OwnerReviewMatch[] {
  const lines = changes.reduce(
    (sum, change) => sum + change.addedCount + change.removedCount,
    0,
  );
  const reasons: string[] = [];
  if (changes.length > size.files) {
    reasons.push(
      `${String(changes.length)} files (more than ${String(size.files)})`,
    );
  }
  if (lines > size.lines) {
    reasons.push(`${String(lines)} lines (more than ${String(size.lines)})`);
  }
  return reasons.length === 0
    ? []
    : [{ rule: "size", detail: reasons.join(" and ") }];
}

export const OWNER_REVIEW = "owner-review";

/** The issues a PR description names with "Closes #n" or "Part of #n". */
export function linkedIssues(body: string): number[] {
  const partOf = [...body.matchAll(/\bpart of:?\s+#(\d+)\b/gi)].map((match) =>
    Number(match[1]),
  );
  return [...new Set([...closedIssues(body), ...partOf])].sort((a, b) => a - b);
}

/**
 * The `label` match when the PR, or an issue it names, has the
 * `owner-review` label. Agents may add it, never remove it.
 */
export function labelMatch(
  prLabels: readonly string[],
  issueLabels: ReadonlyMap<number, readonly string[]>,
): OwnerReviewMatch[] {
  const where = [
    ...(prLabels.includes(OWNER_REVIEW) ? ["this PR"] : []),
    ...[...issueLabels]
      .filter(([, labels]) => labels.includes(OWNER_REVIEW))
      .map(([issue]) => `#${String(issue)}`),
  ];
  return where.length === 0
    ? []
    : [{ rule: "label", detail: `\`${OWNER_REVIEW}\` on ${where.join(", ")}` }];
}

export const COMMENT_MARKER = "<!-- owner-review -->";
const SHOWN = 10;

function describe(match: OwnerReviewMatch): string {
  if (match.file === undefined) {
    return match.detail ?? "";
  }
  if (match.line === undefined) {
    return `\`${match.file}\``;
  }
  return `\`${match.file}:${String(match.line)}\`: \`${(match.text ?? "").replaceAll("`", "'")}\``;
}

/**
 * The comment the workflow keeps on the PR: one section per matched rule,
 * at most ten places each, and that the check waits for an approver.
 */
export function ownerReviewComment(
  matches: readonly OwnerReviewMatch[],
): string {
  if (matches.length === 0) {
    return `${COMMENT_MARKER}\n**Owner review:** No owner review rule matched.\n`;
  }
  const byRule = new Map<string, OwnerReviewMatch[]>();
  for (const match of matches) {
    byRule.set(match.rule, [...(byRule.get(match.rule) ?? []), match]);
  }
  const sections = [...byRule].map(([rule, list]) => {
    const shown = list.slice(0, SHOWN).map((match) => `  - ${describe(match)}`);
    const more =
      list.length > SHOWN
        ? [`  - and ${String(list.length - SHOWN)} more`]
        : [];
    return [`- **${rule}**`, ...shown, ...more].join("\n");
  });
  return [
    COMMENT_MARKER,
    `**Owner review:** ${String(byRule.size)} rule(s) matched, so the owner should review this PR.`,
    "",
    ...sections,
    "",
    "_This check fails until an approver approves the PR's latest commit. The rules are `ownerReview` in `factory.json`._",
    "",
  ].join("\n");
}
