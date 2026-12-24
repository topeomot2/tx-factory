import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { Transient } from "./errors.ts";
import { childEnv, createExec, type Exec } from "./exec.ts";
import { treeProcesses } from "./processes.ts";
import { BOT, createRepo, write, type TestRepo } from "./testing/repo.ts";
import { baseRef, createWorktree, MAIN, pinBase } from "./worktree.ts";

const exec = createExec(treeProcesses(), "t7");
const TOKEN = "orchestrator-token-value";
let repo: TestRepo;

beforeEach(() => {
  repo = createRepo({ "a.txt": "one\n", "b.txt": "one\n" });
});

const open = (more: { exec?: Exec; url?: string } = {}) =>
  createWorktree({
    exec: more.exec ?? exec,
    env: childEnv(process.env, "t7", BOT),
    signal: new AbortController().signal,
    repoDir: repo.repoDir,
    path: join(repo.root, "worktrees/7"),
    issue: 7,
    broker: { url: more.url ?? repo.brokerUrl, token: TOKEN },
    runId: "t7",
  });

describe("a test task pinned to an older start", () => {
  it("starts at its base, is compared with it, and never moves with main", async () => {
    const base = repo.git(repo.repoDir, "rev-parse", "HEAD");
    repo.pushToMain("late.txt", "pushed after the clone\n");
    pinBase(repo.repoDir, 7, base);

    const tree = await open();

    expect(tree.main).toBe(baseRef(7));
    expect(await tree.head()).toBe(base);
    expect(await tree.mergeBase()).toBe(base);
    expect(await tree.ahead()).toBe(0);
    expect(existsSync(join(tree.path, "late.txt"))).toBe(false);
    write(tree.path, "c.txt", "c");
    await tree.commitAll("Add c");
    expect(await tree.ahead()).toBe(1);
    expect(await tree.blob(tree.main, "c.txt")).toBeUndefined();
    repo.pushToMain("later.txt", "and again\n");
    expect(await tree.sync()).toEqual({ status: "current" });
    expect(existsSync(join(tree.path, "later.txt"))).toBe(false);
  });

  it("is only for the issue it was pinned for", async () => {
    pinBase(repo.repoDir, 8, repo.git(repo.repoDir, "rev-parse", "HEAD"));
    const tree = await open();
    expect(tree.main).toBe(MAIN);
  });

  it("refuses a commit the repo does not have", () => {
    expect(() => {
      pinBase(repo.repoDir, 7, "0000000000000000000000000000000000000001");
    }).toThrow();
  });
});

describe("a task's worktree", () => {
  it("starts on a branch of its own at main as it is now", async () => {
    repo.pushToMain("late.txt", "pushed after the clone\n");
    const tree = await open();
    expect(await tree.head()).toBe(repo.remoteHead("main"));
    expect(repo.git(tree.path, "branch", "--show-current")).toBe("task/7");
    expect(await tree.ahead()).toBe(0);
    expect(await tree.mergeBase()).toBe(repo.remoteHead("main"));
    expect(tree.main).toBe(MAIN);
  });

  it("sees, commits and drops changes", async () => {
    const tree = await open();
    const start = await tree.head();
    expect(await tree.dirty()).toEqual([]);
    write(tree.path, "new/c.txt", "c");
    writeFileSync(join(tree.path, "a.txt"), "two\n");
    expect(await tree.dirty()).toEqual(["a.txt", "new/"]);
    await tree.commitAll("Change things");
    expect(await tree.dirty()).toEqual([]);
    expect(await tree.ahead()).toBe(1);
    expect(await tree.changed(start)).toEqual(["a.txt", "new/c.txt"]);
    expect(await tree.blob("HEAD", "new/c.txt")).toMatch(/^[0-9a-f]{40}$/);
    expect(await tree.blob(MAIN, "new/c.txt")).toBeUndefined();
    write(tree.path, "left.txt", "over");
    await tree.reset(start);
    expect(await tree.head()).toBe(start);
    expect(existsSync(join(tree.path, "left.txt"))).toBe(false);
  });

  it("commits as the factory's bot", async () => {
    const tree = await open();
    write(tree.path, "c.txt", "c");
    await tree.commitAll("x");
    expect(repo.git(tree.path, "log", "-1", "--format=%an %cn")).toBe(
      `${BOT} ${BOT}`,
    );
  });

  it("is found again after a crash, with its work and without git's locks", async () => {
    const tree = await open();
    write(tree.path, "c.txt", "c");
    await tree.commitAll("work");
    const head = await tree.head();
    write(tree.path, "d.txt", "not committed");
    const lock = repo.git(tree.path, "rev-parse", "--git-path", "index.lock");
    writeFileSync(lock, "");
    const again = await open();
    expect(await again.head()).toBe(head);
    expect(await again.dirty()).toEqual(["d.txt"]);
    await again.commitAll("goes on");
  });

  it("takes its branch up again if only the folder is gone", async () => {
    const tree = await open();
    write(tree.path, "c.txt", "c");
    await tree.commitAll("work");
    const head = await tree.head();
    repo.git(repo.repoDir, "worktree", "remove", tree.path);
    expect(await (await open()).head()).toBe(head);
  });
});

describe("keeping up with main", () => {
  it("does nothing while main has not moved", async () => {
    expect(await (await open()).sync()).toEqual({ status: "current" });
  });

  it("moves the work on top of a newer main", async () => {
    const tree = await open();
    writeFileSync(join(tree.path, "a.txt"), "ours\n");
    await tree.commitAll("ours");
    repo.pushToMain("b.txt", "theirs\n");
    const sync = await tree.sync();
    expect(sync).toEqual({ status: "rebased", head: await tree.head() });
    expect(readFileSync(join(tree.path, "b.txt"), "utf8")).toBe("theirs\n");
    expect(readFileSync(join(tree.path, "a.txt"), "utf8")).toBe("ours\n");
  });

  it("names the files of a conflict and leaves the work as it was", async () => {
    const tree = await open();
    writeFileSync(join(tree.path, "a.txt"), "ours\n");
    await tree.commitAll("ours");
    const head = await tree.head();
    repo.pushToMain("a.txt", "theirs\n");
    expect(await tree.sync()).toEqual({ status: "conflict", files: ["a.txt"] });
    expect(await tree.head()).toBe(head);
    expect(await tree.dirty()).toEqual([]);
  });
});

describe("pushing", () => {
  it("pushes the work, again after a rebase, and nothing the second time", async () => {
    const tree = await open();
    writeFileSync(join(tree.path, "a.txt"), "ours\n");
    await tree.commitAll("ours");
    await tree.push("task/7");
    expect(repo.remoteHead("task/7")).toBe(await tree.head());
    await tree.push("task/7");
    repo.pushToMain("b.txt", "theirs\n");
    await tree.sync();
    await tree.push("task/7");
    expect(repo.remoteHead("task/7")).toBe(await tree.head());
  });

  it("treats a broker it cannot reach as a failure that may pass", async () => {
    const tree = await open();
    const lost = await open({ url: join(repo.root, "nowhere") });
    await expect(lost.push("task/7")).rejects.toBeInstanceOf(Transient);
    expect(await tree.ahead()).toBe(0);
  });

  it("does not retry a push that was refused", async () => {
    write(
      repo.brokerUrl,
      "git/hooks/pre-receive",
      "#!/bin/sh\necho not approved >&2\nexit 1\n",
    );
    chmodSync(join(repo.brokerUrl, "git/hooks/pre-receive"), 0o755);
    const pushed = (await open()).push("task/7");
    await expect(pushed).rejects.toThrow("not approved");
    await expect(pushed).rejects.not.toBeInstanceOf(Transient);
  });

  it("keeps the token out of every argument", async () => {
    const seen: string[][] = [];
    const tokens: string[] = [];
    const tree = await open({
      exec: (command, args, options) => {
        seen.push([...args]);
        if (JSON.stringify(options.env).includes(TOKEN)) {
          tokens.push(args[0] ?? "");
        }
        return exec(command, args, options);
      },
    });
    await tree.push("task/7");
    expect(JSON.stringify(seen)).not.toContain(TOKEN);
    expect(tokens).toEqual(["fetch", "ls-remote", "push"]);
  });
});

describe("what a task changed since a commit", () => {
  const lines = (count: number, more: Record<number, string> = {}) =>
    Array.from(
      { length: count },
      (_, n) => `${more[n + 1] ?? `line ${String(n + 1)}`}\n`,
    ).join("");

  it("is the lines of HEAD it added or changed, or the place it deleted from", async () => {
    const tree = await open();
    write(tree.path, "new.txt", lines(20));
    await tree.commitAll("Add new");
    const from = await tree.head();
    const text = lines(20, { 3: "@@ -1 +9 @@", 4: "changed" });
    write(tree.path, "new.txt", text.replace("line 10\n", ""));
    await tree.commitAll("Change new");
    expect(await tree.changedLines(from, "new.txt")).toEqual([
      [3, 4],
      [9, 9],
    ]);
    expect(await tree.changedLines(from, "a.txt")).toEqual([]);
    const last = await tree.head();
    write(tree.path, "new.txt", "");
    await tree.commitAll("Empty new");
    expect(await tree.changedLines(last, "new.txt")).toEqual([[0, 0]]);
  });

  it("leaves out what main changed, after a rebase", async () => {
    repo.pushToMain("a.txt", lines(40));
    const tree = await open();
    write(tree.path, "a.txt", lines(40, { 2: "mine" }));
    await tree.commitAll("Change a");
    const from = await tree.head();
    repo.pushToMain("a.txt", lines(40, { 20: "theirs" }));
    repo.pushToMain("b.txt", "theirs\n");
    expect((await tree.sync()).status).toBe("rebased");
    expect(await tree.changedLines(from, "a.txt")).toEqual([]);
    expect(await tree.changedLines(from, "b.txt")).toEqual([]);
    write(
      tree.path,
      "a.txt",
      lines(40, { 2: "mine", 20: "theirs", 39: "new" }),
    );
    await tree.commitAll("Change a again");
    expect(await tree.changedLines(from, "a.txt")).toEqual([[39, 39]]);
  });

  it("knows a file's length at HEAD, and nothing outside the repo", async () => {
    const tree = await open();
    write(tree.path, "n.txt", "one\n\nthree");
    await tree.commitAll("Add n");
    write(tree.path, "n.txt", "not committed\n");
    expect(await tree.lineCount("n.txt")).toBe(3);
    for (const path of ["gone.txt", "*.txt", "", "../x", "/etc/passwd"]) {
      expect(await tree.lineCount(path)).toBeUndefined();
      expect(await tree.changedLines("HEAD", path)).toEqual([]);
    }
  });
});
