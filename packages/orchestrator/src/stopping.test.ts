// The ways a task stops or waits for its owner, with the real worker.
import { describe, expect, it } from "vitest";
import { abortReason, Blocked, sleep } from "./errors.ts";

import { addTask, createDeps } from "./testing/factory.ts";
import { write } from "./testing/repo.ts";
import { hang, never, setup } from "./testing/setup.ts";
import { Shutdown, work } from "./worker.ts";

describe("stopping", () => {
  it("fails when main itself is broken", async () => {
    const { repo, roles, agents } = setup();
    write(repo.root, "fail/check", "main is red");
    const deps = createDeps(repo.root, agents());
    addTask(deps);
    await work(deps, never);
    expect(deps.db.task(7)).toMatchObject({ state: "failed" });
    expect(deps.db.task(7)?.reason).toContain("main is red");
    expect(roles).toEqual([]);
  });

  it("waits for the owner's OK on the plan, then builds that plan", async () => {
    const { repo, roles, agents } = setup();
    const deps = createDeps(repo.root, agents());
    addTask(deps, { autonomy: "ask" });
    await work(deps, never);
    expect(deps.db.task(7)).toMatchObject({
      state: "blocked",
      blockedOn: "plan",
    });
    expect(roles).not.toContain("implementer");
    deps.db.resumeTask(7, 1, "");
    await work(deps, never);
    expect(deps.db.task(7)).toMatchObject({ state: "done", attempt: 1 });
    expect(roles.filter((role) => role === "planner")).toHaveLength(1);
  });

  it("stops a running task when the owner says so", async () => {
    const { repo, agents } = setup();
    const deps = createDeps(
      repo.root,
      agents({
        implementer: (session) => {
          deps.db.stopTask(7, "the owner said stop");
          return hang(session);
        },
      }),
    );
    addTask(deps);
    await work(deps, never);
    expect(deps.db.task(7)).toMatchObject({
      state: "failed",
      reason: "the owner said stop",
    });
  });

  it("writes nothing more once another run holds its lease", async () => {
    const { repo, agents } = setup();
    const deps = createDeps(
      repo.root,
      agents({
        implementer: async (session) => {
          const [lease] = deps.db.leases();
          if (lease !== undefined) deps.db.release(lease);
          deps.db.acquire("task:7", "another-run", 60_000);
          return hang(session);
        },
      }),
    );
    addTask(deps);
    const stop = new AbortController();
    const working = work(deps, stop.signal);
    while (deps.db.leases()[0]?.runId !== "another-run") await sleep(10);
    await sleep(200);
    stop.abort(new Shutdown());
    await working;
    expect(deps.db.task(7)?.state).toBe("running");
    expect(deps.db.leases()).toMatchObject([{ runId: "another-run" }]);
    expect(abortReason(stop.signal)).toBeInstanceOf(Shutdown);
  });
});

describe("in ship mode", () => {
  it("reports a blocked task on its issue, with its work on a wip branch", async () => {
    const { repo, git, agents } = setup();
    const comments: string[] = [];
    const labels: unknown[] = [];
    const deps = createDeps(
      repo.root,
      agents({
        reviewer: () => {
          throw new Blocked("never mind");
        },
      }),
      {
        mode: "ship",
        broker: {
          comment: (_issue, body) => {
            comments.push(body);
            return Promise.resolve();
          },
          label: (_issue, change) => {
            labels.push(change);
            return Promise.resolve();
          },
        },
      },
    );
    deps.factory.settings.tokens = 450;
    addTask(deps);
    await work(deps, never);
    expect(deps.db.task(7)?.state).toBe("blocked");
    expect(comments).toHaveLength(1);
    expect(comments[0]).toContain("token budget");
    expect(labels).toEqual([
      { add: ["factory:working"], remove: ["needs-human"] },
      { add: ["needs-human"], remove: ["factory:working"] },
    ]);
    expect(repo.remoteHead("wip/7")).toBe(git("rev-parse", "HEAD"));
  });

  it("goes on when GitHub refuses the working label", async () => {
    const { repo, agents } = setup();
    const deps = createDeps(repo.root, agents(), {
      mode: "ship",
      broker: {
        openPullFor: () => Promise.resolve(undefined),
        openPull: () => Promise.resolve({ number: 1, html_url: "https://x/1" }),
        label: () => Promise.reject(new Error("GitHub is down")),
      },
    });
    addTask(deps);
    write(repo.root, "owner-review.json", '{"matched":true,"rules":["auth"]}');
    await work(deps, never);
    expect(deps.db.task(7)?.state).toBe("done");
  });

  it("opens the PR from the pushed branch", async () => {
    const { repo, git, agents } = setup();
    const labels: unknown[] = [];
    const deps = createDeps(repo.root, agents(), {
      mode: "ship",
      broker: {
        openPullFor: () => Promise.resolve(undefined),
        openPull: () => Promise.resolve({ number: 1, html_url: "https://x/1" }),
        label: (_issue, change) => {
          labels.push(change);
          return Promise.resolve();
        },
      },
    });
    addTask(deps);
    write(repo.root, "owner-review.json", '{"matched":true,"rules":["auth"]}');
    await work(deps, never);
    expect(deps.db.task(7)).toMatchObject({
      state: "done",
      url: "https://x/1",
    });
    expect(repo.remoteHead("task/7")).toBe(git("rev-parse", "HEAD"));
    expect(labels).toEqual([
      { add: ["factory:working"], remove: ["needs-human"] },
      { remove: ["factory:working"] },
    ]);
  });

  it("still ends the task when GitHub cannot be told", async () => {
    const { repo, agents } = setup();
    const lines: string[] = [];
    const deps = createDeps(repo.root, agents({ planner: () => ({}) }), {
      mode: "ship",
    });
    addTask(deps);
    await work({ ...deps, log: (line) => lines.push(line) }, never);
    expect(deps.db.task(7)?.state).toBe("blocked");
    expect(lines.join("\n")).toContain("could not report");
  });
});
