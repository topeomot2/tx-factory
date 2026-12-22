# AGENTS.md

How this repo works. Read this first, then the file for your task under
`docs/rules/`.

## Layout

```
apps/<name>/         programs that run: backends, frontends, workers
packages/contracts/  shared Zod schemas + types (locked for the implementer)
specs/product/       what callers can observe -> E2E tests (locked for the implementer)
specs/modules/       one module's interface -> unit + property tests (locked for the implementer)
tests/e2e/           Playwright tests
apps/*/src/testing/  shared test fakes, e.g. in-memory adapters
compose.yaml         services the apps need, if any
factory.json         manifest: apps, their services, locked paths, factory settings
lefthook.yml         git hooks: the rules below, checked on commit and push
.claude/settings.json Claude Code hooks: the same rules, on every edit
docs/GLOSSARY.md     the words we use, and the ones we don't
docs/rules/          typescript.md, tdd.md, testing.md, automation.md
.agents/skills/      tdd-contracts, codebase-design (read by every role)
.agents/LESSONS.md   what reviews caught that plans missed
LICENSES/            notices for adapted third-party text
```

pnpm workspaces + Turborepo, ESM, Node 22.22+, 24.11+ or 26+ (`.nvmrc` pins the version). TypeScript runs
directly in Node; there is no build step. The checks, shared config and
test services come from the `@tx-factory/*` packages (tx-factory).
Integration and E2E tests need a running Docker daemon.

## Commands

```sh
pnpm install
pnpm check              # typecheck + lint + unit/property tests, all packages
pnpm test:integration   # adapters against real services (needs Docker)
pnpm test:e2e           # starts services and apps, runs E2E tests (needs Docker)
pnpm services:up        # compose.yaml services for local dev (services:down stops)
pnpm check:spec-ids     # every approved requirement has a test, and back
pnpm check:locks        # this branch only changes what its kind of work may
pnpm check:todos        # no todo is left, except on a draft rule PR
pnpm spec:approved <n>  # the owner approved spec issue <n> (needs gh)
pnpm spec:lint <n>      # spec issue <n> has the shape planning reads (needs gh)
pnpm check:owner-review # which ownerReview rules (factory.json) this branch matches
pnpm mutation:targets   # the changed files Stryker mutates on this branch
pnpm mutation:floor <pkg>...  # each package's Stryker score reaches the floor
pnpm factory:digest     # PRs merged without an approver this week (needs gh)
pnpm test:mutation      # Stryker mutation testing (slow; nightly in CI)
pnpm format             # Prettier
pnpm hooks:check-edit <file>  # would this change break the rules here?
pnpm hooks:check-pr --base <branch>  # does this PR have the right shape?
pnpm hooks:done         # every check "Done means" needs, as CI runs them
pnpm dev                # run apps in watch mode
```

## How work flows

1. A **spec issue** says what must be true, in the owner's words
   (`.github/ISSUE_TEMPLATE/spec.md`; `pnpm spec:lint <n>` checks its
   shape). The owner approves it by adding the `approved` label. Only an
   approver's label counts (`pnpm spec:approved <n>`), and hooks stop
   agents adding or removing it.
2. The **factory** (`@tx-factory/orchestrator`, on its box) picks the
   issue up and runs four roles, each a skill in that package:
   - the **planner** writes the plan, the specs (`status: approved`,
     naming the issue), the contracts and stubs;
   - the **critic**, on a different model family, reads the landed plan
     once, and the planner answers each finding;
   - the orchestrator records the owner's approval in the specs, in a
     commit titled `Record the owner's approval of #<n> in its specs`;
   - the **implementer** writes every test and all the code, one
     requirement at a time (ATDD, then TDD inside);
   - the **reviewer**, on a different model family, reviews the whole
     diff against the plan; a blocker sends the work back.
3. Code runs the gates between the roles (`pnpm check`, integration, E2E,
   spec IDs, locks). When the reviewer approves, the factory pushes
   `task/<n>` and opens one PR into `main` that says `Closes #<n>`.
4. The PR merges when every required check is green. At autonomy `full`
   the factory merges it, unless Owner review matched; otherwise it waits
   for the owner ("Approval").

Both sides of a task follow `tdd-contracts`; for module and interface
design, `codebase-design`. The short version is `docs/rules/tdd.md`. What
runs on its own, and how to stop it, is `docs/rules/automation.md`.

## Branches

- `task/<n>`: the factory's work on issue `<n>`.
- `spec/<topic>`: changes to the rules and checks (this file, `docs/`,
  `.agents/`, `.github/`, `factory.json`, the config files), and new apps
  and packages, whose config files are locked. One PR into `main`, opened as a draft, then marked
  ready.
- Any other branch: ordinary work by hand. It may not change the rules,
  specs or contracts.

Every PR goes into `main`. Nobody commits to `main` directly.

No CI run is red on purpose. A red run always means something to fix.

## Locked paths

`locked` in `factory.json` has two lists:

- `locked.planner`: the rules and checks. No role changes them, on a task
  or by hand; only a `spec/` branch does. In short: `AGENTS.md`, `docs/`,
  `.agents/`, `.github/`, `.claude/`, `factory.json`, root `package.json`
  (which pins the `@tx-factory/*` versions), `pnpm-workspace.yaml`, `turbo.json`, `lefthook.yml`, and every
  `tsconfig.json`, `eslint.config.js`, `vitest*.config.ts`,
  `stryker.config.js` and `playwright.config.ts`.
- `locked.implementer`: specs and contracts. The planner writes them; the
  implementer reads them but never changes them, except contract tests
  (`packages/contracts/**/*.test.ts`). If one is wrong, the implementer
  raises a change request and the planner answers it.

CI enforces this on every PR (`pnpm check:locks`). On a `task/<n>` branch
it finds the approval commit: specs and contracts may change only before
it. On `spec/` branches, Owner review (its `infra` and `rules` rules)
makes the owner review every change to the rules and checks. See
`docs/rules/tdd.md`.

## Hooks

The rules that a script can check run before work reaches CI, for every
agent and every human. The logic lives once in `@tx-factory/checks`
(run as `tx-checks`), and three callers use it:

- **Git hooks** (`lefthook.yml`, installed by `pnpm install`). Pre-commit
  formats the staged files and refuses commits on `main` and changes to
  locked paths. Pre-push: nothing goes to `main`, and `pnpm hooks:done`
  passes.
- **Claude Code hooks** (`.claude/settings.json`), for Claude working in
  this repo by hand. Before an edit or shell command: the same lock rules,
  plus no approving a spec (`status: approved`, removing `[draft]`), no
  merging or approving a PR, no PR into anything but `main`, no
  `--no-verify`. After an edit: Prettier formats the file. On stop:
  `pnpm hooks:done` must pass; after `hooks.doneTries` tries
  (`factory.json`, 3) Claude stops and reports to a human.
- **The factory's agents** have hooks of their own
  (`@tx-factory/orchestrator`): they refuse a tool call that leaves the
  worktree, changes a file locked for that role, or pushes. The gates
  check the same from git afterwards.

Never skip a hook (`--no-verify`, `LEFTHOOK=0`). CI still checks
everything.

## Approval

**The owner's part** is working out the spec issue with an agent and
approving it with the `approved` label (`factory.json` "approvers"), plus
reviewing the PRs that Owner review flags. Everything else (plan, tests,
code, review and, at autonomy `full`, merging) belongs to the factory,
gated by the checks. Agents never approve their own work.

**Agent identity.** The factory acts on GitHub through the `{{builderSlug}}`
GitHub App, never through the owner's account (`factory.json` "agents"),
and only through the broker (`@tx-factory/broker`), which allows a fixed set
of calls. The app pushes `task/<n>` branches, opens PRs, comments, sets
labels and merges. It has no permission to change workflows or repository
settings.

**Autonomy** (`orchestrator.autonomy` in `factory.json`; an issue's
`autonomy:` label overrides it):

- `ask`: the factory stops after the plan; the owner's `resume` label
  approves it.
- `review` (the default): the factory opens the PR and the owner merges
  it.
- `full`: the factory merges the PR once every required check is green,
  unless Owner review matched.

**Rulesets.** `main: checks` has no bypass, so nobody, admins included,
can merge a PR until every required check is green: `Check`, `Locks`,
`Integration tests`, `E2E tests`, `Owner review` and
`Stryker (changed files)` (the mutation floor). It also forbids force
pushes and deletion. `main: review` asks for a PR and no approval, and has
no bypass either.

**Owner review** flags PRs that touch the database, auth, secrets,
dependencies, infrastructure, the rules and checks, data, large changes,
or carry an `owner-review` label. Its check waits for the owner's approval
of the PR's latest commit. PRs the owner opens are merged by the owner. A
weekly digest issue lists what merged without the owner.

## Done means

- `pnpm check`, `pnpm test:integration`, `pnpm test:e2e` and
  `pnpm check:spec-ids` pass, and `pnpm format:check` is clean.
- Every requirement you worked on has a real test with its ID, and no
  todo is left (`pnpm check:todos`).
- No new `any`, casts, `skip`/`only`, or lint suppressions without a reason.
- Words match `docs/GLOSSARY.md`.
