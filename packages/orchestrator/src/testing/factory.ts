// A whole factory on disk for tests: a git repo, a fake `pnpm`, a state
// folder, and the worker's dependencies around them. Only the agents, the
// broker and Docker are fakes; git, SQLite and processes are real.
import { chmodSync, existsSync, readFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { parseFactory, type Env, type Mode } from "../config.ts";
import { openDb } from "../db.ts";
import { BY_HAND } from "../poll.ts";
import { treeProcesses } from "../processes.ts";
import { createQueue } from "../queue.ts";
import { createRedactor } from "../redact.ts";
import { costLine, createShipper } from "../ship.ts";
import type { WorkerDeps } from "../worker.ts";
import type { Query } from "../agent.ts";
import type { Broker } from "../broker.ts";
import { fakeBroker } from "./broker.ts";
import { BOT, createRepo, write, type TestRepo } from "./repo.ts";

/**
 * Called in <root>/state/worktrees/<issue>, so one copy serves every factory
 * in this process. Logs each call; a file fail/<script> makes that script fail with
 * its text. A proof's test passes when `RESULT` is what the file `value` holds.
 */
const PNPM = `#!/bin/sh
home=$(cd ../../.. && pwd)
echo "$*" >>"$home/pnpm.log"
case "$*" in
  *mutation:targets) echo '[]' ;;
  "exec vitest run"*)
    if grep -qxF "const RESULT = ($(cat "$home/value"));" "$4"
    then echo '{"success":true,"numPassedTests":1,"numFailedTests":0}'
    else echo '{"success":false,"numPassedTests":0,"numFailedTests":1}'
    fi >"\${6#--outputFile=}" ;;
  check:owner-review)
    mkdir -p reports
    cat "$home/owner-review.json" >reports/owner-review.json ;;
esac
if [ -f "$home/fail/$1" ]; then cat "$home/fail/$1"; exit 1; fi
`;

const MANIFEST = {
  agents: { builder: BOT },
  locked: { planner: ["docs/**"], implementer: ["specs/**"] },
  review: { minBlockerConfidence: 0.8 },
  // The fake sessions answer every role; codex.test.ts covers the roles on
  // OpenAI's model.
  orchestrator: {
    models: { critic: "claude-sonnet-5-5", reviewer: "claude-opus-5-5" },
  },
};

export const SPEC = `---
status: draft
---

### ACC-1: Works [draft]
`;

export function createFactory(): TestRepo {
  const repo = createRepo({
    ".gitignore": "reports/\n",
    "factory.json": JSON.stringify(MANIFEST),
  });
  write(repo.root, "bin/pnpm", PNPM);
  chmodSync(join(repo.root, "bin/pnpm"), 0o755);
  write(repo.root, "value", "1");
  write(repo.root, "owner-review.json", '{"matched":false,"rules":[]}');
  return repo;
}

export function pnpmCalls(root: string): string[] {
  const log = join(root, "pnpm.log");
  return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
}

let fakePnpm = false;

/** Everything the worker needs, around the factory in `root`. */
export function createDeps(
  root: string,
  query: Query,
  {
    mode = "dry-run",
    broker = {},
  }: { mode?: Mode; broker?: Partial<Broker> } = {},
): WorkerDeps {
  if (!fakePnpm) {
    fakePnpm = true;
    process.env["PATH"] =
      join(root, "bin") + delimiter + (process.env["PATH"] ?? "");
  }
  const env: Env = {
    mode,
    stateDir: join(root, "state"),
    repoDir: join(root, "repo"),
    brokerUrl: join(root, "broker"),
    orchestratorToken: "orchestrator-token-value",
    agentToken: "agent-token-value",
    spriteEnv: undefined,
    codex: "codex",
  };
  write(env.stateDir, "README", "state\n");
  const db = openDb(join(env.stateDir, "factory.db"));
  const processes = treeProcesses();
  const redact = createRedactor([env.orchestratorToken, env.agentToken]);
  const client = fakeBroker(broker);
  return {
    env,
    db,
    processes,
    query,
    redact,
    broker: client,
    factory: parseFactory(MANIFEST),
    queue: createQueue({
      db,
      slots: 1,
      pollMs: 5,
      reap: (lease) => processes.killLeftovers(lease.runId),
    }),
    ship: createShipper({
      mode,
      broker: client,
      redact,
      costOf: (task) => costLine(db, env, task),
    }),
    maxTasks: 2,
    cleanContainers: () => Promise.resolve(),
    log: () => undefined,
    tickMs: 20,
    retryMs: 1,
  };
}

export function addTask(
  { db }: WorkerDeps,
  more: Partial<Parameters<WorkerDeps["db"]["addTask"]>[0]> = {},
): void {
  db.addTask({
    issue: 7,
    title: "Add a thing",
    body: "It should work.",
    autonomy: "review",
    minutes: 60,
    budgetUsd: 10,
    cursor: BY_HAND,
    ...more,
  });
}
