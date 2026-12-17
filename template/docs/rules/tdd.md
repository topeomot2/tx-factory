# TDD rules

Specs come first, then failing tests, then the code that makes them pass.
Two roles, kept apart:

- **Planning** (spec and test work, `.agents/skills/write-specs`) writes
  specs, contracts, a stub and one todo per requirement. It never writes
  the real implementation, and nothing it writes fails.
- **Implementation work** (`.agents/skills/implement`) turns each todo into
  a real test, proves the tests fail, then makes them pass. It never
  changes specs or contracts, and never changes a test once it is proved.

No CI run is red on purpose. The red phase happens inside the
implementation branch, and CI checks the proof of it instead.

Both follow `.agents/skills/tdd-contracts`, which holds the full rules for
what makes a good test.

## The loop

1. **Small module spec.** The owner approves a module spec of a handful of
   requirements, together with its contracts, by labelling its spec issue
   `approved` (`pnpm spec:approved <issue>`).
2. **Tracer bullet.** A new feature starts with one E2E happy-path test
   from its product spec.
3. **Todos.** Planning writes one todo per requirement, titled with its
   ID and the behaviour, against a stub that throws `NotImplemented`:
   `it.todo("ACC-3: checks the password on log in")`, or
   `test.fixme("WEB-1: ...", () => {})` in E2E. Todos do not fail, so
   planning CI is green.
4. **All tests, then prove RED.** Implementation turns every todo into a
   real test, keeping its title, and commits. Each must fail for an
   acceptable reason: an assertion or `NotImplemented`, never a missing
   module or a type error. `pnpm red:record` checks this and writes the
   red proof, `red/<topic>.json`; commit it before any code. The tests
   are now locked.
5. **Green in ID order.** Take the lowest failing ID, write the least code
   that is correct for every valid input, and commit. One correct function
   often turns several requirements green at once; that is fine. Each
   commit names every requirement it turns green
   (`ACC-3, ACC-4: check the password on log in`). Never commit with a
   test still red that the commit claims.
6. **Refactor in review,** not in the loop.

## Hard rules

- Expected values come from the spec, never from running the code.
- Implementation adds nothing that no test or **safeguard** asks for. A
  safeguard is a rule in the spec's "Safeguards" section that no fast,
  reliable test can check (equal login timing for real and unknown
  emails, for example). Each has a reason, and review checks it by hand.
- Never weaken a test to make it pass: no loosened assertion, no `skip`,
  `only` or deleted test.
- Locked files (`AGENTS.md`, "Locked paths") change only through a change
  request.
- An unclear spec gets `NEEDS_CLARIFICATION` and an open question. Nobody
  guesses.
- A bug fix starts with a failing test that reproduces it.
- Three failed attempts at the same step: stop and escalate to a human.

## Checked by tools, not trust

| Rule                                       | Enforced by                                          |
| ------------------------------------------ | ---------------------------------------------------- |
| New tests fail for the right reason first  | `pnpm check:red`: re-runs at the red proof's commit  |
| Tests do not change once proved            | `pnpm check:red`                                     |
| No requirement is left as a todo           | `pnpm check:todos` (allowed only on draft spec PRs)  |
| Only approved requirements get tests       | `pnpm check:spec-ids` (`[draft]` IDs do not count)   |
| Implementation does not touch locked paths | `pnpm check:locks`                                   |
| Implementation only fills in test files    | `pnpm check:locks` (`fill` in `factory.json`)        |
| No `.only` or `.skip`                      | ESLint, in `pnpm check`                              |
| Types are clean                            | `tsc --noEmit`, in `pnpm check`                      |
| Every requirement has a test, and back     | `pnpm check:spec-ids`                                |
| Tests catch real bugs                      | Stryker, nightly (`pnpm test:mutation`), report-only |
| Red proof on its own, before any code      | Git pre-commit hook (`pnpm hooks:check-commit`)      |
| Commits name the requirements turned green | Git commit-msg hook (`pnpm hooks:check-msg`)         |
| Agents never approve or merge              | Claude Code hooks (`.claude/settings.json`)          |

All run in `.github/workflows/`. The git and Claude Code hooks
(`AGENTS.md`, "Hooks") check the lock, fill-only, red proof order and
commit message rules earlier, on each edit and commit.

## The red proof

`pnpm red:record` runs the unit and property tests that this branch turned
from todos into real tests. If each fails for an acceptable reason, it
writes `red/<topic>.json`: the commit, when, and how each test failed. It
needs a clean working tree, so the proof names a commit that holds the
tests.

`pnpm check:red` does not trust the file. It checks that the proof covers
every new real test, that its commit is on the branch, and that those
tests have not changed since. Then it puts the code back as it was at that
commit, re-runs the tests, and fails unless each fails for an acceptable
reason. The result goes to the job summary and the `red-proof` artifact.

## What RED skips

`pnpm check:red` judges new unit and property tests only. It skips:

- **Contract tests** (`packages/contracts`): contracts are real schemas,
  approved with the spec, so their tests pass before any implementation.
- **Integration and E2E tests:** they need services and running apps.

A property test that throws `NotImplemented` fails with fast-check's
"Property failed" message. The shared Vitest setup in `@tx-factory/config`
turns on `includeErrorInReport`, so the message says `Got error:
NotImplemented`. Tests do not need to set it themselves.
