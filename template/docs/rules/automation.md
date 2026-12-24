# Automation

What the factory does by itself once the owner approves a spec issue, and
how to stop it. How the loop works inside is in the README of
`@tx-factory/orchestrator`, and the box it runs on in its `sprite/README.md`.

## Where it runs

The factory runs on this project's own Fly.io Sprite, not in GitHub Actions.
`factory-poll.service` reads the issues' labels every 5 minutes and
`factory.service` runs the queued tasks. It reaches GitHub and the models
only through the broker (`@tx-factory/broker`, a Fly app of this
project), which allows a fixed set of calls and holds the tokens; the box holds none.

`FACTORY_MODE` in `/etc/tx-factory/env` on the box says what a task may do
on GitHub: `dry-run` (nothing), `shadow` (push `shadow/<n>` only) or `ship`
(push `task/<n>`, open the PR, merge where it may).

## Identity

The factory acts on GitHub as the `{{builderSlug}}` GitHub App
(`factory.json` "agents"), never as the owner. It pushes `task/<n>`,
opens PRs, comments, sets labels and merges. It cannot change workflows or
repository settings.

## Models

Set per role in `factory.json` (`orchestrator.models`, `orchestrator.effort`):

| Role        | Default model       | Runs through         |
| ----------- | ------------------- | -------------------- |
| planner     | `claude-opus-5-5`   | Claude Agent SDK     |
| critic      | `gpt-6.2-sol`       | Codex CLI, read-only |
| implementer | `claude-sonnet-5-5` | Claude Agent SDK     |
| reviewer    | `gpt-6.2-sol`       | Codex CLI, read-only |

The critic must differ from the planner and the reviewer from the
implementer: a different model family checks what the Claude agents
wrote. Every role runs at medium effort unless `effort` says otherwise.

## A task

1. The owner adds `approved` to a spec issue. The poll checks an approver
   added it (`broker.controls`), and queues the issue.
2. The planner plans and lands specs, contracts and stubs; the critic
   reads them once; the planner answers. At autonomy `ask` the task stops
   here until the owner adds `resume`.
3. The orchestrator records the approval in the specs, the implementer
   builds, the gates run, the reviewer reviews. A blocker (confidence at
   least `review.minBlockerConfidence`, 0.8) sends the work back; after 3
   rejections the planner plans again once, then the task is blocked.
   When only gaps in the tests or the rules are still open after 3
   rejections, the task opens its PR instead, which lists them and waits
   for the owner at every autonomy level.
   The reviewer's claim that code is wrong sends the work back only when
   a test it wrote shows it, and the issue, a spec or a fixed rule (no
   crash, lost data or security hole) says it is wrong. A claim nobody
   could show is a question in the PR, which then waits for the owner.
4. In `ship` mode the factory pushes `task/<n>` and opens a PR into
   `main` that says `Closes #<n>`, with the plan, the critic's findings
   and answers, the review and the cost.
5. At autonomy `full`, with no Owner review match, it merges the PR once
   every required check is green. Otherwise the PR waits for the owner.

A task that hits a limit (time, spend, tokens, stalled checks) is
**blocked**: its work goes to `wip/<n>`, the issue says why and gets
`needs-human`. The owner's `resume` starts a new attempt with the owner's
comments as input.

## Required checks

The `main: checks` ruleset requires, with no bypass: `Check`, `Locks`,
`Integration tests`, `E2E tests`, `Owner review` and
`Stryker (changed files)`. They run in `.github/workflows/ci.yml`,
`owner-review.yml` and `mutation.yml`.

## Owner review

`.github/workflows/owner-review.yml` runs `pnpm check:owner-review` on
every PR and review. It matches the PR against `ownerReview` in
`factory.json`:

| Rule           | Matches                                                                   |
| -------------- | ------------------------------------------------------------------------- |
| `database`     | `apps/*/migrations/**`, `*.sql`, or an added `create/alter/drop table`    |
| `auth`         | an added auth pattern; add your auth files to its `paths`                 |
| `secrets`      | `.env` files, keys, or an added line that looks like a private key/token  |
| `dependencies` | any `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `.nvmrc`     |
| `infra`        | `.github/`, `.claude/`, `compose.yaml`, Dockerfiles, `factory.json`, ...  |
| `rules`        | the other paths `CODEOWNERS` lists: `AGENTS.md`, `docs/`, the checks, ... |
| `data`         | seeds and backfills, or an added `delete from`, `truncate table`, `drop`  |
| `size`         | more than 40 files or 1,500 changed lines                                 |
| `label`        | an `owner-review` label on the PR or on the spec issue it names           |

When one matches, the workflow adds `owner-review` to the PR, keeps one
comment listing what matched, and the `Owner review` check fails until an
approver approves the PR's latest commit. A push after the approval needs
a new one. A review re-runs the PR's Owner review run
(`owner-review-recheck.yml`), because the ruleset counts that check run,
not a new one. A PR an approver opened passes, because only the owner
merges it. The factory reads the same rules before it merges, and never
merges a PR they match. Change the rules in `factory.json`.

## Mutation floor

`.github/workflows/mutation.yml` runs on every PR, mutating only the
changed files each package's `stryker.config.js` covers
(`pnpm mutation:targets`). Each package must kill at least
`mutation.floor` in `factory.json` (70%) of the mutants that its unit and
property tests cover on those files (`pnpm mutation:floor`). Mutants no
unit test reaches are left out of the score, and shown in the job
summary. A full run also goes nightly.

## Weekly digest

`.github/workflows/digest.yml` runs every Monday at 07:00 UTC. It opens an
issue (label `digest`) listing the PRs merged in the last 7 days
(`digest.days` in `factory.json`) that no approver approved or merged
(`pnpm factory:digest`). No issue when there are none.

## Labels

| Label                      | Set by             | Means                                            |
| -------------------------- | ------------------ | ------------------------------------------------ |
| `spec`                     | issue template     | A spec issue                                     |
| `approved`                 | the owner only     | The owner approved the spec; the factory starts  |
| `resume`                   | the owner          | Start a new attempt, or approve the plan (`ask`) |
| `stop`                     | the owner          | Stop the task for good                           |
| `autonomy:<level>`         | the owner          | `ask`, `review` or `full` for this issue         |
| `time:<min>`, `budget:<$>` | the owner          | This issue's limits per attempt                  |
| `factory:working`          | the factory        | The factory is working on the issue now          |
| `needs-human`              | the factory        | A task is blocked; the issue says why            |
| `owner-review`             | anyone, or a check | The owner should review this before it merges    |
| `digest`                   | the digest         | A weekly list of PRs merged without the owner    |

## Kill switch

- One task: add `stop` to its issue. The next poll stops it.
- Everything: on the box, `sudo systemctl stop factory factory-poll` and
  delete the `factory-poll` automation (`fly sprites automations`), or set
  `FACTORY_MODE=dry-run` in `/etc/tx-factory/env` so nothing reaches
  GitHub.
- Nothing merges on its own below autonomy `full`, and nothing merges at
  all until every required check is green.

## Settings

**Gate settings** live in `factory.json`. Changing one is a `spec/` PR
that Owner review (`infra`) holds for the owner.

| Key                           | Default  | Controls                                                    |
| ----------------------------- | -------- | ----------------------------------------------------------- |
| `orchestrator.autonomy`       | `review` | `ask`, `review` or `full` (see `AGENTS.md`, "Approval")     |
| `orchestrator.models`         | above    | The model of each role                                      |
| `orchestrator.effort`         | `medium` | One level for all roles, or one per role                    |
| `orchestrator.maxTasks`       | the box  | At most this many tasks at once (only lowers what fits)     |
| `orchestrator.maxHeavy`       | 1        | At most this many integration/E2E runs at once              |
| `orchestrator.budgetUsd`      | 25       | Spend per attempt; a `budget:` label replaces it            |
| `orchestrator.tokens`         | 60M      | Tokens per attempt                                          |
| `orchestrator.minutes`        | 120      | Minutes per attempt; a `time:` label replaces it            |
| `review.minBlockerConfidence` | 0.8      | A blocker the reviewer is less sure of is a note            |
| `hooks.doneTries`             | 3        | Tries at "done means" before the Claude Code hook gives up  |
| `digest.days`                 | 7        | How far back the weekly digest looks                        |
| `mutation.floor`              | 70       | Mutation score each changed package must reach              |
| `ownerReview.size`            | 40, 1500 | Files and lines above which Owner review asks for the owner |

The digest's schedule is the cron in `digest.yml`: GitHub does not read
schedules from settings, so change both together.
