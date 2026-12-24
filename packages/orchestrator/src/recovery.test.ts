// Crash recovery: a real worker process is killed in the middle of a task,
// and the next one goes on from what it left.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { lockProcess } from "./db.ts";
import { blocker, review } from "./testing/agents.ts";
import { addTask, createDeps } from "./testing/factory.ts";
import { hang, never, setup } from "./testing/setup.ts";
import { commit, team } from "./testing/team.ts";
import { Shutdown, work } from "./worker.ts";

describe("a worker that is killed in the middle", () => {
  it("goes on where it stopped, after cleaning up what it left", async () => {
    const { repo, roles, tree, git, agents } = setup();
    const cleaned: string[] = [];
    const deps = {
      ...createDeps(
        repo.root,
        agents({
          implementer: (session) => {
            prompt = session.prompt;
            return team(session);
          },
        }),
      ),
      cleanContainers: (prefix: string) => {
        cleaned.push(prefix);
        return Promise.resolve();
      },
    };
    let prompt = "";
    addTask(deps);

    const script = fileURLToPath(
      new URL("./testing/doomed-worker.ts", import.meta.url),
    );
    const child = spawn(process.execPath, [script, repo.root], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    await new Promise((resolve) => child.stdout.once("data", resolve));
    expect(lockProcess(join(repo.root, "state/worker.lock"))).toBeUndefined();
    const ended = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGKILL");
    await ended;

    // What a killed process leaves: a running task, its leases and a ticket.
    expect(deps.db.task(7)?.state).toBe("running");
    expect(deps.db.leases().map((lease) => lease.name)).toEqual([
      "task:7",
      "heavy:0",
    ]);
    expect(roles).toEqual([]);

    const lock = lockProcess(join(repo.root, "state/worker.lock"));
    expect(lock).toBeDefined();
    await work(deps, never);
    lock?.release();

    expect(deps.db.task(7)).toMatchObject({ state: "done", attempt: 1 });
    // Planning is not paid for twice, and the half-done work is kept.
    expect(roles).toEqual(["implementer", "reviewer"]);
    expect(prompt).toContain("An earlier run of this step was cut off");
    expect(existsSync(join(tree, "src/half.ts"))).toBe(true);
    expect(git("status", "--porcelain")).toBe("");
    expect(
      deps.db.agentRuns(7).map((run) => `${run.role} ${run.outcome}`),
    ).toEqual(expect.arrayContaining(["implementer lost", "implementer ok"]));
    expect(deps.db.leases()).toEqual([]);
    expect(deps.db.nextTicket()).toBeUndefined();
    expect(cleaned[0]).toBe("");
  });

  it("starts an interrupted planner over from a clean worktree", async () => {
    const { repo, roles, tree, agents } = setup();
    const deps = createDeps(
      repo.root,
      agents({
        planner: async (session) => {
          commit(session, "plans/half.md", "half a plan\n");
          stop.abort(new Shutdown());
          return hang(session);
        },
      }),
    );
    const stop = new AbortController();
    addTask(deps);
    await work(deps, stop.signal);
    // A stopping service puts the task back, in the same attempt.
    expect(deps.db.task(7)).toMatchObject({ state: "queued", attempt: 1 });
    expect(deps.db.leases()).toEqual([]);

    await work({ ...deps, query: agents() }, never);
    expect(deps.db.task(7)?.state).toBe("done");
    expect(existsSync(join(tree, "plans/half.md"))).toBe(false);
    expect(roles.filter((role) => role === "planner")).toHaveLength(2);
    expect(roles.filter((role) => role === "critic")).toHaveLength(1);
  });

  it("keeps the findings of a review when it stops before the next one", async () => {
    const { repo, roles, agents } = setup();
    const stop = new AbortController();
    const prompts: string[] = [];
    let built = 0;
    const deps = createDeps(
      repo.root,
      agents({
        implementer: (session) => {
          if (++built === 1) return team(session);
          stop.abort(new Shutdown());
          return hang(session);
        },
        reviewer: () =>
          review({
            findings: [blocker({ category: "test", body: "one thing" })],
          }),
      }),
    );
    addTask(deps);
    await work(deps, stop.signal);
    expect(deps.db.task(7)?.state).toBe("queued");

    const query = agents({
      reviewer: (session) => {
        prompts.push(session.prompt);
        return review({ earlier: [{ id: "R1-1", state: "fixed", why: "" }] });
      },
    });
    await work({ ...deps, query }, never);
    expect(deps.db.task(7)?.state).toBe("done");
    expect(roles.filter((role) => role === "reviewer")).toHaveLength(2);
    expect(prompts[0]).toContain('"id": "R1-1"');
    expect(prompts[0]).toContain("one thing");
  });
});
