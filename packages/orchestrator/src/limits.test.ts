// What a task may use, with the real worker.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Transient } from "./errors.ts";
import { blocker, fakeQuery, review } from "./testing/agents.ts";
import { addTask, createDeps } from "./testing/factory.ts";
import { hang, never, setup } from "./testing/setup.ts";
import { commit, team } from "./testing/team.ts";
import { work, type WorkerDeps } from "./worker.ts";

describe("limits", () => {
  const blocked = async (deps: WorkerDeps) => {
    await work(deps, never);
    const task = deps.db.task(7);
    expect(task?.blockedOn).toBe("limit");
    return task?.reason;
  };

  it("blocks on the time limit, and a resume grants a fresh window", async () => {
    const { repo, agents } = setup();
    const deps = createDeps(repo.root, agents({ implementer: hang }));
    // 0.005 minutes is 300 ms of running.
    addTask(deps, { minutes: 1 });
    const held = deps.db.acquire("time", "x", 1000);
    if (held === undefined) throw new Error("taken");
    deps.db.useTime(held, 7, 59_900);
    expect(await blocked(deps)).toContain("time limit of 1 minutes");
    expect(deps.db.resumeTask(7, 1, "")).toBe(true);
    expect(deps.db.task(7)).toMatchObject({ attempt: 2, usedMs: 0 });
  });

  it("blocks on the spend budget, giving each agent only what is left", async () => {
    const { repo } = setup();
    const budgets: number[] = [];
    const deps = createDeps(
      repo.root,
      fakeQuery((session) => {
        budgets.push(session.options.maxBudgetUsd ?? 0);
        return team(session);
      }),
    );
    addTask(deps, { budgetUsd: 0.6 });
    expect(await blocked(deps)).toContain("the budget of $0.6 is spent");
    // Each session costs $0.25: the planner, the critic, then the implementer.
    expect(budgets).toHaveLength(3);
    expect(budgets[0]).toBeCloseTo(0.6);
    expect(budgets[1]).toBeCloseTo(0.35);
    expect(budgets[2]).toBeCloseTo(0.1);
  });

  it("blocks on the token budget", async () => {
    const { repo, agents } = setup();
    const deps = createDeps(repo.root, agents({ implementer: hang }));
    // The planner and critic use 400; the implementer's first reply passes it.
    deps.factory.settings.tokens = 450;
    addTask(deps);
    expect(await blocked(deps)).toContain("token budget");
  });

  it("tries an agent that breaks three more times, and charges each try", async () => {
    const { repo, agents } = setup();
    let tries = 0;
    const deps = createDeps(
      repo.root,
      agents({
        reviewer: () => {
          if (++tries <= 3) throw new Transient("overloaded");
          return review();
        },
      }),
    );
    addTask(deps);
    await work(deps, never);
    expect(deps.db.task(7)?.state).toBe("done");
    expect(tries).toBe(4);
    expect(
      deps.db.agentRuns(7).filter((run) => run.role === "reviewer"),
    ).toHaveLength(4);
  });

  it("drops changes a reviewer made, and ignores findings it is unsure of", async () => {
    const { repo, tree, agents } = setup();
    const deps = createDeps(
      repo.root,
      agents({
        reviewer: (session) => {
          commit(session, "src/sneaky.ts", "export {};\n");
          return review({ findings: [blocker({ confidence: 0.5 })] });
        },
      }),
    );
    addTask(deps);
    await work(deps, never);
    expect(deps.db.task(7)?.state).toBe("done");
    expect(existsSync(join(tree, "src/sneaky.ts"))).toBe(false);
  });
});
