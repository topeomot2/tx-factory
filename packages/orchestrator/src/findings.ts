// The findings log: every critic finding and every reviewer blocker, one
// JSON line each, in <state>/findings.jsonl. The owner reads it to promote
// general lessons into the plan skill's LESSONS.md, through a spec PR.
// Nothing here changes what an agent reads.
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Env } from "./config.ts";

export interface LoggedFindings {
  issue: number;
  attempt: number;
  source: "critic" | "reviewer";
  findings: readonly unknown[];
}

export function findingsPath(env: Pick<Env, "stateDir">): string {
  return join(env.stateDir, "findings.jsonl");
}

/** Appends one line per finding. Writes nothing for none. */
export function logFindings(
  env: Pick<Env, "stateDir">,
  { issue, attempt, source, findings }: LoggedFindings,
  now: () => Date = () => new Date(),
): void {
  if (findings.length === 0) return;
  const at = now().toISOString();
  const lines = findings.map(
    (finding) => JSON.stringify({ at, issue, attempt, source, finding }) + "\n",
  );
  mkdirSync(env.stateDir, { recursive: true });
  appendFileSync(findingsPath(env), lines.join(""));
}
