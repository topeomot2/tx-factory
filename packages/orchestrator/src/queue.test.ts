import { beforeEach, describe, expect, it } from "vitest";
import { openDb, type Db, type Lease } from "./db.ts";
import { LeaseLost, sleep } from "./errors.ts";
import { createQueue } from "./queue.ts";

let db: Db;
let reaped: string[];
const never = new AbortController().signal;

beforeEach(() => {
  db = openDb(":memory:");
  reaped = [];
});

const queue = (slots: number, ttlMs = 60_000) =>
  createQueue({
    db,
    slots,
    pollMs: 1,
    ttlMs,
    reap: (lease: Lease) => {
      reaped.push(lease.runId);
      return Promise.resolve();
    },
  });

describe("the test queue", () => {
  it("runs as many as there are slots, first come first served", async () => {
    const { heavy } = queue(2);
    const order: number[] = [];
    let running = 0;
    let most = 0;
    await Promise.all(
      [0, 1, 2, 3, 4].map((id) =>
        heavy(`run${String(id)}`, "e2e", never, async () => {
          order.push(id);
          most = Math.max(most, ++running);
          await sleep(5);
          running--;
        }),
      ),
    );
    expect(most).toBe(2);
    expect(order).toEqual([0, 1, 2, 3, 4]);
    expect(db.leases()).toEqual([]);
    expect(db.nextTicket()).toBeUndefined();
  });

  it("gives the slot back when the work fails", async () => {
    const { heavy } = queue(1);
    const broken = () => Promise.reject(new Error("tests broke"));
    await expect(heavy("a", "e2e", never, broken)).rejects.toThrow(
      "tests broke",
    );
    expect(await heavy("b", "e2e", never, () => Promise.resolve("ok"))).toBe(
      "ok",
    );
  });

  it("lets a stopped task leave the line, so the next one moves up", async () => {
    const { enter, heavy } = queue(1);
    const leave = await enter("a", "e2e", never, () => undefined);
    const stop = new AbortController();
    const second = heavy("b", "e2e", stop.signal, () => Promise.resolve());
    const third = heavy("c", "e2e", never, () => Promise.resolve("ran"));
    stop.abort(new Error("stopped"));
    await expect(second).rejects.toThrow("stopped");
    leave();
    leave();
    expect(await third).toBe("ran");
  });

  it("cleans up after an expired run before its slot is used again", async () => {
    db.acquire("heavy:0", "dead", 0);
    db.acquire("task:9", "other", 0);
    const { heavy } = queue(1);
    await heavy("b", "e2e", never, () => {
      expect(reaped).toEqual(["dead"]);
      return Promise.resolve();
    });
    // Task leases are the worker's business.
    expect(db.leases()).toMatchObject([{ name: "task:9" }]);
  });

  it("tells the work when its slot is taken away", async () => {
    const { heavy } = queue(1, 20);
    await heavy("a", "e2e", never, async (signal) => {
      const [lease] = db.leases();
      if (lease !== undefined) db.release(lease);
      await expect(sleep(5000, signal)).rejects.toBeInstanceOf(LeaseLost);
    });
  });

  it("keeps the slot of work that takes longer than the lease", async () => {
    const { heavy } = queue(1, 40);
    await heavy("a", "e2e", never, async () => {
      await sleep(100);
      expect(db.leases()).toMatchObject([{ expired: false }]);
    });
  });
});
