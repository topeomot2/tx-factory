import { describe, expect, it } from "vitest";
import {
  abortReason,
  Blocked,
  messageOf,
  sleep,
  Transient,
  withRetries,
} from "./errors.ts";

/** Fails `times` times with `error`, then returns the number of calls. */
function failing(times: number, error: Error) {
  let calls = 0;
  return {
    calls: () => calls,
    work: () =>
      ++calls <= times ? Promise.reject(error) : Promise.resolve(calls),
  };
}

describe("retries", () => {
  it("tries a transient failure three more times, waiting twice as long each time", async () => {
    const { work } = failing(3, new Transient("busy"));
    const before = performance.now();
    expect(await withRetries(work, { baseMs: 10 })).toBe(4);
    expect(performance.now() - before).toBeGreaterThanOrEqual(65);
  });

  it("gives up after the last retry with the same error", async () => {
    const { work, calls } = failing(9, new Transient("busy"));
    await expect(withRetries(work, { baseMs: 1 })).rejects.toThrow("busy");
    expect(calls()).toBe(4);
  });

  it("does not retry anything else", async () => {
    const { work, calls } = failing(1, new Blocked("no money"));
    await expect(withRetries(work, { baseMs: 1 })).rejects.toThrow("no money");
    expect(calls()).toBe(1);
  });

  it("stops waiting when the task is stopped", async () => {
    const stop = new AbortController();
    const { work } = failing(9, new Transient("busy"));
    const waiting = withRetries(work, { baseMs: 60_000, signal: stop.signal });
    setTimeout(() => {
      stop.abort(new Error("stop now"));
    }, 5);
    await expect(waiting).rejects.toThrow("stop now");
  });
});

describe("sleep and reasons", () => {
  it("throws at once if already stopped", async () => {
    const signal = AbortSignal.abort(new Error("gone"));
    await expect(sleep(60_000, signal)).rejects.toThrow("gone");
  });

  it("gives a reason even when there is none", () => {
    expect(abortReason(undefined).message).toBe("aborted");
    expect(abortReason(AbortSignal.abort("text")).message).toBe("aborted");
    expect(messageOf("text")).toBe("text");
    expect(messageOf(new Error("x"))).toBe("x");
  });
});
