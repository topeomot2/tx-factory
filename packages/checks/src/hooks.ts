// The rules that agent and git hooks check before work reaches CI: locked
// paths, fill-only tests, proved tests, the red proof's own commit, commit
// messages, branch and pull request shape, and self-approval. Pure
// functions; the CLIs in src/cli/hooks/ read git and files and call them.
import { matchesGlob } from "node:path";
import {
  fillOnlyFiles,
  fillProblems,
  lockViolations,
  workKind,
} from "./locks.ts";
import { proofPath } from "./red.ts";

/** Locked and fill-only paths, as listed in `factory.json`. */
export interface Paths {
  hard: readonly string[];
  light: readonly string[];
  fill: readonly string[];
}

/**
 * The branch a branch's work is compared with: `impl/x` merges into
 * `spec/x`; everything else merges into `main`.
 */
export function baseFor(branch: string): string {
  return branch.startsWith("impl/")
    ? `origin/spec/${branch.slice("impl/".length)}`
    : "origin/main";
}

/**
 * Why a change to one file breaks the rules for this branch's work. Spec
 * work may change anything. Implementation work may not touch a locked
 * path or a test the red proof covers (`proved`), and may only add lines
 * to a fill-only file. `before` is the file on the base branch (undefined
 * when new); `after` is the changed file (undefined when deleted).
 */
export function editProblems({
  branch,
  file,
  paths,
  proved,
  before,
  after,
}: {
  branch: string;
  file: string;
  paths: Paths;
  proved: readonly string[];
  before: string | undefined;
  after: string | undefined;
}): string[] {
  const kind = workKind(branch);
  if (kind === "spec") {
    return [];
  }
  if (proved.includes(file)) {
    return [
      `${file}: the red proof covers this test, so it is locked. Write a ` +
        "change request instead.",
    ];
  }
  const fill = fillOnlyFiles({
    changedFiles: [file],
    fill: paths.fill,
    hard: paths.hard,
  });
  if (fill.length === 0) {
    const locked = lockViolations({
      kind,
      changedFiles: [file],
      locked: [...paths.hard, ...paths.light],
    });
    return locked.map(
      (path) =>
        `${path}: locked for implementation work. Write a change request ` +
        "instead, or do this on a spec/ branch.",
    );
  }
  if (before === undefined) {
    return [];
  }
  return fillProblems(before, after).map(
    (problem) =>
      `${file}: fill-only, so lines may be added but not changed (${problem})`,
  );
}

/** The `status:` of a spec's front matter, if it has one. */
function specStatus(text: string): string | undefined {
  return /^---\n[\s\S]*?^status:\s*(\S+)/m.exec(text)?.[1];
}

function draftMarks(text: string): number {
  return text.split("[draft]").length - 1;
}

/** The spec issue a spec's front matter names (`issue: 12`), if any. */
export function specIssue(text: string): number | undefined {
  const issue = /^---\n[\s\S]*?^issue:\s*#?(\d+)/m.exec(text)?.[1];
  return issue === undefined ? undefined : Number(issue);
}

/**
 * Only the owner approves a spec: an agent may not set `status: approved`
 * or remove a `[draft]` mark from a requirement, unless the spec names a
 * spec issue the owner approved (`isApproved`, see `issueApproval`).
 */
export function approvalProblems(
  before: string,
  after: string,
  isApproved: (issue: number) => boolean = () => false,
): string[] {
  const issue = specIssue(after);
  if (issue !== undefined && isApproved(issue)) {
    return [];
  }
  const problems: string[] = [];
  if (specStatus(before) !== "approved" && specStatus(after) === "approved") {
    problems.push("sets status: approved");
  }
  if (draftMarks(after) < draftMarks(before)) {
    problems.push("removes a [draft] mark");
  }
  return problems.map(
    (problem) =>
      `${problem}; only the owner approves a spec or requirement, by ` +
      'labelling its spec issue "approved" (name it as issue: <n>)',
  );
}

type Token = { word: string } | { op: string };

/** Splits a shell command into words and operators, honouring quotes. */
function tokenize(command: string): Token[] {
  const tokens: Token[] = [];
  let word = "";
  let inWord = false;
  const endWord = () => {
    if (inWord) {
      tokens.push({ word });
    }
    word = "";
    inWord = false;
  };
  for (let i = 0; i < command.length; i++) {
    const c = command.charAt(i);
    if (c === "'" || c === '"') {
      const end = command.indexOf(c, i + 1);
      const stop = end === -1 ? command.length : end;
      word += command.slice(i + 1, stop);
      inWord = true;
      i = stop;
    } else if (c === "\\" && i + 1 < command.length) {
      word += command.charAt(i + 1);
      inWord = true;
      i++;
    } else if (/\s/.test(c) && c !== "\n") {
      endWord();
    } else if (c === "\n" || c === ";" || c === "|" || c === "&") {
      const next = command.charAt(i + 1);
      if (c === "&" && next === ">") {
        // &> and &>> redirect: handled with ">" below.
        endWord();
        continue;
      }
      endWord();
      tokens.push({ op: c === "\n" ? ";" : c });
      if ((c === "|" || c === "&") && next === c) {
        i++;
      }
    } else if (c === ">") {
      if (/^[0-9]$/.test(word)) {
        word = "";
        inWord = false;
      }
      endWord();
      if (command.charAt(i + 1) === ">") {
        i++;
      }
      if (command.charAt(i + 1) === "&") {
        // 2>&1: a duplicated descriptor, not a file.
        i++;
        while (/[0-9-]/.test(command.charAt(i + 1))) {
          i++;
        }
        continue;
      }
      tokens.push({ op: ">" });
    } else if (c === "<") {
      endWord();
      tokens.push({ op: "<" });
    } else {
      word += c;
      inWord = true;
    }
  }
  endWord();
  return tokens;
}

const IN_PLACE = /^(?:-i\S*|--in-place\S*|-\w*i\w*)$/;

/** The files one simple command (no operators) writes, moves or removes. */
function commandTargets(words: readonly string[]): string[] {
  let at = 0;
  while (
    at < words.length &&
    (/^[A-Za-z_]\w*=/.test(words[at] ?? "") ||
      ["sudo", "command", "env", "xargs"].includes(words[at] ?? ""))
  ) {
    at++;
  }
  const name = (words[at] ?? "").split("/").pop() ?? "";
  const args = words.slice(at + 1);
  const operands = args.filter((arg) => !arg.startsWith("-"));
  switch (name) {
    case "rm":
    case "rmdir":
    case "unlink":
    case "truncate":
    case "tee":
    case "mv":
      return operands;
    case "cp":
    case "install":
    case "ln":
      return operands.slice(-1);
    case "git": {
      const sub = operands[0];
      return sub === "rm" || sub === "mv" ? operands.slice(1) : [];
    }
    case "sed":
    case "perl": {
      if (!args.some((arg) => IN_PLACE.test(arg))) {
        return [];
      }
      // The script is the first operand, unless -e or -f gave it.
      const files: string[] = [];
      let script = !args.some((arg) => /^-\w*[ef]$/.test(arg));
      for (let i = 0; i < args.length; i++) {
        const arg = args[i] ?? "";
        if (/^-\w*[ef]$/.test(arg)) {
          i++;
        } else if (!arg.startsWith("-")) {
          if (script) {
            script = false;
          } else {
            files.push(arg);
          }
        }
      }
      return files;
    }
    default:
      return [];
  }
}

/**
 * The files a shell command writes, moves or removes: redirections
 * (`>`, `>>`), `tee`, `rm`, `mv`, `cp`, `git rm`, `git mv`, `sed -i` and
 * `perl -i`. A best effort for guarding locked paths, not a shell parser.
 */
export function shellWriteTargets(command: string): string[] {
  const targets: string[] = [];
  let words: string[] = [];
  let redirect = false;
  const flush = () => {
    targets.push(...commandTargets(words));
    words = [];
  };
  for (const token of tokenize(command)) {
    if ("op" in token) {
      if (token.op === ">") {
        redirect = true;
      } else if (token.op === "<") {
        // Next word is an input file: read, not written.
      } else {
        flush();
      }
      continue;
    }
    if (redirect) {
      targets.push(token.word);
      redirect = false;
    } else {
      words.push(token.word);
    }
  }
  flush();
  return [...new Set(targets)].filter(
    (target) => target !== "" && !target.startsWith("/dev/"),
  );
}

/** The issue label that records the owner's approval of a spec. */
export const APPROVED = "approved";

/**
 * Commands that skip the hooks or approve on the owner's behalf: git's
 * `--no-verify`, `LEFTHOOK=0`, `gh pr merge`, approving a review with
 * `gh pr review`, merging through `gh api`, and adding or removing the
 * `approved` label on an issue or PR.
 */
export function commandProblems(command: string): string[] {
  const problems: string[] = [];
  const words = tokenize(command).flatMap((token) =>
    "word" in token ? [token.word] : [],
  );
  const has = (...parts: string[]) =>
    words.some((_, i) => parts.every((part, j) => words[i + j] === part));
  const noVerify = words.includes("--no-verify");
  // Only for commit is -n short for --no-verify (for push it is --dry-run).
  const commitN =
    has("git", "commit") &&
    words.some((word) => /^-[a-zA-Z]*n[a-zA-Z]*$/.test(word));
  if (
    (has("git", "commit") || has("git", "push") || has("git", "merge")) &&
    (noVerify || commitN)
  ) {
    problems.push("--no-verify skips the factory's git hooks");
  }
  if (/\b(?:LEFTHOOK=0|LEFTHOOK_EXCLUDE=)/.test(command)) {
    problems.push("LEFTHOOK=0 and LEFTHOOK_EXCLUDE skip the git hooks");
  }
  if (/\bFACTORY_STAGE=/.test(command)) {
    problems.push(
      "FACTORY_STAGE is set by the build workflow, not by a command",
    );
  }
  if (has("gh", "pr", "merge")) {
    problems.push("only the owner merges a pull request");
  }
  if (
    has("gh", "pr", "review") &&
    words.some((word) => word === "--approve" || word === "-a")
  ) {
    problems.push("only the owner approves a pull request");
  }
  if (
    (has("gh", "issue", "edit") || has("gh", "pr", "edit")) &&
    words.some(
      (word, i) =>
        /^--(?:add|remove)-label$/.test(words[i - 1] ?? "") &&
        word.split(",").includes(APPROVED),
    )
  ) {
    problems.push(`only the owner adds or removes the "${APPROVED}" label`);
  }
  if (
    has("gh", "api") &&
    words.some((word) => /\/issues\/\d+\/labels\b/.test(word)) &&
    words.some((word) => new RegExp(String.raw`\b${APPROVED}\b`).test(word))
  ) {
    problems.push(`only the owner adds or removes the "${APPROVED}" label`);
  }
  if (
    has("gh", "api") &&
    words.some((word) => /\/pulls\/\d+\/merge$/.test(word))
  ) {
    problems.push("only the owner merges a pull request");
  }
  return problems;
}

/**
 * Pull request shape (`AGENTS.md`, "Branches"): a spec PR goes into
 * `main` as a draft; implementation goes into its `spec/<topic>` branch,
 * never `main`.
 */
export function prProblems({
  head,
  base,
  draft,
}: {
  head: string;
  base: string;
  draft: boolean;
}): string[] {
  if (head.startsWith("spec/")) {
    if (base === "main" && !draft) {
      return [
        "a spec PR into main opens as a draft; it is marked ready once " +
          "its implementation is merged into it",
      ];
    }
    return [];
  }
  const expected = head.startsWith("impl/")
    ? `spec/${head.slice("impl/".length)}`
    : "spec/<topic>";
  const ok = head.startsWith("impl/")
    ? base === expected
    : base.startsWith("spec/");
  return ok
    ? []
    : [
        `${head} is implementation work, so its PR goes into ${expected}, ` +
          `not ${base}. Rule and check changes go on a spec/ branch.`,
      ];
}

/**
 * Why a commit of these staged files breaks the rules. Nobody commits on
 * `main`. The red proof is committed on its own. Implementation commits
 * only fill-only files (tests and fakes) until its red proof is
 * committed: tests first, then the proof, then code. `hasProof` says the
 * proof is already in `HEAD`.
 */
export function commitProblems({
  branch,
  staged,
  fill,
  hasProof,
}: {
  branch: string;
  staged: readonly string[];
  fill: readonly string[];
  hasProof: boolean;
}): string[] {
  if (branch === "main") {
    return [
      "no commits on main: work on a spec/<topic> or impl/<topic> branch",
    ];
  }
  const proofs = staged.filter((file) => matchesGlob(file, "red/**"));
  const others = staged.filter((file) => !proofs.includes(file));
  if (proofs.length > 0 && others.length > 0) {
    return [
      `commit the red proof (${proofs.join(", ")}) on its own, then the code`,
    ];
  }
  if (workKind(branch) === "spec" || hasProof || proofs.length > 0) {
    return [];
  }
  const code = others.filter(
    (file) => !fill.some((glob) => matchesGlob(file, glob)),
  );
  return code.length === 0
    ? []
    : [
        `${code.join(", ")}: commit the tests and the red proof ` +
          `(pnpm red:record, ${proofPath(branch)}) before any code`,
      ];
}

/** A requirement ID list at the start of a commit message. */
const NAMES_IDS = /^[A-Z][A-Z0-9]*-\d+(?:, [A-Z][A-Z0-9]*-\d+)*: \S/;

/**
 * Implementation commits after the red proof turn tests green, so each
 * message starts with the requirements it turns green:
 * `ACC-3, ACC-4: check the password on log in`. The proof's own commit,
 * merges, reverts and fixups are exempt, as is all spec work.
 */
export function messageProblems({
  branch,
  hasProof,
  proofOnly,
  message,
}: {
  branch: string;
  hasProof: boolean;
  proofOnly: boolean;
  message: string;
}): string[] {
  if (workKind(branch) === "spec" || !hasProof || proofOnly) {
    return [];
  }
  const subject = message.split("\n")[0] ?? "";
  if (/^(?:Merge |Revert "|fixup! |squash! )/.test(subject)) {
    return [];
  }
  return NAMES_IDS.test(subject)
    ? []
    : [
        "start the message with every requirement this commit turns " +
          'green, e.g. "ACC-3, ACC-4: check the password on log in"',
      ];
}

/** One check that "done" needs, run as `pnpm <script>`. */
export interface DoneStep {
  script: string;
  env: Record<string, string>;
}

/** Which part of the work an agent is doing: all of it, or only the tests. */
export type DoneStage = "all" | "tests";

/**
 * The checks that must pass before work is done (`AGENTS.md`, "Done
 * means"), as CI would run them on this branch's pull request. A spec
 * branch's PR is a draft until its implementation merges, so its todos
 * are allowed; integration and E2E tests are left to CI (they need
 * Docker). In the `tests` stage (the tester agent, which stops once the
 * red proof is committed) the unit tests fail on purpose, so typecheck
 * and lint run instead of `check`; every other step stays.
 */
export function doneSteps(
  branch: string,
  stage: DoneStage = "all",
): DoneStep[] {
  const kind = workKind(branch);
  const first: DoneStep[] =
    stage === "tests"
      ? [
          { script: "typecheck", env: {} },
          { script: "lint", env: {} },
        ]
      : [{ script: "check", env: {} }];
  const steps: DoneStep[] = [
    ...first,
    { script: "format:check", env: {} },
    { script: "check:spec-ids", env: {} },
    { script: "check:todos", env: { PR_DRAFT: String(kind === "spec") } },
  ];
  if (branch !== "main") {
    steps.push({ script: "check:locks", env: {} });
    if (kind === "impl") {
      steps.push({ script: "check:red", env: {} });
    }
  }
  return steps;
}

/** One labeled or unlabeled event on an issue, as GitHub lists them. */
export interface LabelEvent {
  event: string;
  actor: string;
  label: string | undefined;
}

/** Whether a spec issue is approved, and by whom, or why not. */
export type Approval =
  { approved: true; by: string } | { approved: false; reason: string };

/**
 * A spec issue is approved when the last change to its `approved` label
 * added it, and an approver (`factory.json` "approvers") made that change.
 * Events are in the order GitHub lists them, oldest first.
 */
export function issueApproval(
  events: readonly LabelEvent[],
  approvers: readonly string[],
): Approval {
  const last = events
    .filter(
      (e) =>
        (e.event === "labeled" || e.event === "unlabeled") &&
        e.label === APPROVED,
    )
    .at(-1);
  if (last === undefined) {
    return { approved: false, reason: `no "${APPROVED}" label` };
  }
  if (last.event === "unlabeled") {
    return {
      approved: false,
      reason: `${last.actor} removed the "${APPROVED}" label`,
    };
  }
  return approvers.includes(last.actor)
    ? { approved: true, by: last.actor }
    : {
        approved: false,
        reason:
          `${last.actor} added the "${APPROVED}" label, but only ` +
          `${approvers.join(", ")} may approve`,
      };
}
