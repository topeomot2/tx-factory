import { beforeEach, describe, expect, it } from "vitest";
import type { Controls, Issue } from "./broker.ts";
import { parseFactory, type Mode } from "./config.ts";
import { openDb, type Db } from "./db.ts";
import { BY_HAND, poll } from "./poll.ts";
import { fakeBroker } from "./testing/broker.ts";

const { settings } = parseFactory({
  agents: { builder: "acme-builder[bot]" },
  locked: { planner: [], implementer: [] },
  review: { minBlockerConfidence: 0.8 },
});
const approved = { value: true as const, eventId: 1 };

let db: Db;
let issues: Map<number, Controls>;
let closed: Set<number>;
let comments: Issue["ownerComments"];

beforeEach(() => {
  db = openDb(":memory:");
  issues = new Map();
  closed = new Set();
  comments = [];
});

const run = (mode: Mode = "ship") =>
  poll({
    mode,
    db,
    settings,
    log: () => undefined,
    broker: fakeBroker({
      approvedIssues: () =>
        Promise.resolve([...issues.keys()].filter((n) => !closed.has(n))),
      controls: (issue) => Promise.resolve(issues.get(issue) ?? {}),
      issue: (issue) =>
        Promise.resolve({
          title: `Issue ${String(issue)}`,
          body: "body",
          ownerComments: comments,
        }),
    }),
  });

function block(issue: number, blockedOn: "limit" | "plan" = "limit"): void {
  const lease = db.acquire(`task:${String(issue)}`, "run", 1000);
  if (lease === undefined) throw new Error("taken");
  db.startTask(lease, issue);
  db.endTask(lease, issue, { state: "blocked", reason: "x", blockedOn });
  db.release(lease);
}

describe("the poll", () => {
  it("queues an issue an owner approved, once", async () => {
    issues.set(3, { approved });
    await run();
    await run();
    expect(db.tasks()).toMatchObject([
      {
        issue: 3,
        title: "Issue 3",
        state: "queued",
        autonomy: "review",
        minutes: 120,
        budgetUsd: 25,
      },
    ]);
  });

  it("ignores a label that no owner added, and a stopped issue", async () => {
    issues.set(3, {});
    issues.set(4, { approved, stop: approved });
    await run();
    expect(db.tasks()).toEqual([]);
  });

  it("takes the limits from the labels, also later", async () => {
    issues.set(3, {
      approved,
      budget: { value: 10 },
      time: { value: 60 },
      autonomy: { value: "ask" },
    });
    await run();
    expect(db.task(3)).toMatchObject({
      budgetUsd: 10,
      minutes: 60,
      autonomy: "ask",
    });
    issues.set(3, { approved, budget: { value: 50 } });
    await run();
    expect(db.task(3)).toMatchObject({
      budgetUsd: 50,
      minutes: 120,
      autonomy: "review",
    });
  });

  it("resumes a blocked task once per label, with the owner's comments", async () => {
    issues.set(3, { approved });
    await run();
    block(3);
    await run();
    expect(db.task(3)?.state).toBe("blocked");
    comments = [
      { at: "d1", body: "first" },
      { at: "d2", body: "second" },
    ];
    issues.set(3, { approved, resume: { value: true, eventId: 8 } });
    await run();
    expect(db.task(3)).toMatchObject({
      state: "queued",
      attempt: 2,
      ownerNotes: "d1\nfirst\n\nd2\nsecond",
    });
    block(3);
    await run();
    expect(db.task(3)).toMatchObject({ state: "blocked", attempt: 2 });
    issues.set(3, { approved, resume: { value: true, eventId: 9 } });
    await run();
    expect(db.task(3)).toMatchObject({ state: "queued", attempt: 3 });
  });

  it("does not keep a resume from before the task waited", async () => {
    issues.set(3, { approved, resume: { value: true, eventId: 8 } });
    await run();
    expect(db.task(3)?.attempt).toBe(1);
    issues.set(3, { approved, resume: { value: true, eventId: 9 } });
    await run();
    block(3);
    await run();
    expect(db.task(3)).toMatchObject({ state: "blocked", attempt: 1 });
  });

  it("stops a task on `stop` and when its approval goes", async () => {
    issues.set(3, { approved });
    issues.set(4, { approved });
    await run();
    issues.set(3, { approved, stop: { value: true, eventId: 5 } });
    issues.delete(4);
    await run();
    expect(db.task(3)).toMatchObject({
      state: "failed",
      reason: "the owner said stop",
    });
    expect(db.task(4)).toMatchObject({
      state: "failed",
      reason: "the issue is no longer open and approved",
    });
  });

  it("lets a shadow run go on when someone else closes the issue, until the label goes", async () => {
    issues.set(3, { approved });
    await run("shadow");
    closed = new Set([3]);
    await run("shadow");
    expect(db.task(3)?.state).toBe("queued");
    issues.set(3, { approved, stop: approved });
    await run("shadow");
    expect(db.task(3)?.state).toBe("failed");
  });

  it("leaves a task that was added by hand alone", async () => {
    db.addTask({
      issue: 9,
      title: "t",
      body: "b",
      autonomy: "review",
      minutes: 1,
      budgetUsd: 1,
      cursor: BY_HAND,
    });
    await run();
    expect(db.task(9)?.state).toBe("queued");
  });
});
