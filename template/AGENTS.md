# AGENTS.md

How this repo works. Read this first, then the file for your task under
`docs/rules/`.

## Layout

```
apps/<name>/         programs that run: backends, frontends, workers
packages/contracts/  shared Zod schemas + types (locked)
specs/product/       what callers can observe -> E2E tests (locked, hard)
specs/modules/       one module's interface -> unit + property tests (locked, light)
tests/e2e/           Playwright tests (locked)
apps/*/src/testing/  shared test fakes, e.g. in-memory adapters (fill-only)
red/                 red proofs: new tests failed before the code (red/<topic>.json)
compose.yaml         services the apps need, if any
factory.json         manifest: apps, their services, locked paths
lefthook.yml         git hooks: the rules below, checked on commit and push
.claude/settings.json Claude Code hooks: the same rules, on every edit
docs/GLOSSARY.md     the words we use, and the ones we don't
docs/rules/          typescript.md, tdd.md, testing.md, automation.md
.agents/skills/      write-specs, implement, review, tdd-contracts, codebase-design
LICENSES/            notices for adapted third-party text
```

pnpm workspaces + Turborepo, ESM, Node 22.22+, 24.11+ or 26+ (`.nvmrc` pins the version). TypeScript runs
directly in Node; there is no build step. The checks, shared config and
test services come from the `@tx-factory/*` packages (tx-factory). Integration and E2E tests need a
running Docker daemon.

## Commands

```sh
pnpm install
pnpm check              # typecheck + lint + unit/property tests, all packages
pnpm test:integration   # adapters against real services (needs Docker)
pnpm test:e2e           # starts services and apps, runs E2E tests (needs Docker)
pnpm services:up        # compose.yaml services for local dev (services:down stops)
pnpm check:spec-ids     # every approved requirement has a test, and back
pnpm check:locks        # this branch only changes what its kind of work may
pnpm check:todos        # no todo is left, except on a draft spec PR
pnpm spec:approved <n>  # the owner approved spec issue <n> (needs gh)
pnpm check:closes --body-file <f>  # a spec PR closes its spec issues
pnpm check:spec-matches-issue  # a spec PR says what its issue approved (needs gh)
pnpm check:owner-review # which ownerReview rules (factory.json) this branch matches
pnpm mutation:targets   # the changed files Stryker mutates on this branch
pnpm mutation:floor <pkg>...  # each package's Stryker score reaches the floor
pnpm merge:decide <pr>  # would the merge workflow merge PR <pr> now (needs gh)
pnpm review:main <pr>   # the Agent review PR <pr> into main gets (needs gh)
pnpm factory:digest     # PRs merged without an approver this week (needs gh)
pnpm spec:record <n>    # the approval record for spec issue <n> (needs gh)
pnpm spec:lint <n>      # spec issue <n> has the shape planning reads (needs gh)
pnpm red:record         # implementation: record that the new tests fail
pnpm check:red          # the red proof holds: re-run before the code, tests fail
pnpm test:mutation      # Stryker mutation testing (slow; nightly in CI)
pnpm format             # Prettier
pnpm hooks:check-edit <file>  # would this change break the rules here?
pnpm hooks:check-pr --base <branch>  # does this PR have the right shape?
pnpm hooks:done         # every check "Done means" needs, as CI runs them
pnpm dev                # run apps in watch mode
```

## How work flows

1. A **spec issue** proposes what must be true, with its contracts
   (`.github/ISSUE_TEMPLATE/spec.md`). The owner discusses it and approves
   it by adding the `approved` label. Only the owner's label counts:
   `pnpm spec:approved <issue>` checks it, and hooks stop agents adding or
   removing that label. Issues run no CI, so nothing fails while a spec
   waits for approval.
2. The approved **spec** goes into `specs/`, naming its issue
   (`issue: <n>` in its header) and set to `status: approved`. A new
   requirement in an approved spec stays `[draft]` until approved on its
   own (`specs/README.md`).
3. **Planning** writes the interfaces (contracts and a stub that throws
   `NotImplemented`) and one **todo** per requirement (`it.todo`, or
   `test.fixme` in E2E), named with its ID. Nothing fails, so CI is
   green. Skill: `write-specs`.
4. **Implementation** turns every todo into a real test, commits, records
   a **red proof** that the new tests fail (`pnpm red:record`), commits
   it, then makes the tests pass in requirement ID order. Each commit
   names the requirements it turns green. Skill: `implement`.
5. **Review** checks the work against the spec and does any refactoring.
   Skill: `review`.

Both sides follow `tdd-contracts`. For module and interface design, use
`codebase-design`. The short version is `docs/rules/tdd.md`.

## Branches

- `spec/<topic>`: spec and test work (specs, contracts, tests, stubs).
- `impl/<topic>`: implementation work. Any other branch name counts as
  implementation work.

Every feature reaches `main` as a stack of two PRs:

1. **Spec PR**, `spec/<topic>` into `main`, opened as a **draft**. It
   holds specs, contracts, stubs and todos, and every check is green.
   `pnpm check:todos` allows todos only while the PR is a draft. Its
   description says `Closes #<n>` for its spec issue
   (`pnpm check:closes`), so GitHub closes the issue when it merges.
2. **Impl PR**, `impl/<topic>` (branched from `spec/<topic>`) into
   `spec/<topic>`, described as `Part of #<n>`. It fills the todos, commits the red proof, then the
   code. All four checks must be green: no todo may be left, and
   `pnpm check:red` re-runs the new tests at the proof's commit to confirm
   they failed before the code. Once the agent review, owner review and
   mutation floor pass too, the merge workflow merges it into
   `spec/<topic>`.
3. The spec PR now holds specs, tests, the red proof and code. The merge
   workflow marks it ready (CI runs again, and now no todo may be left)
   and merges it into `main` when every check is green. GitHub closes the
   spec issue.

The red proof is also uploaded as the `red-proof` artifact of the
`Locks` job, and shown in its job summary.

Changes to the rules and checks alone (no new feature tests) are one
`spec/<topic>` PR into `main`.

No CI run is red on purpose. A red run always means something to fix.

## Locked paths

Implementation work reads these but never edits them. The full list is
`locked` in `factory.json`; in short:

- specs and contracts
- contract tests
- the rules: `AGENTS.md`, `docs/`, `.agents/`
- the checks and their settings: `.github/`, `.claude/`, root `package.json`
  (which pins the `@tx-factory/*` versions), `pnpm-workspace.yaml`,
  `turbo.json`, and every `tsconfig.json`, `eslint.config.js`,
  `vitest*.config.ts`, `stryker.config.js`, `playwright.config.ts`

**Fill-only** paths (`fill` in `factory.json`): unit, property,
integration and E2E test files, and shared fakes in `src/testing/`.
Implementation turns todos into real tests and may add lines (tests,
imports, helpers), but never changes or removes a line that was already
there. Once the red proof is committed, the tests it covers are locked.

CI enforces this on every pull request (`pnpm check:locks`,
`pnpm check:red`). On spec branches, the Owner review check (its `infra`
and `rules` rules) makes the owner review changes to the rules and checks. If one is wrong, stop and raise a change request. See
`docs/rules/tdd.md`.

## Hooks

The rules that a script can check run before work reaches CI, for every
agent and every human. The logic lives once in `@tx-factory/checks`
(run as `tx-checks`), and three callers use it:

- **Git hooks** (`lefthook.yml`, installed by `pnpm install`). Pre-commit
  formats the staged files and refuses: commits on `main`, changes to
  locked paths or proved tests on implementation branches, changed lines
  in fill-only files, a red proof committed with other files, and code
  before the red proof. Commit-msg: after the red proof, a commit names
  the requirements it turns green. Pre-push: nothing goes to `main`, and
  `pnpm hooks:done` passes.
- **Claude Code hooks** (`.claude/settings.json`). Before an edit or shell
  command: the same lock, fill-only and proved-test rules, plus no
  approving a spec (`status: approved`, removing `[draft]`), no merging or
  approving a PR, no PR of the wrong shape, no `--no-verify`. After an
  edit: Prettier formats the file. On stop: `pnpm hooks:done` must pass;
  after `hooks.doneTries` tries (`factory.json`, 3) Claude stops and
  reports to a human.
- **Any other agent** calls the `pnpm hooks:*` scripts, and is caught by
  the git hooks anyway.

Never skip a hook (`--no-verify`, `LEFTHOOK=0`). CI still checks
everything.

## Approval

**Target model.** The owner's only part is working out the spec with an
agent and approving it: a spec is approved on its spec issue, by the
owner's `approved` label (`factory.json` "approvers"). Everything after
that (tests, code, review and merging) belongs to agents, gated by the
checks. Agents never approve their own work.

**Agent identities.** Agents act on GitHub through two GitHub Apps, never
through the owner's account (`factory.json` "agents"):

- The builder app (`factory.json` "agents.builder") pushes branches, opens PRs, sets labels and, through
  the merge workflow only, merges factory PRs. It has no permission to
  change workflows or repository settings.
- The reviewer app (`factory.json` "agents.reviewer") reviews PRs and reports the `Agent review` check.

What runs on its own, and how to stop it, is in `docs/rules/automation.md`.

Because the owner is no longer the author of agent PRs, the owner can
review them like anyone else's.

**Rulesets.** `main: checks` has no bypass, so nobody, admins included,
can merge a PR until every check is green: `Check`, `Locks`,
`Integration tests`, `E2E tests`, `Agent review` (set only by the
reviewer app), `Owner review` and `Stryker (changed files)` (the mutation
floor). It also forbids force pushes and deletion. `main: review` asks for
a PR and no approval, and has no bypass either.

**Merging.** The merge workflow (`.github/workflows/merge.yml`, a script,
no model) merges the builder's impl and spec PRs once every check is
green. The owner's part after approving the spec is only the PRs that
Owner review flags (database, auth, secrets, dependencies, infrastructure,
the rules and checks, data, large changes, or an `owner-review` label):
their check waits for the owner's approval. PRs the owner opens, including
those from agents the owner runs by hand, are merged by the owner. A
weekly digest issue lists what merged without the owner.

## Done means

- `pnpm check`, `pnpm test:integration`, `pnpm test:e2e` and
  `pnpm check:spec-ids` pass, and `pnpm format:check` is clean.
- Every requirement you worked on has a real test with its ID, no todo is
  left (`pnpm check:todos`) and the red proof holds (`pnpm check:red`).
- No new `any`, casts, `skip`/`only`, or lint suppressions without a reason.
- Words match `docs/GLOSSARY.md`.
