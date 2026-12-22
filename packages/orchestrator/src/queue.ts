// The test queue. Heavy runs (integration, E2E, Stryker) wait here for one
// of the box's heavy slots, first come first served. Unit tests and type
// checks do not use it.
import type { Db, Lease } from "./db.ts";
import { abortReason, messageOf, sleep } from "./errors.ts";

export interface HeavyQueue {
  /**
   * Waits for a slot; call the returned function to give it back. `onLost`
   * runs if the slot is taken away (its lease expired while the box slept).
   */
  enter: (
    runId: string,
    label: string,
    signal: AbortSignal,
    onLost: (error: Error) => void,
  ) => Promise<() => void>;
  /** Runs `work` in a slot. Its signal is aborted if the slot is lost. */
  heavy: <T>(
    runId: string,
    label: string,
    signal: AbortSignal,
    work: (signal: AbortSignal) => Promise<T>,
  ) => Promise<T>;
}

export function createQueue({
  db,
  slots,
  reap,
  pollMs = 500,
  ttlMs = 60_000,
}: {
  db: Db;
  slots: number;
  /** Kills what an expired lease's run left behind, before its slot is freed. */
  reap: (lease: Lease) => Promise<void>;
  pollMs?: number;
  ttlMs?: number;
}): HeavyQueue {
  async function reapExpired(): Promise<void> {
    for (const lease of db.leases()) {
      if (!lease.expired || !lease.name.startsWith("heavy:")) continue;
      await reap(lease);
      db.release(lease);
    }
  }

  function freeSlot(runId: string): Lease | undefined {
    for (let slot = 0; slot < slots; slot++) {
      const lease = db.acquire(`heavy:${String(slot)}`, runId, ttlMs);
      if (lease !== undefined) return lease;
    }
    return undefined;
  }

  const enter: HeavyQueue["enter"] = async (runId, label, signal, onLost) => {
    const asked = Date.now();
    const ticket = db.joinQueue(runId, label);
    let lease: Lease | undefined;
    try {
      for (;;) {
        if (signal.aborted) throw abortReason(signal);
        await reapExpired();
        if (db.nextTicket() === ticket) lease = freeSlot(runId);
        if (lease !== undefined) break;
        await sleep(pollMs, signal);
      }
    } finally {
      db.leaveQueue(ticket);
    }
    const held = lease;
    const started = Date.now();
    const heartbeat = setInterval(() => {
      try {
        db.renew(held, ttlMs);
      } catch (error) {
        clearInterval(heartbeat);
        onLost(error instanceof Error ? error : new Error(messageOf(error)));
      }
    }, ttlMs / 4);
    let given = false;
    return () => {
      if (given) return;
      given = true;
      clearInterval(heartbeat);
      db.release(held);
      db.recordHeavy(runId, label, started - asked, Date.now() - started);
    };
  };

  return {
    enter,
    heavy: async (runId, label, signal, work) => {
      const lost = new AbortController();
      const leave = await enter(runId, label, signal, (error) => {
        lost.abort(error);
      });
      try {
        return await work(AbortSignal.any([signal, lost.signal]));
      } finally {
        leave();
      }
    },
  };
}
