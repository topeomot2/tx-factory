import { describe, expect, it } from "vitest";
import { Refused, type Broker } from "./broker.ts";
import type { Mode } from "./config.ts";
import { openDb, type Task } from "./db.ts";
import type { Item } from "./ledger.ts";
import { createRedactor } from "./redact.ts";
import { costLine, createShipper, reportStop } from "./ship.ts";
import { blocker, plan, review, work } from "./testing/agents.ts";
import { fakeBroker } from "./testing/broker.ts";

const SECRET = "the-broker-token";
const redact = createRedactor([SECRET]);

function newTask(autonomy: Task["autonomy"] = "review") {
  const db = openDb(":memory:");
  db.addTask({
    issue: 7,
    title: `Add a thing ${SECRET}`,
    body: "",
    autonomy,
    minutes: 1,
    budgetUsd: 1,
    cursor: 0,
  });
  const task = db.task(7);
  if (task === undefined) throw new Error("no task");
  return { db, task };
}

const item = (more: Partial<Item> = {}): Item => ({
  id: "R1-1",
  state: "open",
  why: "",
  finding: blocker(),
  ...more,
});

function shipping({
  mode = "ship",
  autonomy,
  ownerReview = [],
  broker = {},
  waitMs = 1000,
  items = [item({ state: "note" })],
}: {
  mode?: Mode;
  autonomy?: Task["autonomy"];
  ownerReview?: string[];
  broker?: Partial<Broker>;
  waitMs?: number;
  items?: Item[];
}) {
  const pushed: string[] = [];
  const opened: { title: string; body: string; branch: string }[] = [];
  const ship = createShipper({
    mode,
    redact,
    costOf: () => "cost $1",
    pollMs: 1,
    waitMs,
    broker: fakeBroker({
      openPullFor: () => Promise.resolve(undefined),
      openPull: (pull) => {
        opened.push(pull);
        return Promise.resolve({ number: 9, html_url: "https://x/9" });
      },
      ...broker,
    }),
  });
  const done = ship({
    task: newTask(autonomy).task,
    built: {
      plan: plan({
        rulings: [
          { kind: "what", what: "caps at 5", why: "safe", costIfWrong: "low" },
          { kind: "how", what: "uses a map", why: "x", costIfWrong: "x" },
        ],
      }),
      work: work(),
      review: review(),
      ledger: { round: 2, items },
    },
    worktree: {
      head: () => Promise.resolve("sha1"),
      push: (branch) => {
        pushed.push(branch);
        return Promise.resolve();
      },
    },
    ownerReview,
    signal: new AbortController().signal,
  });
  return { done, pushed, opened };
}

describe("shipping", () => {
  it("does nothing on GitHub in a dry run", async () => {
    const { done, pushed, opened } = shipping({ mode: "dry-run" });
    expect((await done).reason).toContain("dry run");
    expect([pushed, opened]).toEqual([[], []]);
  });

  it("only pushes a shadow branch in shadow mode", async () => {
    const { done, pushed, opened } = shipping({ mode: "shadow" });
    expect((await done).reason).toContain("shadow/7");
    expect([pushed, opened]).toEqual([["shadow/7"], []]);
  });

  it("opens a PR that waits for the owner, with what they need to know", async () => {
    const { done, pushed, opened } = shipping({ ownerReview: ["auth"] });
    expect(await done).toEqual({
      url: "https://x/9",
      reason: "the PR waits for the owner",
    });
    expect(pushed).toEqual(["task/7"]);
    const [pull] = opened;
    expect(pull).toMatchObject({
      branch: "task/7",
      title: "Add a thing [redacted]",
    });
    for (const part of [
      "Closes #7",
      "- auth",
      "ACC-1: works",
      "caps at 5 (safe; if wrong: low)",
      "`src/a.ts:3` (correctness) wrong",
      "cost $1",
    ]) {
      expect(pull?.body).toContain(part);
    }
    expect(pull?.body).not.toContain("uses a map");
    expect(pull?.body).not.toContain("Open gaps");
    expect(pull?.body).not.toContain("Is this a bug?");
  });

  it("puts open gaps first and leaves the PR to the owner, also at full autonomy", async () => {
    const gap = blocker({ category: "test", body: "no test of the limit" });
    const { done, opened } = shipping({
      autonomy: "full",
      items: [
        item({ finding: gap }),
        item({ id: "R1-2", state: "fixed", finding: blocker({ body: "old" }) }),
        item({ id: "R1-3", state: "declined", why: "out of scope" }),
      ],
    });
    expect((await done).reason).toBe("the PR waits for the owner");
    const body = opened[0]?.body ?? "";
    expect(body).toContain(
      "- R1-1 `src/a.ts:3` (test) no test of the limit\n\ndid it",
    );
    expect(body.indexOf("## Open gaps")).toBeLessThan(body.indexOf("did it"));
    expect(body).toContain("- the reviewer's open gaps, above");
    expect(body).toContain("wrong (declined: out of scope)");
    expect(body).not.toContain("R1-2");
  });

  it("asks the owner about unproven wrong code, also at full autonomy", async () => {
    const why = "it has no complete proof";
    const items = [item({ state: "question", why })];
    const { done, opened } = shipping({ autonomy: "full", items });
    expect((await done).reason).toBe("the PR waits for the owner");
    const body = opened[0]?.body ?? "";
    expect(body).toContain("## Is this a bug?");
    expect(body).toContain("wrong (question: it has no complete proof)");
    expect(body).toContain("- the reviewer's questions, above");
    expect(body).not.toContain("Open gaps");
    const dry = shipping({ mode: "dry-run", items });
    expect((await dry.done).reason).toContain(
      "approved by the reviewer, 1 question(s) for the owner",
    );
  });

  it("does not say open gaps were approved", async () => {
    for (const mode of ["dry-run", "shadow"] as const) {
      const { done } = shipping({ mode, items: [item()] });
      expect((await done).reason).toContain("not approved, with 1 open");
    }
  });

  it("uses the PR a run that died had opened", async () => {
    const pull = { number: 4, html_url: "https://x/4" };
    const { done, opened } = shipping({
      broker: { openPullFor: () => Promise.resolve(pull) },
    });
    expect((await done).url).toBe("https://x/4");
    expect(opened).toEqual([]);
  });

  it("merges the exact commit at full autonomy, once CI is done", async () => {
    const merges: [number, string][] = [];
    const waiting = [
      ["Check: has not run", "Locks: in_progress"],
      ["Check: queued"],
    ];
    const { done } = shipping({
      autonomy: "full",
      broker: {
        merge: (pull, sha) => {
          merges.push([pull, sha]);
          const reasons = waiting.shift();
          return reasons === undefined
            ? Promise.resolve()
            : Promise.reject(new Refused(reasons));
        },
      },
    });
    expect(await done).toEqual({ url: "https://x/9", reason: "merged" });
    expect(merges).toEqual([
      [9, "sha1"],
      [9, "sha1"],
      [9, "sha1"],
    ]);
  });

  it("never merges what the owner must review", async () => {
    const { done } = shipping({ autonomy: "full", ownerReview: ["auth"] });
    expect((await done).reason).toBe("the PR waits for the owner");
  });

  it("leaves the PR to the owner when a check fails or never ends", async () => {
    const refuse = (reason: string) => () =>
      Promise.reject(new Refused([reason]));
    const failed = shipping({
      autonomy: "full",
      broker: { merge: refuse("Check: failure") },
    });
    expect((await failed.done).reason).toContain("Check: failure");
    const slow = shipping({
      autonomy: "full",
      waitMs: 5,
      broker: { merge: refuse("Check: queued") },
    });
    expect((await slow.done).reason).toContain("Check: queued");
  });

  it("passes on a failure that is not a refusal", async () => {
    const { done } = shipping({
      autonomy: "full",
      broker: { merge: () => Promise.reject(new Error("broke")) },
    });
    await expect(done).rejects.toThrow("broke");
  });
});

describe("telling the owner a task stopped", () => {
  const report = async (
    more: Partial<Parameters<typeof reportStop>[0]> = {},
  ) => {
    const done: string[] = [];
    await reportStop({
      mode: "ship",
      redact,
      task: newTask().task,
      state: "blocked",
      reason: `out of money ${SECRET}`,
      waitsForPlan: false,
      cost: "cost $1",
      worktree: {
        push: (branch) => {
          done.push(`push ${branch}`);
          return Promise.resolve();
        },
      },
      broker: fakeBroker({
        comment: (issue, body) => {
          done.push(`comment ${String(issue)}: ${body}`);
          return Promise.resolve();
        },
        label: (issue, labels) => {
          done.push(`label ${String(issue)}: ${JSON.stringify(labels)}`);
          return Promise.resolve();
        },
      }),
      ...more,
    });
    return done;
  };

  it("pushes the work, comments and labels the issue", async () => {
    const [push, comment, label] = await report();
    expect(push).toBe("push wip/7");
    expect(comment).toContain("**BLOCKED**\n\nout of money [redacted]");
    expect(comment).toContain("`wip/7`");
    expect(comment).toContain("cost $1");
    expect(comment).toContain("fresh budget");
    expect(label).toContain("needs-human");
  });

  it("says how to approve a plan, and works with no worktree", async () => {
    const done = await report({ waitsForPlan: true, worktree: undefined });
    expect(done).toHaveLength(2);
    expect(done[0]).toContain("Waiting for you");
    expect(done[0]).toContain("approve this plan");
    expect(done[0]).not.toContain("wip/7");
  });

  it("says nothing outside ship mode", async () => {
    expect(await report({ mode: "shadow" })).toEqual([]);
    expect(await report({ mode: "dry-run" })).toEqual([]);
  });

  it("states what the attempt used", () => {
    const { db, task } = newTask();
    const id = db.startAgent({
      issue: 7,
      attempt: 1,
      role: "planner",
      model: "m",
    });
    db.endAgent(id, {
      outcome: "ok",
      costUsd: 1.234,
      tokens: 99,
      peakBytes: undefined,
    });
    expect(costLine(db, { mode: "ship" }, task)).toBe(
      "Attempt 1 (ship): $1.23, 99 tokens, 0 minutes.",
    );
  });
});
