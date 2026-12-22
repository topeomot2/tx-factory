// What every part of the CLI says and asks with: stopping with a note on what
// to clean up, and answers that stop the run when the user cancels.
import * as p from "@clack/prompts";
import { brokerStatus } from "./fly.ts";

/** What this run made on GitHub and on disk, for the clean-up note. */
export const made: string[] = [];

/** What this run changed on a box and broker that were there before. */
export const changed: string[] = [];

export function stop(message: string): never {
  const list = (title: string, lines: string[]) =>
    lines.length === 0
      ? ""
      : `\n\n${title}\n${lines.map((line) => `  - ${line}`).join("\n")}`;
  p.cancel(
    message +
      list(
        "This run already made these. Delete them before running it again:",
        made,
      ) +
      list("It also changed what you already had:", changed),
  );
  process.exit(1);
}

// Anything unexpected still ends with the clean-up note, not a stack trace.
for (const event of ["uncaughtException", "unhandledRejection"] as const) {
  process.on(event, (error: unknown) => {
    stop(
      `Something went wrong: ${error instanceof Error ? error.message : String(error)}`,
    );
  });
}

export function answer<T>(value: T): Exclude<T, symbol> {
  if (p.isCancel(value)) {
    stop("Cancelled. Nothing more was changed.");
  }
  return value as Exclude<T, symbol>;
}

export async function wait(ms: number): Promise<void> {
  await new Promise((done) => setTimeout(done, ms));
}

/** Waits up to 5 minutes for a broker to answer. */
export async function brokerUp(url: string): Promise<boolean> {
  for (let i = 0; i < 60; i++) {
    if ((await brokerStatus(url, "/health")) === 200) {
      return true;
    }
    await wait(5000);
  }
  return false;
}
