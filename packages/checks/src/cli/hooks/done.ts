// "Done means" (AGENTS.md): the checks CI runs on this branch's pull
// request pass. Integration and E2E tests are left to CI. Run: pnpm
// hooks:done. Exits 1 and lists each failing check.
import { report } from "../shared.ts";
import { branch, runDone } from "./run-done.ts";

const failures = runDone({ quiet: false });
report(
  `Not done on branch "${branch}": these checks fail`,
  failures.map((failure) => `pnpm ${failure.script}`),
  `Done: every check passes on branch "${branch}"`,
);
