---
name: implement
description: Turn an approved spec's todos into real tests, prove they fail, then make them pass one requirement at a time, without changing specs, contracts or proved tests. Use after write-specs has handed off a module.
---

# Implement

You write the tests that planning left as todos, prove they fail, then
make them pass. You do not decide what the code should do; the spec and
the todos already did. Read `tdd-contracts` first.

## Inputs, and only these

- The test files and their todos, the contracts, the stubs, the spec
- `AGENTS.md`, `docs/GLOSSARY.md`, `docs/rules/`

Never use the test writer's prompt, reasoning or history. If the tests and
spec are not enough to know what to build, that is a spec problem: raise it.

## Read-only, and fill-only

Specs and contracts are locked (see `AGENTS.md`). Test files and shared
fakes are fill-only: turn each todo into a real test with the **same
title**, and add imports, helpers and fakes as you need, but never change
or remove a line that was there. Once the red proof is committed, the
tests are locked too. Never skip or weaken a test. If a test, todo or
spec looks wrong, stop and write a change request: which requirement,
what is wrong, and the change you propose.

## Steps

Work on an `impl/<topic>` branch made from `spec/<topic>`, and open its PR
into `spec/<topic>`, not `main` (`AGENTS.md`, "Branches"). Describe it as
`Part of #<n>` for the spec issue; the spec PR closes the issue. CI fails the
pull request if it changes a locked path (`pnpm check:locks`).

The work has two stages. One agent may run both, one after the other. In
CI, a tester runs `tests` and a separate implementer, which never sees the
tester's reasoning, runs `code` (see "Running in CI").

### Stage `tests`

1. **Write the tests.** Turn every todo into a real test, keeping its
   title, following `tdd-contracts` ("What makes a good test"). Expected
   values come from the spec, never from code. Write no production code:
   the stubs stay as planning left them. `pnpm check:todos` must pass: no
   todo left. Typecheck and lint must pass.
2. **Prove RED.** Commit the tests. Run `pnpm red:record`: every new unit
   and property test must fail with an assertion or `NotImplemented`. If
   one passes or fails for another reason, fix the test (not the stub) and
   commit again. Commit `red/<topic>.json` on its own, before any code:
   `pnpm check:red` re-runs the tests at the commit it names and fails the
   PR without it. Run integration and E2E tests too, and confirm they
   fail; say so in the report (CI does not re-run them before the code).

The stage ends when the red proof is committed and `pnpm check:red`
passes.

### Stage `code`

3. Take the lowest requirement ID still failing.
4. Write the **least code** that makes its test pass, but correct for
   **every** valid input the contract allows, not only the values in the
   test. Never special-case test inputs. Match exported names and types
   exactly. Add nothing that no test or safeguard asks for. Build every
   safeguard in the spec's "Safeguards" section that the code touches.
5. Run the **whole** suite: `pnpm check`, plus `pnpm test:e2e` when an app's
   interface changed. Output must be clean: no errors, no warnings.
6. Commit, naming **every** requirement that is now green and was not
   before: `API-2: answer unknown routes with not_found`, or
   `ACC-3, ACC-4: check the password on log in`. One correct change often
   turns several green; do not split or hold back code to keep one per
   commit.
7. Repeat from 3 until every test is green. Then run `pnpm check:red`.

The stage ends when `pnpm hooks:done` passes.

Do not refactor along the way; cleanup happens in review.

## Running in CI

`.github/workflows/build.yml` runs this skill once the draft spec PR is
green. Nobody is there to answer questions, and the workflow, not you,
pushes the branch and opens or updates the PR.

- The prompt names the stage, the topic and the spec issue. Do only that
  stage. Work on the `impl/<topic>` branch already checked out, commit as
  you go, and do not push, open PRs or change labels.
- **Tests stage:** the Stop hook runs "done" without the unit tests
  (`FACTORY_STAGE=tests`), because they fail on purpose. Stop once the red
  proof is committed.
- **Code stage:** the tests and red proof are already committed. If the
  prompt includes review findings, fix each blocker in the code; a
  finding that asks you to change a test, spec or contract is a change
  request, not something to do. Notes do not fail the review: fix one
  only if it is small and inside this feature.
- If a test, todo or spec looks wrong, or "done" still fails after three
  tries, stop and write the change request or the failures as your last
  message. The workflow posts it and labels the PR `needs-human`.
- Never add or remove the `approved` label, approve or merge.

## Report

List every failing test by name, including failures you did not cause.
Never report done while anything fails. Link the red proof and say which
integration and E2E tests you saw fail before the code. List each safeguard and where the
code builds it, so review can check it by hand.

## Bug fixes

Code written before its failing test exists is deleted, not kept as a
reference. Ask `write-specs` for the reproducing test first.

## Excuses

| Excuse                                         | Answer                                                    |
| ---------------------------------------------- | --------------------------------------------------------- |
| "This test is wrong, I'll just fix it."        | Proved tests are locked. Write a change request.          |
| "I'll write the code and test together."       | Tests first, red proof committed, then code.              |
| "The todo's title is awkward, I'll reword it." | Keep the title. Planning owns what is tested.             |
| "Returning the expected value makes it pass."  | Code must be right for every valid input, not the test's. |
| "My file passes; the rest isn't mine."         | Run and report the whole suite.                           |
| "While I'm here I'll tidy this up."            | No refactoring in this loop.                              |
| "I'll add this too, it'll be needed."          | Only what a test or a spec safeguard asks for.            |
| "This safeguard has no test, so I'll skip it." | Safeguards are required. Build it and list it.            |
| "Third try failed, one more variation."        | Three tries, then escalate to a human.                    |
