// The checks between steps. Scripts decide pass or fail, never an agent.
import { createHash } from "node:crypto";
import { z } from "zod";
import { Blocked } from "./errors.ts";
import type { ExecResult } from "./exec.ts";
import { mayChange } from "./roles.ts";
import type { Worktree } from "./worktree.ts";
import type { Role } from "./config.ts";

export const GateResultSchema = z.object({
  failures: z.array(
    z.object({
      check: z.string(),
      /** The end of its output. */
      output: z.string(),
      /** The same for two failures that are the same failure. */
      signature: z.string(),
    }),
  ),
  /** The mutation scores, as `mutation:floor` prints them. */
  mutation: z.string().optional(),
});
export type GateResult = z.infer<typeof GateResultSchema>;
export type GateFailure = GateResult["failures"][number];

/** How much of a failing check's output its fixer gets. */
const TAIL = 8_000;

/** Runs `pnpm <args>`; `cwd` is a folder of the worktree. */
export type Pnpm = (args: string[], cwd?: string) => Promise<ExecResult>;

export interface GateTools {
  worktree: Worktree;
  pnpm: Pnpm;
  /** The same, in the test queue. */
  heavy: Pnpm;
  locked: readonly string[];
}

/** The planner's work: only its own files, committed, and still green. */
export async function planGates(
  tools: GateTools,
  { startSha, planPath }: { startSha: string; planPath: string },
): Promise<GateResult> {
  const { worktree } = tools;
  const failures = await committed(worktree);
  const changed = await worktree.changed(startSha);
  failures.push(...outside("planner", changed, tools.locked));
  if ((await worktree.blob("HEAD", planPath)) === undefined) {
    failures.push(failure("plan file", `${planPath} is not committed`));
  }
  failures.push(...(await light(tools, [["format:check"], ["check"]])));
  return { failures };
}

/**
 * The implementer's work. `lockedAt` is the commit whose locked files were
 * last known good: the planner's, or a later rebase of it. The heavy checks
 * run only once the quick ones pass.
 */
export async function workGates(
  tools: GateTools,
  { lockedAt }: { lockedAt: string },
): Promise<GateResult> {
  const { worktree } = tools;
  const quick = [
    ...(await committed(worktree)),
    ...(await lockedFiles(tools, lockedAt)),
    ...(await light(tools, [
      ["format:check"],
      ["check"],
      ["check:spec-ids"],
      ["check:todos"],
    ])),
  ];
  if (quick.length > 0) return { failures: quick };
  const failures: GateFailure[] = [];
  for (const script of ["test:integration", "test:e2e"]) {
    const result = await tools.heavy([script]);
    if (result.code !== 0) failures.push(failure(script, result.output));
  }
  return failures.length === 0 ? mutation(tools) : { failures };
}

async function committed(worktree: Worktree): Promise<GateFailure[]> {
  const dirty = await worktree.dirty();
  return dirty.length === 0
    ? []
    : [failure("committed", `not committed:\n${dirty.join("\n")}`)];
}

function outside(
  role: Role,
  files: readonly string[],
  locked: readonly string[],
): GateFailure[] {
  const wrong = files.filter((file) => !mayChange(role, file, locked));
  return wrong.length === 0
    ? []
    : [
        failure(
          "locks",
          `The ${role} may not change these files. Put them back as they were:\n${wrong.join("\n")}`,
        ),
      ];
}

/** Locked files that are neither as the planner left them nor as main has them. */
async function lockedFiles(
  { worktree, locked }: GateTools,
  lockedAt: string,
): Promise<GateFailure[]> {
  const wrong: string[] = [];
  for (const file of await worktree.changed(lockedAt)) {
    if (mayChange("implementer", file, locked)) continue;
    const now = await worktree.blob("HEAD", file);
    if (now !== (await worktree.blob(worktree.main, file))) wrong.push(file);
  }
  return outside("implementer", wrong, locked);
}

async function light(
  { pnpm }: GateTools,
  scripts: string[][],
): Promise<GateFailure[]> {
  const failures: GateFailure[] = [];
  for (const script of scripts) {
    const result = await pnpm(script);
    if (result.code !== 0) {
      failures.push(failure(script.join(" "), result.output));
    }
  }
  return failures;
}

const TargetsSchema = z.array(
  z.object({ path: z.string(), files: z.array(z.string()) }),
);

/** The mutation floor on the files this branch changed, as CI checks it. */
async function mutation({ pnpm, heavy }: GateTools): Promise<GateResult> {
  const listed = await pnpm(["--silent", "mutation:targets"]);
  if (listed.code !== 0) {
    return { failures: [failure("mutation:targets", listed.output)] };
  }
  const targets = TargetsSchema.parse(JSON.parse(listed.stdout));
  const scored: string[] = [];
  for (const { path, files } of targets) {
    const result = await heavy(
      ["exec", "stryker", "run", "--mutate", files.join(",")],
      path,
    );
    if (result.code === 0) scored.push(path);
    // Only integration or E2E tests reach these files: nothing to score.
    else if (!result.output.includes("No tests were executed")) {
      return { failures: [failure(`stryker ${path}`, result.output)] };
    }
  }
  if (scored.length === 0) return { failures: [] };
  const floor = await pnpm(["mutation:floor", ...scored]);
  return {
    failures: floor.code === 0 ? [] : [failure("mutation:floor", floor.output)],
    mutation: floor.stdout,
  };
}

export function failure(check: string, output: string): GateFailure {
  return {
    check,
    output: output.slice(-TAIL),
    signature: `${check}:${fingerprint(output)}`,
  };
}

// eslint-disable-next-line no-control-regex -- terminal colours start with the escape character
const COLOURS = /\u001b\[[0-9;]*m/g;

/**
 * A hash of the lines that name a failure, without what differs between two
 * runs of it: colours, numbers, hashes and the order tests finish in.
 */
function fingerprint(output: string): string {
  const lines = output
    .replace(COLOURS, "")
    .split("\n")
    .map((line) => line.replace(/\b[0-9a-f]{7,40}\b|\d+/g, "#").trim())
    .filter((line) => line !== "");
  const telling = lines.filter((line) => /[✗✘×✖]|fail|error/i.test(line));
  const named = [...new Set(telling.length > 0 ? telling : lines)].sort();
  return createHash("sha256")
    .update(named.join("\n"))
    .digest("hex")
    .slice(0, 16);
}

/** Stops a task when one check fails the same way three times running. */
export class StallRule {
  readonly #runs = new Map<string, number>();

  record({ failures }: GateResult): void {
    const now = new Set(failures.map((f) => f.signature));
    for (const seen of this.#runs.keys()) {
      if (!now.has(seen)) this.#runs.delete(seen);
    }
    for (const { check, signature } of failures) {
      const times = (this.#runs.get(signature) ?? 0) + 1;
      this.#runs.set(signature, times);
      if (times >= 3) {
        throw new Blocked(
          `stalled: ${check} failed the same way ${String(times)} times running`,
        );
      }
    }
  }
}
