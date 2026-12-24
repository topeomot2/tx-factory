// The worker with real git, SQLite and processes; only the agents, GitHub
// and Docker are faked. Also: recovery, limits and stopping.test.ts.
import {
  chmodSync,
  existsSync,
  readdirSync,
  readFileSync,
  utimesSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  blocker,
  critique,
  finding,
  plan,
  review,
  type Session,
} from "./testing/agents.ts";
import { addTask, createDeps, pnpmCalls } from "./testing/factory.ts";
import { write } from "./testing/repo.ts";
import { never, setup } from "./testing/setup.ts";
import { commit, team } from "./testing/team.ts";
import { work } from "./worker.ts";

describe("a dry run", () => {
  it("takes a task from its issue through the review, with real commits", async () => {
    const { repo, roles, tree, git, agents } = setup();
    const deps = createDeps(repo.root, agents());
    addTask(deps);
    await work(deps, never);
    expect(deps.db.task(7)).toMatchObject({
      state: "done",
      reason: "approved by the reviewer; a dry run pushes nothing",
    });
    expect(roles.toSorted()).toEqual([
      "critic",
      "implementer",
      "planner",
      "reviewer",
    ]);
    expect(git("log", "--format=%s", "origin/main..HEAD").split("\n")).toEqual([
      "Add src/thing.ts",
      "Record the owner's approval of #7 in its specs",
      "Add plans/issue-7.md",
      "Add specs/product/accounts.md",
    ]);
    const spec = readFileSync(join(tree, "specs/product/accounts.md"), "utf8");
    expect(spec).toContain("status: approved\nissue: 7");
    expect(spec).not.toContain("[draft]");
    expect(repo.remoteHead("*")).toBe(repo.remoteHead("main"));

    expect(pnpmCalls(repo.root)).toEqual([
      "install --frozen-lockfile",
      "check",
      "format:check",
      "check",
      "install --frozen-lockfile",
      "format:check",
      "check",
      "check:spec-ids",
      "check:todos",
      "test:integration",
      "test:e2e",
      "--silent mutation:targets",
      "check:owner-review",
    ]);
    const runs = deps.db.agentRuns(7);
    expect(runs.every((run) => run.outcome === "ok")).toBe(true);
    expect(deps.db.spent(7, 1)).toEqual({ usd: 1, tokens: 800 });
    expect(deps.db.leases()).toEqual([]);
    expect(readdirSync(join(repo.root, "state/transcripts"))).toHaveLength(4);
  });

  it("pushes a shadow branch from the main it started on, whatever else merges", async () => {
    const { repo, tree, git, agents } = setup();
    const deps = createDeps(
      repo.root,
      agents({
        reviewer: () => {
          repo.pushToMain("src/other.ts", "export {};\n");
          return review();
        },
      }),
      { mode: "shadow" },
    );
    addTask(deps);
    await work(deps, never);
    expect(deps.db.task(7)?.state).toBe("done");
    expect(repo.remoteHead("shadow/7")).toBe(git("rev-parse", "HEAD"));
    expect(existsSync(join(tree, "src/other.ts"))).toBe(false);
  });

  it("gives agents the broker's agent token and no other", async () => {
    const { repo, agents } = setup();
    let env: Session["options"]["env"];
    const deps = createDeps(
      repo.root,
      agents({
        reviewer: (session) => {
          env = session.options.env;
          return review();
        },
      }),
    );
    addTask(deps);
    await work(deps, never);
    expect(env?.["ANTHROPIC_AUTH_TOKEN"]).toBe("agent-token-value");
    expect(env?.["ANTHROPIC_BASE_URL"]).toMatch(/\/anthropic$/);
    expect(JSON.stringify(env)).not.toContain("orchestrator-token-value");
  });

  it("has the planner answer the critic once, keeps what the critic changed out, and logs the findings", async () => {
    const { repo, roles, tree, agents } = setup();
    const plannerPrompts: string[] = [];
    const deps = createDeps(
      repo.root,
      agents({
        planner: (session) => {
          plannerPrompts.push(session.prompt);
          const n = plannerPrompts.length;
          commit(session, "plans/issue-7.md", `# The plan, v${String(n)}\n`);
          return plan({
            criticAnswers:
              n === 1
                ? []
                : [{ finding: "ACC-1", decision: "fixed", why: "sharper" }],
          });
        },
        critic: (session) => {
          commit(session, "src/sneaky.ts", "export {};\n");
          return critique({ findings: [finding({ mutant: "always ok" })] });
        },
        reviewer: () =>
          roles.filter((role) => role === "reviewer").length === 1
            ? review({ findings: [blocker({ body: "a blocker" })] })
            : review(),
      }),
    );
    addTask(deps);
    await work(deps, never);
    expect(roles.slice(0, 3)).toEqual(["planner", "critic", "planner"]);
    expect(roles.filter((role) => role === "critic")).toHaveLength(1);
    expect(plannerPrompts[1]).toContain("the plan critic's findings");
    expect(plannerPrompts[1]).toContain("always ok");
    expect(existsSync(join(tree, "src/sneaky.ts"))).toBe(false);
    const logged = readFileSync(join(repo.root, "state/findings.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { source: string; issue: number });
    expect(logged[0]).toMatchObject({ source: "critic", issue: 7 });
    expect(logged[1]).toMatchObject({ source: "reviewer", issue: 7 });
    expect(logged).toHaveLength(2);
    expect(deps.db.task(7)?.state).toBe("done");
  });

  it("shows a review after a fix the review that sent the work back", async () => {
    const { repo, agents } = setup();
    const prompts: string[] = [];
    const deps = createDeps(
      repo.root,
      agents({
        reviewer: (session) => {
          prompts.push(session.prompt);
          return prompts.length === 1
            ? review({ findings: [blocker({ body: "the first blocker" })] })
            : review();
        },
      }),
    );
    addTask(deps);
    await work(deps, never);
    expect(deps.db.task(7)?.state).toBe("done");
    expect(prompts).toHaveLength(2);
    const given = 'source="your review of an earlier version"';
    expect(prompts[0]).not.toContain(given);
    expect(prompts[1]).toContain(given);
    expect(prompts[1]).toContain("the first blocker");
    expect(prompts[1]).toMatch(/at commit [0-9a-f]{40}: your review is below/);
  });

  it.each([
    ["a late test gap", { category: "test", late: true }, 2],
    ["a late rule problem", { category: "rules", late: true }, 2],
    ["a test gap in what changed", { category: "test", late: false }, 3],
    ["late wrong code", { category: "correctness", late: true }, 3],
  ] as const)("in a repeat review, %s", async (_name, finding, reviews) => {
    const { repo, agents } = setup();
    let count = 0;
    const deps = createDeps(
      repo.root,
      agents({
        reviewer: () => {
          count += 1;
          if (count === 1) return review({ findings: [blocker()] });
          return count === 2
            ? review({ findings: [blocker(finding)] })
            : review();
        },
      }),
    );
    addTask(deps);
    await work(deps, never);
    expect(deps.db.task(7)?.state).toBe("done");
    expect(count).toBe(reviews);
  });

  it("does not take a finding of a first review as late", async () => {
    const { repo, agents } = setup();
    let count = 0;
    const deps = createDeps(
      repo.root,
      agents({
        reviewer: () =>
          ++count === 1
            ? review({ findings: [blocker({ category: "test", late: true })] })
            : review(),
      }),
    );
    addTask(deps);
    await work(deps, never);
    expect(count).toBe(2);
  });

  it("records the approval of requirements a re-plan adds, in files its plan does not list", async () => {
    const { repo, tree, agents } = setup();
    let plans = 0;
    let reviews = 0;
    const deps = createDeps(
      repo.root,
      agents({
        planner: (session) => {
          if (++plans < 3) return team(session);
          // The answer to the review adds a requirement to another spec,
          // and lists only the plan file it changed.
          if (plans === 3)
            commit(
              session,
              "specs/modules/accounts.md",
              "---\nstatus: approved\nissue: 7\n---\n\n### ACC-2: Also works [draft]\n",
            );
          return plan({
            files: ["plans/issue-7.md"],
            requirements: ["ACC-1", "ACC-2"].map((id) => ({
              id,
              level: "module",
              behaviour: "works",
              task: 1,
              kills: ["returns the default"],
            })),
          });
        },
        reviewer: () =>
          ++reviews === 1
            ? review({ findings: [blocker({ changeRequest: true })] })
            : review(),
      }),
    );
    addTask(deps);
    await work(deps, never);
    expect(deps.db.task(7)?.state).toBe("done");
    expect(
      readFileSync(join(tree, "specs/modules/accounts.md"), "utf8"),
    ).toContain("### ACC-2: Also works\n");
  });

  it("runs two tasks at once, each in its own worktree", async () => {
    const { repo, agents } = setup();
    const deps = createDeps(
      repo.root,
      agents({
        planner: (session) => {
          const issue = /Issue: #(\d+)/.exec(session.prompt)?.[1] ?? "";
          commit(session, `plans/issue-${issue}.md`, "# plan\n");
          return {
            ...plan(),
            planPath: `plans/issue-${issue}.md`,
            files: [],
            commit: "x",
          };
        },
      }),
    );
    addTask(deps);
    addTask(deps, { issue: 8 });
    await work(deps, never);
    expect(deps.db.tasks("done")).toHaveLength(2);
  });
});

describe("housekeeping", () => {
  it("holds the box awake while it works, and lets go at the end", async () => {
    const { repo, agents } = setup();
    const log = join(repo.root, "awake.log");
    write(repo.root, "awake", `#!/bin/sh\necho "$*" >>${log}\n`);
    chmodSync(join(repo.root, "awake"), 0o755);
    const deps = createDeps(repo.root, agents());
    deps.env.spriteEnv = join(repo.root, "awake");
    addTask(deps);
    await work(deps, never);
    expect(readFileSync(log, "utf8")).toBe(
      "keep-awake --for 15m\nkeep-awake --release\n",
    );
  });

  it("deletes transcripts after 30 days", async () => {
    const { repo, agents } = setup();
    const deps = createDeps(repo.root, agents());
    const folder = join(repo.root, "state/transcripts");
    write(folder, "old.jsonl", "x");
    write(folder, "new.jsonl", "x");
    const old = new Date(Date.now() - 31 * 24 * 3600_000);
    utimesSync(join(folder, "old.jsonl"), old, old);
    await work(deps, never);
    expect(readdirSync(folder)).toEqual(["new.jsonl"]);
  });
});
