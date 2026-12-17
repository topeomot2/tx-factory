import { spawnSync } from "node:child_process";
import { type DoneStage, doneSteps } from "../../hooks.ts";
import { root } from "../shared.ts";
import { baseRefFor, branch } from "./context.ts";

export { branch };

export interface Failure {
  script: string;
  output: string;
}

/**
 * The stage the build workflow runs an agent in (FACTORY_STAGE): "tests"
 * for the tester, which stops once the red proof is committed.
 */
function stage(): DoneStage {
  return process.env["FACTORY_STAGE"] === "tests" ? "tests" : "all";
}

/** Runs each "done" check in turn; returns the ones that failed. */
export function runDone({ quiet }: { quiet: boolean }): Failure[] {
  const failures: Failure[] = [];
  for (const step of doneSteps(branch, stage())) {
    const result = spawnSync("pnpm", [step.script], {
      cwd: root,
      encoding: "utf8",
      stdio: quiet ? "pipe" : "inherit",
      env: { ...process.env, BASE_REF: baseRefFor(branch), ...step.env },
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
