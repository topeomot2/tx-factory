#!/usr/bin/env node
// The factory's commands, all run by systemd (sprite/):
//
//   poll                 read the labels into factory.db (every 5 minutes)
//   work                 run the queued tasks, then exit
//   status               print the tasks and what they cost
//   add <issue> <file>   queue a task from a local file: a title line, then
//                        the body (--budget <usd>, --minutes <n>,
//                        --base <commit> to start from an older commit)
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { readBox, slotsFor } from "./box.ts";
import { createBroker } from "./broker.ts";
import { parseEnv, parseFactory } from "./config.ts";
import { removeContainers } from "./containers.ts";
import { lockProcess, openDb } from "./db.ts";
import { messageOf } from "./errors.ts";
import { childEnv, createExec } from "./exec.ts";
import { BY_HAND, poll } from "./poll.ts";
import { createProcesses } from "./processes.ts";
import { createQueue } from "./queue.ts";
import { createRedactor } from "./redact.ts";
import { costLine, createShipper } from "./ship.ts";
import { Shutdown, work } from "./worker.ts";
import { pinBase } from "./worktree.ts";

const log = (line: string) => {
  console.log(line);
};

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      budget: { type: "string" },
      minutes: { type: "string" },
      base: { type: "string" },
    },
  });
  const [command, ...rest] = positionals;
  const env = parseEnv(process.env);
  const factory = parseFactory(
    JSON.parse(readFileSync(join(env.repoDir, "factory.json"), "utf8")),
  );
  const { settings } = factory;
  mkdirSync(env.stateDir, { recursive: true });
  const db = openDb(join(env.stateDir, "factory.db"));
  const broker = createBroker({
    url: env.brokerUrl,
    token: env.orchestratorToken,
    event: `factory-${String(command)}`,
  });

  switch (command) {
    case "poll":
      await poll({ mode: env.mode, db, broker, settings, log });
      return;
    case "status":
      for (const task of db.tasks()) {
        log(
          `#${String(task.issue)} ${task.state} ${task.title}\n  ${costLine(db, env, task)} ${task.reason}`,
        );
        for (const run of db.agentRuns(task.issue)) {
          log(
            `  ${run.role} (${run.model}): ${run.outcome}, $${run.cost_usd.toFixed(2)}, ${String(run.tokens)} tokens`,
          );
        }
      }
      return;
    case "add": {
      const [issue, file] = rest;
      if (issue === undefined || file === undefined) break;
      const [title = "", ...body] = readFileSync(file, "utf8").split("\n");
      // A test task that redoes work main already has starts from an older
      // commit, and treats it as main.
      if (values.base !== undefined) {
        pinBase(env.repoDir, Number(issue), values.base);
      }
      const added = db.addTask({
        issue: Number(issue),
        title: title.replace(/^#\s*/, ""),
        body: body.join("\n").trim(),
        autonomy: settings.autonomy,
        minutes: Number(values.minutes ?? settings.minutes),
        budgetUsd: Number(values.budget ?? settings.budgetUsd),
        cursor: BY_HAND,
      });
      log(added ? `#${issue}: queued` : `#${issue} already has a task`);
      return;
    }
    case "work":
      break;
    default:
      throw new Error("usage: poll | work | status | add <issue> <file>");
  }
  if (command !== "work") throw new Error("usage: add <issue> <file>");

  // Held in a variable to the end: a lock nobody refers to is collected.
  const lock = lockProcess(join(env.stateDir, "worker.lock"));
  if (lock === undefined) {
    log("another worker is running");
    return;
  }
  const stop = new AbortController();
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => {
      stop.abort(new Shutdown());
    });
  }
  const processes = createProcesses();
  const slots = slotsFor(readBox(), settings);
  log(`${env.mode}: ${JSON.stringify(slots)}`);
  const redact = createRedactor([env.orchestratorToken, env.agentToken]);
  const exec = createExec(processes, "clean");
  await work(
    {
      env,
      factory,
      db,
      processes,
      query,
      redact,
      broker,
      log,
      maxTasks: slots.tasks,
      queue: createQueue({
        db,
        slots: slots.heavy,
        reap: (lease) => processes.killLeftovers(lease.runId),
      }),
      ship: createShipper({
        mode: env.mode,
        broker,
        redact,
        costOf: (task) => costLine(db, env, task),
      }),
      cleanContainers: (runPrefix) =>
        removeContainers(
          exec,
          {
            cwd: env.repoDir,
            env: childEnv(process.env, "clean", factory.bot),
            signal: AbortSignal.timeout(5 * 60_000),
          },
          runPrefix,
        ),
    },
    stop.signal,
  );
  lock.release();
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(messageOf(error));
    process.exit(1);
  },
);
