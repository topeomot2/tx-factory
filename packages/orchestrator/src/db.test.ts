import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { lockProcess, openDb, type Db, type Lease } from "./db.ts";
import { LeaseLost } from "./errors.ts";

let now: number;
let db: Db;

const task = (issue: number, cursor = 0) => ({
  issue,
  title: `Issue ${String(issue)}`,
  body: "body",
  autonomy: "review" as const,
  minutes: 120,
  budgetUsd: 25,
  cursor,
});

function lease(name: string, runId = "run", ttlMs = 1000): Lease {
  const got = db.acquire(name, runId, ttlMs);
  if (got === undefined) throw new Error(`${name} is taken`);
  return got;
}

beforeEach(() => {
  now = 1_000_000;
  db = openDb(":memory:", () => now);
});

describe("tasks", () => {
  it("has one row per issue, however often it is added", () => {
    expect(db.addTask(task(7))).toBe(true);
    expect(db.addTask({ ...task(7), title: "again" })).toBe(false);
    expect(db.tasks()).toHaveLength(1);
    expect(db.task(7)).toMatchObject({
      title: "Issue 7",
      state: "queued",
      attempt: 1,
      stop: false,
      blockedOn: null,
    });
    expect(db.task(8)).toBeUndefined();
  });

  it("lists by state", () => {
    db.addTask(task(2));
    db.addTask(task(1));
    db.startTask(lease("task:2"), 2);
    expect(db.tasks("queued").map((x) => x.issue)).toEqual([1]);
    expect(db.tasks("queued", "running").map((x) => x.issue)).toEqual([1, 2]);
  });

  it("resumes a stopped task once per event, as a new attempt", () => {
    db.addTask(task(1, 5));
    const held = lease("task:1");
    db.startTask(held, 1);
    db.useTime(held, 1, 5000);
    expect(db.resumeTask(1, 6, "note")).toBe(false);
    db.endTask(held, 1, { state: "blocked", reason: "x", blockedOn: "limit" });
    // The event it already had, then a new one, then that one again.
    expect(db.resumeTask(1, 5, "note")).toBe(false);
    expect(db.resumeTask(1, 6, "note")).toBe(true);
    expect(db.resumeTask(1, 6, "note")).toBe(false);
    expect(db.task(1)).toMatchObject({
      state: "queued",
      attempt: 2,
      usedMs: 0,
      ownerNotes: "note",
      approvedPlans: 0,
    });
  });

  it("goes on in the same attempt after a plan is approved", () => {
    db.addTask(task(1));
    const held = lease("task:1");
    db.startTask(held, 1);
    db.useTime(held, 1, 5000);
    db.endTask(held, 1, { state: "blocked", reason: "p", blockedOn: "plan" });
    expect(db.resumeTask(1, 1, "note")).toBe(true);
    expect(db.task(1)).toMatchObject({
      state: "queued",
      attempt: 1,
      usedMs: 5000,
      ownerNotes: "",
      approvedPlans: 1,
    });
  });

  it("uses up a resume that nothing waited for", () => {
    db.addTask(task(1));
    db.skipResume(1, 4);
    const held = lease("task:1");
    db.endTask(held, 1, { state: "blocked", reason: "x" });
    expect(db.resumeTask(1, 4, "")).toBe(false);
    db.skipResume(1, 5);
    expect(db.resumeTask(1, 5, "")).toBe(true);
  });

  it("fails a waiting task on stop, and tells a running one", () => {
    db.addTask(task(1));
    db.addTask(task(2));
    db.startTask(lease("task:2"), 2);
    db.stopTask(1, "stopped");
    db.stopTask(2, "stopped");
    expect(db.task(1)).toMatchObject({ state: "failed", reason: "stopped" });
    expect(db.task(2)).toMatchObject({ state: "running", stop: true });
    expect(db.resumeTask(1, 1, "")).toBe(true);
    expect(db.task(1)).toMatchObject({ state: "queued", stop: false });
  });

  it("queues a task whose run died again, with its attempt and time", () => {
    db.addTask(task(1));
    const held = lease("task:1");
    db.startTask(held, 1);
    db.useTime(held, 1, 700);
    db.requeueTask(1);
    expect(db.task(1)).toMatchObject({
      state: "queued",
      attempt: 1,
      usedMs: 700,
    });
  });

  it("takes the owner's latest limits, and keeps a PR's link", () => {
    db.addTask(task(1));
    db.setControls(1, { autonomy: "full", minutes: 5, budgetUsd: 3 });
    db.endTask(lease("a"), 1, { state: "done", reason: "ok", url: "u" });
    db.endTask(lease("b"), 1, { state: "done", reason: "ok" });
    expect(db.task(1)).toMatchObject({
      autonomy: "full",
      minutes: 5,
      budgetUsd: 3,
      url: "u",
    });
  });
});

describe("leases", () => {
  it("are held by one run at a time, with a rising token", () => {
    const first = lease("task:1", "a");
    expect(db.acquire("task:1", "b", 1000)).toBeUndefined();
    db.release(first);
    expect(lease("task:1", "b").token).toBeGreaterThan(first.token);
  });

  it("expire, but stay until someone has cleaned up and released them", () => {
    const first = lease("task:1", "a", 100);
    now += 100;
    expect(db.leases()).toMatchObject([{ runId: "a", expired: true }]);
    expect(db.acquire("task:1", "b", 100)).toBeUndefined();
    db.renew(first, 100);
    expect(db.leases()).toMatchObject([{ expired: false }]);
  });

  it("stop every write of a run that lost its own", () => {
    db.addTask(task(1));
    const old = lease("task:1", "a");
    db.startTask(old, 1);
    db.startStep(old, { issue: 1, attempt: 1, key: "k", startSha: "s" });
    db.release(old);
    lease("task:1", "b");

    for (const write of [
      () => {
        db.renew(old, 1);
      },
      () => {
        db.startTask(old, 1);
      },
      () => {
        db.useTime(old, 1, 1);
      },
      () => {
        db.endTask(old, 1, { state: "done", reason: "" });
      },
      () => {
        db.finishStep(old, { issue: 1, attempt: 1, key: "k", result: "1" });
      },
    ]) {
      expect(write).toThrow(LeaseLost);
    }
    expect(db.task(1)?.state).toBe("running");
    expect(db.step(1, 1, "k")?.result).toBeUndefined();
    // Nor can it take the new holder's lease away.
    db.release(old);
    expect(db.leases()).toMatchObject([{ runId: "b" }]);
  });
});

describe("steps", () => {
  it("keeps where a step began and, once it ends, its result", () => {
    const held = lease("task:1");
    const key = { issue: 1, attempt: 1, key: "v1 plan 1" };
    expect(db.step(1, 1, key.key)).toBeUndefined();
    db.startStep(held, { ...key, startSha: "abc" });
    expect(db.step(1, 1, key.key)).toEqual({
      startSha: "abc",
      result: undefined,
    });
    db.finishStep(held, { ...key, result: "null" });
    expect(db.step(1, 1, key.key)).toEqual({ startSha: "abc", result: "null" });
    expect(db.step(1, 2, key.key)).toBeUndefined();
  });
});

describe("what agents cost", () => {
  const run = (attempt: number) =>
    db.startAgent({ issue: 1, attempt, role: "planner", model: "m" });

  it("adds up per attempt, with the estimate until the real cost is in", () => {
    expect(db.spent(1, 1)).toEqual({ usd: 0, tokens: 0 });
    const first = run(1);
    db.agentTokens(first, 100, 2);
    expect(db.spent(1, 1)).toEqual({ usd: 2, tokens: 100 });
    db.endAgent(first, {
      outcome: "ok",
      costUsd: 1.5,
      tokens: 90,
      peakBytes: 5,
    });
    run(2);
    expect(db.spent(1, 1)).toEqual({ usd: 1.5, tokens: 100 });
    expect(db.agentRuns(1)).toMatchObject([
      { outcome: "ok", peak_bytes: 5, ended_at: now },
      { outcome: "running", peak_bytes: null, ended_at: null },
    ]);
  });

  it("closes the sessions of a dead run, and keeps what they used", () => {
    db.agentTokens(run(1), 10, 0.5);
    db.loseAgents();
    expect(db.agentRuns(1)).toMatchObject([{ outcome: "lost", cost_usd: 0.5 }]);
  });
});

describe("the process lock", () => {
  it("lets one holder in at a time", () => {
    const path = join(mkdtempSync(join(tmpdir(), "lock-")), "worker.lock");
    const first = lockProcess(path);
    expect(first).toBeDefined();
    expect(lockProcess(path)).toBeUndefined();
    first?.release();
    const next = lockProcess(path);
    expect(next).toBeDefined();
    next?.release();
  });
});
