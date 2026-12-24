# @tx-factory/orchestrator

Factory v2's loop. It takes an issue the owner approved to a reviewed pull
request, on one Fly.io Sprite, with code deciding every step and agents only
doing the work in between. One box serves one project.

```
plan -> critique -> revise -> (owner's OK) -> implement -> gates -> review -> ship
```

[`src/flow.ts`](src/flow.ts) is that line, with its loops and limits, on one
page. Read it first.

## Commands

`tx-factory <command>`, normally run by systemd ([`sprite/`](sprite/README.md)):

| Command              | Does                                                                                                  |
| -------------------- | ----------------------------------------------------------------------------------------------------- |
| `poll`               | Brings `factory.db` in line with the issues' labels. Every 5 minutes; safe to run at any time.        |
| `work`               | Cleans up after a worker that died, runs the queued tasks, exits when none is left.                   |
| `status`             | Prints each task, its agents and what they cost.                                                      |
| `add <issue> <file>` | Queues a task from a local file (`--budget <usd>`, `--minutes <n>`, `--base <commit>`). For dry runs. |

## Models

The planner (Opus) and the implementer (Sonnet) are Claude agents (the
Agent SDK). The critic and the reviewer run on OpenAI's GPT-6.2 Sol through
the Codex CLI ([`src/codex.ts`](src/codex.ts)), read-only: a different model family checks what the Claude agents wrote,
so it does not share their blind spots. Codex is pinned in this package's dependencies
(`FACTORY_CODEX` names another), and reaches the model only through the
broker's `/openai` proxy, with the agents' token as its key.

Effort is set per role (`effort` in factory.json: one level for all, or
`{ planner, critic, implementer, reviewer }`). Unset, every role runs at
medium: high made planning slower and dearer without fewer review rounds.

One planner writes the plan and lands its specs, contracts and stubs. Every
requirement has a Kills line: the wrong implementations its tests must fail.
The critic reads the landed plan once, before any code exists, and the
planner answers each finding once, as fixed or rejected with why. There is
no second critique. The answers go in the PR. (A second planner and a judge
that merged the two plans were dropped after a trial:
they were about half the cost and caught nothing the reviewer missed.)

A gap in the tests blocks only when a requirement's own example or one of
its Kills lines goes unchecked; the rest are notes. So is a case the plan
ruled "left out", unless it is a security hole, loses data or breaks what
the issue asks for.

An attempt gets one full review. Its findings go into a ledger
([`src/ledger.ts`](src/ledger.ts)) with IDs such as `R1-2`, which stays with
the task through fixes and new plans. Each later review answers the open ones
as fixed, open or declined, and checks what changed. Code decides whether
something new in a later review blocks:

- a test or rule gap, only within 3 lines of what the task changed since the
  last review, or for a requirement a new plan added or asks more of;
- a claim that code is wrong, as below.

Everything else is a note in the PR. Before this, each round found one more
test an imagined mistake would pass, and small tasks ran out of rounds.

A claim that code is wrong counts, in any review, only when it happens and
something says it is wrong. The reviewer writes a test for it, and
[`src/proof.ts`](src/proof.ts) runs that twice in the worktree: with the wrong
result the reviewer names it must pass, with the right one it must fail. It
also names its source: a quote from the issue, a spec or a contract, which is
looked up, or a crash, lost data or a security hole.

| The test                        | A source      | The claim                   |
| ------------------------------- | ------------- | --------------------------- |
| shows it                        | says so       | blocks                      |
| shows it                        | there is none | is a question for the owner |
| shows the right result          | any           | is a note                   |
| shows neither, or there is none | any           | is a question for the owner |

With a question open the PR waits for the owner, at every autonomy level. The
same test runs again after a fix, and decides whether it is one.

After three rejections a task with wrong code goes back to the planner once,
and is blocked after three more. When only test or rule gaps are open, it
opens its PR instead, with those gaps first. The owner merges that one, at
every autonomy level.

Every critic finding and reviewer blocker is also written to
`$FACTORY_STATE_DIR/findings.jsonl`, one JSON line each. The owner promotes
general ones into the project's `.agents/LESSONS.md` through a `spec/` PR.

A test task can redo work main already has: `add <issue> <file> --base
<commit>` pins it to an older commit (`refs/factory/base/<issue>`), which it
treats as main. It starts there, its locked files and diffs are compared
with it, and it never moves with main.

## Modes

`FACTORY_MODE` says what a task may do on GitHub:

| Mode      | Does                                                              |
| --------- | ----------------------------------------------------------------- |
| `dry-run` | Nothing. The default. The task ends after the review.             |
| `shadow`  | Pushes `shadow/<issue>`. No PR, comment or label.                 |
| `ship`    | Pushes, opens the PR, reports stopped tasks, merges where it may. |

In `shadow`, someone else works on the same issue. A task goes on when their
PR closes the issue, and never rebases on main, which may hold their answer
by then.

## What stops a task

One row per issue in `factory.db` (SQLite, WAL), `queued` or `running` until
it is:

- **done:** the PR is open or merged, or the mode's last step is done.
- **blocked:** a limit was reached or progress stalled. The work is pushed to
  `wip/<issue>`, the reason is on the issue, and the label is `needs-human`.
  The owner's `resume` label starts a new attempt, with a fresh budget and time
  window and the owner's comments as the planner's input. At `autonomy:ask` it also
  means "plan ready": `resume` approves the plan and the same attempt goes on.
- **failed:** more resources cannot help: main does not install or check
  green, or the owner said `stop`.

| Limit                                                                                                                 | Where                                  |
| --------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| 3 review rejections, then one new plan, then blocked; a PR for the owner instead when only test or rule gaps are open | `flow.ts`                              |
| 3 change requests answered by the planner                                                                             | `flow.ts`                              |
| The same check failing the same way 3 times running                                                                   | `gates.ts`, `StallRule`                |
| Time, spend and tokens per attempt                                                                                    | `config.ts`; labels `time:`, `budget:` |
| A transient failure: 3 more tries, waits doubling                                                                     | `errors.ts`, `withRetries`             |

Time counts only while the box is awake.

## After a crash

Every step stores its result. A new worker first kills what the old one left
(process groups, containers, leases, tickets), puts its tasks back in the
queue and runs the flow from the top: finished steps return their stored
result, and the step that was cut off runs again. The planner starts it over
from a clean worktree; the implementer goes on from its commits.

Every write for a running task names the lease it holds. Leases carry a token
that only rises, so a run that lost its lease cannot write over the next one.

## Isolation

- Each command and agent runs in a cgroup of its own (`processes.ts`), killed
  whole when it ends: a test run can start process groups that outlive it.
  On a Mac it walks the process tree instead, which is good enough for
  development only.
- Commands get an allowlisted environment. Agents get the broker's agent
  token, which can only call the models. Only the orchestrator's own git
  commands get the other token, in their environment, never in an argument.
- Issues, comments, plans, findings and test output reach an agent as data,
  each in a tag with a random name.
- Hooks refuse a tool call that leaves the worktree, changes a locked file or
  pushes. The gates check the same from git afterwards.
- Transcripts stay on the box for 30 days, with secrets masked. They are
  never posted.

Git hooks are off in task worktrees: the gates check the same, against the
task's own base.

## What the project provides

- `factory.json`, with `agents.builder` (the builder app's login, which
  commits are made as), `locked.planner`, `locked.implementer`,
  `review.minBlockerConfidence` and, optionally, `orchestrator`.
- These `package.json` scripts, which the gates run: `format:check`, `check`,
  `check:spec-ids`, `check:todos`, `check:owner-review`, `test:integration`,
  `test:e2e`, `mutation:targets` and `mutation:floor`.
- The skills `.agents/skills/tdd-contracts` and
  `.agents/skills/codebase-design`, and `.agents/LESSONS.md`: what reviews
  caught that earlier plans missed. The planner and the critic read it.

The roles' own skills ([`skills/`](skills)) ship with this package, so they
always match the reply schemas the code parses with.

## Settings

All optional, under `orchestrator` in `factory.json`; see `SettingsSchema` in
[`src/config.ts`](src/config.ts). How many tasks and heavy test runs go at
once follows from the box's CPUs and memory (`box.ts`); `maxTasks` and
`maxHeavy` can only lower it.

## Tests

`pnpm test` runs everything; only the agents, GitHub and Docker are fakes.
`recovery.test.ts` kills a real worker in the middle of a task and lets the
next one finish it. Cgroups exist only on the box, so nothing here tests
`cgroupProcesses`. Mutation testing leaves out the modules that drive real
git and processes (`stryker.config.js`).
