import { spawnSync } from "node:child_process";
import { doneSteps } from "../../hooks.ts";
import { root } from "../shared.ts";
import { branch } from "./context.ts";

export { branch };

export interface Failure {
  script: string;
  output: string;
}

/** Runs each "done" check in turn; returns the ones that failed. */
export function runDone({ quiet }: { quiet: boolean }): Failure[] {
  const failures: Failure[] = [];
  for (const step of doneSteps(branch)) {
    const result = spawnSync("pnpm", [step.script], {
      cwd: root,
      encoding: "utf8",
      stdio: quiet ? "pipe" : "inherit",
      env: { ...process.env, ...step.env },
    });
    if (result.status !== 0) {
      failures.push({
        script: step.script,
        output: `${result.stdout}${result.stderr}`,
      });
    }
  }
  return failures;
}
