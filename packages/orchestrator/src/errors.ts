// How a task can stop before it ships. Anything else thrown is a bug or an
// infrastructure failure, and the worker blocks the task with it.

/** What a blocked task waits for: more resources or help, or a plan's OK. */
export type BlockedOn = "limit" | "plan";

/** A limit is reached or progress stalled. The owner's `resume` restarts it. */
export class Blocked extends Error {
  readonly on: BlockedOn;
  constructor(reason: string, on: BlockedOn = "limit") {
    super(reason);
    this.name = "Blocked";
    this.on = on;
  }
}

/** More resources cannot help: main is broken, or the owner said stop. */
export class Failed extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "Failed";
  }
}

/** Another run holds the lease now, so this one may not write any more. */
export class LeaseLost extends Error {
  constructor(name: string) {
    super(`the lease on ${name} is gone`);
    this.name = "LeaseLost";
  }
}

/** An API or infrastructure failure that may pass on its own. */
export class Transient extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "Transient";
  }
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function abortReason(signal: AbortSignal | undefined): Error {
  const reason: unknown = signal?.reason;
  return reason instanceof Error ? reason : new Error("aborted");
}

/** Waits, or throws the signal's reason as soon as it is aborted. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(abortReason(signal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    if (signal?.aborted === true) stop();
    else signal?.addEventListener("abort", stop, { once: true });
  });
}

/**
 * Runs `work` again after a Transient failure, up to `retries` times, with
 * the wait doubling from `baseMs`. Any other error is thrown at once.
 */
export async function withRetries<T>(
  work: () => Promise<T>,
  {
    retries = 3,
    baseMs = 5_000,
    signal,
  }: {
    retries?: number;
    baseMs?: number;
    signal?: AbortSignal | undefined;
  } = {},
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof Transient) || attempt >= retries) throw error;
      await sleep(baseMs * 2 ** attempt, signal);
    }
  }
}
