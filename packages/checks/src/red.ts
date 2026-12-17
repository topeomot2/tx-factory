import { matchesGlob } from "node:path";
import { idFromTitle } from "./spec-ids.ts";

export type FailureKind = "assertion" | "not-implemented" | "other";

/** Why a test failed, from its failure messages. */
export function classifyFailure(messages: readonly string[]): FailureKind {
  const text = messages.join("\n");
  if (/\bNotImplemented\b/.test(text)) {
    return "not-implemented";
  }
  if (/\bAssertionError\b/.test(text)) {
    return "assertion";
  }
  return "other";
}

/** A fast-check failure whose message leaves out the error that caused it. */
function hidesCause(messages: readonly string[]): boolean {
  const text = messages.join("\n");
  return text.includes("Property failed after") && !text.includes("Got error:");
}

export interface TestResult {
  title: string;
  status: string;
  failureMessages: string[];
}

/**
 * Checks that every new requirement's test fails, and for an acceptable
 * reason (an assertion, or the NotImplemented stub). Returns the problems.
 */
export function redProblems(
  newIds: ReadonlySet<string>,
  results: readonly TestResult[],
): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();

  for (const result of results) {
    const id = idFromTitle(result.title);
    if (id === undefined || !newIds.has(id)) {
      continue;
    }
    seen.add(id);
    if (result.status === "passed") {
      problems.push(`${result.title}: passes before any implementation exists`);
    } else if (classifyFailure(result.failureMessages) === "other") {
      const reason = result.failureMessages[0]?.split("\n")[0] ?? "no message";
      const hint = hidesCause(result.failureMessages)
        ? " (fast-check hid the cause: is includeErrorInReport on? " +
          "The shared Vitest setup in @tx-factory/config turns it on)"
        : "";
      problems.push(
        `${result.title}: fails for the wrong reason: ${reason}${hint}`,
      );
    }
  }

  for (const id of newIds) {
    if (!seen.has(id)) {
      problems.push(`${id}: no test with this ID ran`);
    }
  }
  return problems;
}

/** A unit or property test file: the kind of test file RED runs. */
function isUnitTestFile(file: string): boolean {
  return /\.test\.(ts|js)$/.test(file) && !file.includes(".integration.");
}

/**
 * The unit and property test files that RED judges, and the ones it skips.
 * Contract tests are skipped: contracts are real schemas, approved with the
 * spec, so their tests are expected to pass before any implementation. So
 * are the checks' own tests: the checks are tooling, changed only on spec
 * branches with human approval, and land with their implementation.
 */
export function redTestFiles(changedFiles: readonly string[]): {
  judged: string[];
  skipped: string[];
} {
  const tests = changedFiles.filter(isUnitTestFile);
  const isSkipped = (file: string) =>
    file.startsWith("packages/contracts/") ||
    file.startsWith("packages/checks/");
  return {
    judged: tests.filter((file) => !isSkipped(file)),
    skipped: tests.filter(isSkipped),
  };
}

/** One proven test in a red proof: how it failed before the code existed. */
export interface ProofEntry {
  id: string;
  title: string;
  file: string;
  reason: FailureKind;
  /** First line of the failure message. */
  message: string;
}

/**
 * A red proof, committed by implementation at `red/<topic>.json` after it
 * turned the todos into tests and before it wrote any code. `commit` is the
 * commit whose tests failed.
 */
export interface RedProof {
  commit: string;
  recordedAt: string;
  results: ProofEntry[];
}

/** Where a branch keeps its red proof: `impl/x` and `spec/x` share `x`. */
export function proofPath(branch: string): string {
  const topic = branch.replace(/^(?:impl|spec)\//, "").replaceAll("/", "-");
  return `red/${topic}.json`;
}

/** Reads a red proof, or says what is wrong with it. */
export function parseProof(json: unknown): RedProof | string {
  if (typeof json !== "object" || json === null) {
    return "not a JSON object";
  }
  const { commit, recordedAt, results } = json as Record<string, unknown>;
  if (typeof commit !== "string" || !/^[0-9a-f]{40}$/.test(commit)) {
    return "commit is not a full commit SHA";
  }
  if (typeof recordedAt !== "string") {
    return "recordedAt is missing";
  }
  if (!Array.isArray(results)) {
    return "results is not a list";
  }
  const entries = results.filter(
    (entry): entry is ProofEntry =>
      typeof entry === "object" &&
      entry !== null &&
      typeof (entry as Record<string, unknown>)["id"] === "string",
  );
  if (entries.length !== results.length) {
    return "every result needs an id";
  }
  return { commit, recordedAt, results: entries };
}

/** The requirement IDs that need a red proof but are not in the proof. */
export function unprovenIds(
  proof: RedProof,
  toProve: Iterable<string>,
): string[] {
  const proven = new Set(proof.results.map((entry) => entry.id));
  return [...new Set(toProve)].filter((id) => !proven.has(id)).sort();
}

export interface FileChange {
  /** Git status letter: A (added), M (modified) or D (deleted). */
  status: string;
  path: string;
}

/**
 * How to put the branch back to the red proof's commit for a RED run, given
 * the changes from that commit to HEAD. Locked paths stay as they are.
 * Files added since are removed; every other change is restored.
 */
export function filesToRestore({
  changes,
  locked,
}: {
  changes: readonly FileChange[];
  locked: readonly string[];
}): { restore: string[]; remove: string[] } {
  const unlocked = changes.filter(
    (change) => !locked.some((glob) => matchesGlob(change.path, glob)),
  );
  return {
    restore: unlocked.filter((c) => c.status !== "A").map((c) => c.path),
    remove: unlocked.filter((c) => c.status === "A").map((c) => c.path),
  };
}
