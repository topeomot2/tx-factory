// Runs one command to its end, then kills whatever it left running.
import type { ChildProcess } from "node:child_process";
import { abortReason } from "./errors.ts";
import type { Processes } from "./processes.ts";

/** The end of a command's output is what says why it failed. */
const KEEP = 400_000;

export interface ExecResult {
  code: number;
  stdout: string;
  /** stdout and stderr, as they came. */
  output: string;
}

export interface ExecOptions {
  cwd: string;
  env: Record<string, string>;
  signal: AbortSignal;
  timeoutMs?: number;
}

/** Resolves with the exit code, whatever it is; rejects only on an abort. */
export type Exec = (
  command: string,
  args: readonly string[],
  options: ExecOptions,
) => Promise<ExecResult>;

/** `runId` names the process groups, so a run's leftovers can be found. */
export function createExec(processes: Processes, runId: string): Exec {
  let count = 0;
  return async (
    command,
    args,
    { cwd, env, signal, timeoutMs = 30 * 60_000 },
  ) => {
    if (signal.aborted) throw abortReason(signal);
    const group = processes.group(`${runId}.x${String(++count)}`);
    const child = group.spawn(command, args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let output = "";
    child.stdout?.setEncoding("utf8").on("data", (text: string) => {
      stdout = (stdout + text).slice(-KEEP);
      output = (output + text).slice(-KEEP);
    });
    child.stderr?.setEncoding("utf8").on("data", (text: string) => {
      output = (output + text).slice(-KEEP);
    });
    const closed = new Promise((resolve) => child.once("close", resolve));

    const stop = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
    const kill = () => void group.kill();
    stop.addEventListener("abort", kill, { once: true });
    let code: number;
    try {
      code = await exitCode(child);
    } finally {
      stop.removeEventListener("abort", kill);
      // Also after a normal end: what is left would hold the output open.
      await group.kill();
    }
    await closed;
    if (stop.aborted) {
      // Ours to report as a failure; the caller's abort is thrown.
      signal.throwIfAborted();
      output += `\n${command} was stopped after ${String(timeoutMs / 60_000)} minutes`;
      code = 124;
    }
    return { code, stdout, output };
  };
}

function exitCode(child: ChildProcess): Promise<number> {
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => {
      resolve(code ?? 137);
    });
  });
}

/** Passed on from our own environment; everything else stays behind. */
const PASSED = ["PATH", "HOME", "USER", "LANG", "LC_ALL", "TMPDIR", "SHELL"];

/**
 * The whole environment of every command and agent: an allowlist, so no
 * token of ours can reach them. Also who commits are from (`bot`, the
 * builder app's login), and the run ID the test containers are named after.
 *
 * Git hooks are off here: the pre-push hook runs every check again, and the
 * role locks and gates in this package already check the work, against the
 * task's own base.
 */
export function childEnv(
  source: Record<string, string | undefined>,
  runId: string,
  bot: string,
): Record<string, string> {
  const env: Record<string, string> = {
    CI: "true",
    FACTORY_RUN_ID: runId,
    GIT_AUTHOR_NAME: bot,
    GIT_COMMITTER_NAME: bot,
    GIT_AUTHOR_EMAIL: `${bot}@users.noreply.github.com`,
    GIT_COMMITTER_EMAIL: `${bot}@users.noreply.github.com`,
    GIT_TERMINAL_PROMPT: "0",
    GIT_EDITOR: "true",
    LEFTHOOK: "0",
  };
  for (const name of PASSED) {
    const value = source[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}
