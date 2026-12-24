// One git worktree and branch per task, and the git steps the flow needs.
// Fetches and pushes go through the broker, which holds the GitHub key.
import { execFileSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { Transient } from "./errors.ts";
import type { Exec } from "./exec.ts";
import type { Range } from "./ledger.ts";

export const MAIN = "refs/remotes/origin/main";

/**
 * Where a test task's fixed start is kept. A task with one treats it as
 * main: it starts there, is compared with it, and never moves with main.
 */
export const baseRef = (issue: number) => `refs/factory/base/${String(issue)}`;

/**
 * Pins issue `issue` to start from `commit` instead of main, for a test
 * task that redoes work main already has (`cli.ts add --base`). Run
 * before the task's first worktree exists. Throws if the commit is unknown.
 */
export function pinBase(repoDir: string, issue: number, commit: string): void {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repoDir, encoding: "utf8" }).trim();
  const sha = git("rev-parse", "--verify", "--quiet", `${commit}^{commit}`);
  git("update-ref", baseRef(issue), sha);
}

export type Sync =
  | { status: "current" }
  /** Main moved; the branch now sits on top of it. */
  | { status: "rebased"; head: string }
  | { status: "conflict"; files: string[] };

export interface Worktree {
  path: string;
  /** The ref this task treats as main: MAIN, or its pinned base. */
  main: string;
  head(): Promise<string>;
  /** Files with changes that are not committed. */
  dirty(): Promise<string[]>;
  /** Files that differ between two commits. */
  changed(from: string, to?: string): Promise<string[]>;
  /** A file's content ID at a commit, or undefined if it is not there. */
  blob(commit: string, file: string): Promise<string | undefined>;
  /** Where this task changed `file` since commit `from`, in lines of HEAD. */
  changedLines(from: string, file: string): Promise<Range[]>;
  /** How many lines a file has at HEAD, or undefined if it is not there. */
  lineCount(file: string): Promise<number | undefined>;
  /** Drops every commit and change after `commit`. */
  reset(commit: string): Promise<void>;
  commitAll(message: string): Promise<void>;
  /** Commits on the branch that main does not have. */
  ahead(): Promise<number>;
  /** The commit of main this branch starts from. */
  mergeBase(): Promise<string>;
  /** Fetches main and rebases onto it. A conflict leaves the branch as it was. */
  sync(): Promise<Sync>;
  /** Pushes HEAD to `branch` unless GitHub already has it there. */
  push(branch: string): Promise<void>;
}

export async function createWorktree({
  exec,
  env,
  signal,
  repoDir,
  path,
  issue,
  broker,
  runId,
}: {
  exec: Exec;
  env: Record<string, string>;
  signal: AbortSignal;
  repoDir: string;
  path: string;
  issue: number;
  broker: { url: string; token: string };
  runId: string;
}): Promise<Worktree> {
  const branch = `task/${String(issue)}`;
  const remote = `${broker.url}/git`;

  async function run(
    cwd: string,
    args: string[],
    { allowFailure = false, remoteAccess = false } = {},
  ) {
    const result = await exec("git", args, {
      cwd,
      signal,
      env: remoteAccess ? withBroker(env, broker.token, runId) : env,
    });
    if (result.code === 0 || allowFailure) return result;
    const failure = `git ${args.slice(0, 2).join(" ")} failed: ${result.output.trim()}`;
    // A refusal is an answer; anything else on the way there may pass.
    throw remoteAccess && !/\[(?:remote )?rejected\]/.test(result.output)
      ? new Transient(failure)
      : new Error(failure);
  }
  const git = async (...args: string[]) =>
    (await run(path, args)).stdout.trim();
  const lines = (text: string) =>
    text.split("\n").filter((line) => line !== "");
  const fetchMain = () =>
    run(repoDir, ["fetch", "--quiet", remote, `+refs/heads/main:${MAIN}`], {
      remoteAccess: true,
    });

  const pinned = await run(
    repoDir,
    ["rev-parse", "--verify", "--quiet", baseRef(issue)],
    { allowFailure: true },
  );
  const main = pinned.code === 0 ? baseRef(issue) : MAIN;

  async function open(): Promise<void> {
    if (existsSync(join(path, ".git"))) {
      // A killed git leaves its lock, and maybe half a rebase.
      const lock = await git(
        "rev-parse",
        "--path-format=absolute",
        "--git-path",
        "index.lock",
      );
      rmSync(lock, { force: true });
      await run(path, ["rebase", "--abort"], { allowFailure: true });
      return;
    }
    await fetchMain();
    await run(repoDir, ["worktree", "prune"]);
    const known = await run(
      repoDir,
      ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`],
      { allowFailure: true },
    );
    await run(
      repoDir,
      known.code === 0
        ? ["worktree", "add", "--quiet", path, branch]
        : [
            "worktree",
            "add",
            "--quiet",
            "--no-track",
            "-b",
            branch,
            path,
            main,
          ],
    );
  }
  await open();

  const head = () => git("rev-parse", "HEAD");
  const mergeBase = () => git("merge-base", main, "HEAD");

  /** The lines of HEAD that differ from `from`. */
  async function hunks(from: string, file: string): Promise<Range[]> {
    const diff = await git(
      "diff",
      "--unified=0",
      "--no-renames",
      "--no-color",
      "--no-ext-diff",
      from,
      "HEAD",
      "--",
      `:(literal)${file}`,
    );
    // Every line of a file starts with + or - here, so only headers match.
    return [...diff.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)].map(
      ([, start, count = "1"]) => {
        const first = Number(start);
        // Nothing is left of a deletion: it sits between two lines.
        return [first, first + Math.max(Number(count) - 1, 0)];
      },
    );
  }

  return {
    path,
    main,
    head,
    dirty: async () =>
      lines((await run(path, ["status", "--porcelain"])).stdout).map((line) =>
        line.slice(3),
      ),
    changed: async (from, to = "HEAD") =>
      lines(await git("diff", "--name-only", "--no-renames", from, to)),
    blob: async (commit, file) => {
      const found = await run(
        path,
        ["rev-parse", "--verify", "--quiet", `${commit}:${file}`],
        { allowFailure: true },
      );
      return found.code === 0 ? found.stdout.trim() : undefined;
    },
    changedLines: async (from, file) => {
      if (!isInside(file)) return [];
      const since = await hunks(from, file);
      const base = await mergeBase();
      if ((await git("merge-base", main, from)) === base) return since;
      // Rebased since `from`: main's own changes are in there too.
      const own = await hunks(base, file);
      return since.filter(([first, last]) =>
        own.some(([start, end]) => first <= end && last >= start),
      );
    },
    lineCount: async (file) => {
      if (!isInside(file)) return undefined;
      const found = await run(
        path,
        ["grep", "--count", "-e", "", "HEAD", "--", `:(literal)${file}`],
        { allowFailure: true },
      );
      return found.code === 0
        ? Number(/:(\d+)\s*$/.exec(found.stdout)?.[1])
        : undefined;
    },
    reset: async (commit) => {
      await git("reset", "--quiet", "--hard", commit);
      await git("clean", "-fdq");
    },
    commitAll: async (message) => {
      await git("add", "--all");
      await git("commit", "--quiet", "-m", message);
    },
    ahead: async () =>
      Number(await git("rev-list", "--count", `${main}..HEAD`)),
    mergeBase,
    sync: async () => {
      await fetchMain();
      const behind = await git("rev-list", "--count", `HEAD..${main}`);
      if (behind === "0") return { status: "current" };
      const rebase = await run(path, ["rebase", main], { allowFailure: true });
      if (rebase.code === 0) return { status: "rebased", head: await head() };
      const files = lines(await git("diff", "--name-only", "--diff-filter=U"));
      await git("rebase", "--abort");
      return { status: "conflict", files };
    },
    push: async (to) => {
      const ref = `refs/heads/${to}`;
      const sha = await head();
      const listed = await run(path, ["ls-remote", remote, ref], {
        remoteAccess: true,
      });
      const there = listed.stdout.split("\t")[0]?.trim() ?? "";
      if (there === sha) return;
      // Only over the commit we just saw, never over someone else's push.
      await run(
        path,
        [
          "push",
          "--quiet",
          `--force-with-lease=${ref}:${there}`,
          remote,
          `HEAD:${ref}`,
        ],
        { remoteAccess: true },
      );
    },
  };
}

/** A path an agent gave that git can look up in the repo. */
function isInside(file: string): boolean {
  return file !== "" && !isAbsolute(file) && !file.split("/").includes("..");
}

/**
 * Adds the broker's headers to git's settings. In the environment and not in
 * the arguments, which every process on the box can list.
 */
function withBroker(
  env: Record<string, string>,
  token: string,
  event: string,
): Record<string, string> {
  const count = Number(env["GIT_CONFIG_COUNT"] ?? "0");
  const out = { ...env, GIT_CONFIG_COUNT: String(count + 2) };
  return {
    ...out,
    [`GIT_CONFIG_KEY_${String(count)}`]: "http.extraHeader",
    [`GIT_CONFIG_VALUE_${String(count)}`]: `Authorization: Bearer ${token}`,
    [`GIT_CONFIG_KEY_${String(count + 1)}`]: "http.extraHeader",
    [`GIT_CONFIG_VALUE_${String(count + 1)}`]: `x-factory-event: ${event}`,
  };
}
