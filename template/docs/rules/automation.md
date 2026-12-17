# Automation

What the factory does by itself once the owner approves a spec, and how to
stop it. The plan rolls this out in phases; this file describes what is
live.

## Identities

Agents act on GitHub as two GitHub Apps (`factory.json` "agents"), never
as the owner:

- The builder app (`factory.json` "agents.builder") pushes branches, opens PRs, sets labels and posts the
  approval record.
- The reviewer app (`factory.json` "agents.reviewer") reviews impl PRs and reports the `Agent review` check.

Models: by default the planner, tester and implementer run Claude Opus 5.5
at medium effort (Claude Code GitHub Action). The reviewer runs GPT-6.2 Sol
(OpenAI Codex GitHub Action, `OPENAI_API_KEY`), a different model from the
one that wrote the code. Repo variables change them (see "Settings").

## Approving a spec

1. The owner adds `approved` to a `spec` issue.
2. `.github/workflows/approval.yml` checks the label came from an approver
   (`pnpm spec:approved`), then posts a comment as the builder app:
   `approved-body: sha256:<hash>`, the hash of the issue body at that
   moment (`pnpm spec:record`).
3. If `FACTORY_ENABLED` is `true`, the planner runs the `write-specs`
   skill and opens the draft spec PR.

`pnpm check:spec-matches-issue` then fails a spec PR if its requirements
or contracts differ from the issue, or if the issue body changed after the
record. To change an approved issue, edit it, then remove and add the
`approved` label: that records the new body.

## Building a spec

When CI is green on the planner's draft spec PR,
`.github/workflows/build.yml` runs two agents, each in its own job:

1. **Tester**: makes `impl/<topic>` from `spec/<topic>` and runs the
   `implement` skill's `tests` stage: every todo becomes a real test, and
   the red proof is committed. The workflow checks the proof holds
   (`pnpm check:red`) and hands the commits on as a git bundle, never the
   agent's reasoning. Nothing is pushed yet, because the new tests fail on
   purpose and no CI run is red on purpose.
2. **Implementer**: runs the `code` stage on those commits until
   `pnpm hooks:done` passes. The workflow then pushes `impl/<topic>` and
   opens the impl PR into `spec/<topic>` (`Part of #<n>`), as the builder
   app.

The agents commit; only the workflow pushes, opens PRs and sets labels.
If an agent stops before its stage is done, the workflow labels the PR
`needs-human` and comments with the run.

## Reviewing an impl PR

When CI is green on an impl PR, `.github/workflows/review.yml` has
the reviewer model (GPT-6.2 Sol by default) review it with the `review` skill, in two parts. First the
spec: each requirement has a real test, the code does what the spec says
for every valid input, and nothing special-cases test inputs. Then the
code: bugs, unhandled failures, races and security holes that ordinary
use or a realistic input would hit, including where the spec says
nothing. Narrow cases are notes, not blockers, and each finding carries a
category and a confidence; a blocker below 0.8 confidence is posted as a
note (`review.minBlockerConfidence` in `factory.json`). The model reads a
checkout of the PR with no GitHub token. The reviewer app then posts a PR review and the
`Agent review` check (success or failure, with the reasons).

On a failure it adds `changes-requested`, and the implementer runs again
with the review's findings. After 3 reworks (`review.maxReworks` in
`factory.json`) the next failure adds
`needs-human` instead. The reviewer may add `owner-review` (to the impl
and spec PRs) when the owner should look; it never removes it.

To rerun by hand: remove `needs-human`, then add `factory:build` to the
spec PR (tester and implementer, when no `impl/<topic>` exists yet) or to
the impl PR (implementer only).

## Owner review

`.github/workflows/owner-review.yml` runs `pnpm check:owner-review` on
every PR and review. It matches the PR against `ownerReview` in
`factory.json`:

| Rule           | Matches                                                                   |
| -------------- | ------------------------------------------------------------------------- |
| `database`     | `apps/*/migrations/**`, `*.sql`, or an added `create/alter/drop table`    |
| `auth`         | sign-in, session and password code and specs, or an added auth pattern    |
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
not a new one. A PR an approver opened passes, because only the owner merges
it. Change the rules in `factory.json`.

## Mutation floor

`.github/workflows/mutation.yml` also runs on every PR, mutating only the
changed files each package's `stryker.config.js` covers
(`pnpm mutation:targets`). Each package must kill at least
`mutation.floor` in `factory.json` (70%) of the mutants that its unit and
property tests cover on those files (`pnpm mutation:floor`). Mutants no
unit test reaches (code only integration or E2E tests cover) are left out
of the score, and shown in the job summary.

## Merging

`.github/workflows/merge.yml` merges the builder's PRs; no model runs in
it. Each time a check finishes on an `impl/<topic>` or `spec/<topic>` PR,
it runs `pnpm merge:decide` from `main`. When every check in
`merge.checks` (`factory.json`) passed on the PR's head commit:

1. **Impl PR:** merged into `spec/<topic>`. The workflow then marks the
   spec PR ready, so CI runs again and no todo may be left.
2. **Spec PR:** merged into `main`. GitHub closes the spec issue.

The merge names the head commit the checks passed on. If anything was
pushed after the review, GitHub refuses it and the workflow stops; the new
commit's checks start a new run. It never merges a draft, a PR labelled
`needs-human`, or a PR the builder did not open: the owner merges those by
hand. It also looks at every open factory PR every 15 minutes, in case
no event started it.

A spec PR gets `Agent review` without a second model run: `review.yml`
carries over the impl PR's passing review when the spec PR's head has the
same tree as the reviewed commit (`pnpm review:main`). A PR into `main`
that the owner opened, or approved at its head, gets it too. Any other PR
into `main` gets no `Agent review` and waits.

## Weekly digest

`.github/workflows/digest.yml` runs every Monday at 07:00 UTC. It opens an
issue (label `digest`) listing the PRs merged in the last 7 days (`digest.days` in
`factory.json`) that no
approver approved or merged (`pnpm factory:digest`), for a quick look
after the fact. No issue when there are none.

## Labels

| Label               | Set by             | Means                                              |
| ------------------- | ------------------ | -------------------------------------------------- |
| `spec`              | issue template     | A spec issue                                       |
| `approved`          | the owner only     | The owner approved the spec                        |
| `factory:planned`   | the planner        | The draft spec PR is open                          |
| `factory:building`  | the tester         | Tests and code are being written for this spec PR  |
| `factory:build`     | the owner          | Start (or rerun) the tester or implementer by hand |
| `changes-requested` | the reviewer       | The review failed; the implementer runs again      |
| `owner-review`      | anyone, or a check | The owner should review this before it merges      |
| `digest`            | the digest         | A weekly list of PRs merged without the owner      |
| `needs-human`       | any agent          | An agent stopped and needs the owner; it says why  |

## Kill switch

Set the repository variable `FACTORY_ENABLED` to `false` (Settings →
Secrets and variables → Actions → Variables). Agent and merge jobs stop at
their first step, and nothing merges on its own. The approval record still runs, because the check depends on
it.

## Settings

Each setting has a default, so nothing needs to be set.

**Gate settings** live in `factory.json`. They decide when work passes or
stops, so changing one is a PR that Owner review (`infra`) holds for the
owner, and an agent cannot loosen one quietly.

| Key                           | Default  | Controls                                                    |
| ----------------------------- | -------- | ----------------------------------------------------------- |
| `review.maxReworks`           | 3        | Failed reviews the implementer reworks before `needs-human` |
| `review.minBlockerConfidence` | 0.8      | A blocker the reviewer is less sure of is posted as a note  |
| `hooks.doneTries`             | 3        | Tries at "done means" before the Claude Code hook gives up  |
| `digest.days`                 | 7        | How far back the weekly digest looks                        |
| `mutation.floor`              | 70       | Mutation score each changed package must reach (see above)  |
| `ownerReview.size`            | 40, 1500 | Files and lines above which Owner review asks for the owner |

A gate setting that is set but is not a number fails the job that reads
it. The digest's schedule is the cron in `digest.yml`: GitHub does not
read schedules from settings, so change both together.

**Run settings** are repository variables (Settings → Secrets and
variables → Actions → Variables), so a new model can be tried without a
PR. An unset variable uses the default.

| Variable                              | Default           | Controls                             |
| ------------------------------------- | ----------------- | ------------------------------------ |
| `FACTORY_PLANNER_MODEL`               | `claude-opus-5-5` | Planner model (`approval.yml`)       |
| `FACTORY_PLANNER_EFFORT`              | `medium`          | Planner effort                       |
| `FACTORY_PLANNER_MAX_TURNS`           | `60`              | Planner turn limit                   |
| `FACTORY_PLANNER_TIMEOUT_MINUTES`     | `45`              | Plan job timeout                     |
| `FACTORY_TESTER_MODEL`                | `claude-opus-5-5` | Tester model (`build.yml`)           |
| `FACTORY_TESTER_EFFORT`               | `medium`          | Tester effort                        |
| `FACTORY_TESTER_MAX_TURNS`            | `120`             | Tester turn limit                    |
| `FACTORY_TESTER_TIMEOUT_MINUTES`      | `90`              | Tester job timeout                   |
| `FACTORY_IMPLEMENTER_MODEL`           | `claude-opus-5-5` | Implementer model (`build.yml`)      |
| `FACTORY_IMPLEMENTER_EFFORT`          | `medium`          | Implementer effort                   |
| `FACTORY_IMPLEMENTER_MAX_TURNS`       | `120`             | Implementer turn limit               |
| `FACTORY_IMPLEMENTER_TIMEOUT_MINUTES` | `90`              | Implementer job timeout              |
| `FACTORY_REVIEWER_MODEL`              | `gpt-6.2-sol`     | Reviewer model (`review.yml`, Codex) |
| `FACTORY_REVIEWER_TIMEOUT_MINUTES`    | `45`              | Review job timeout                   |

The timeouts must be whole numbers. Keep the reviewer a different model
from the implementer: that is the point of the review.

## Smoke test

Actions → Factory smoke test → Run workflow, with an issue number. The
builder app comments on that issue and the reviewer app reads the repo. A
green run means both apps and their secrets work.
