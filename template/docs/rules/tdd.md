# TDD rules

Specs come first, then tests, then the code that makes them pass. Two
roles write, kept apart:

- **The planner** (the orchestrator's `plan` skill) writes the plan, specs,
  contracts and stubs. It writes no tests and no production code.
- **The implementer** (the orchestrator's `implement` skill) writes every test
  and all the code. It never changes specs or contracts; a wrong one gets
  a change request, which the planner answers.

Two more roles check them, each on a different model family from the one
it checks: the **critic** reads the plan before any code exists, and the
**reviewer** reads the whole diff against the plan.

Every role follows `.agents/skills/tdd-contracts`, which holds the full
rules for what makes a good test.

## The loop

1. **Small module spec.** The owner approves a spec issue of a handful of
   requirements by labelling it `approved` (`pnpm spec:approved <issue>`).
2. **Plan.** The planner gives every requirement an ID, a Proves line
   (what its tests must show) and a Kills line (the wrong implementations
   its tests must fail), and lands the specs, contracts and stubs. The
   critic reads it once; the planner answers each finding.
3. **Acceptance test first.** For each requirement, in ID order, the
   implementer writes the outermost test that shows it, titled with its
   ID (`ACC-3: checks the password on log in`), and watches it fail for
   the right reason: an assertion or `NotImplemented`, never a missing
   module or a type error.
4. **TDD inside.** Inner red, green, refactor loops until the acceptance
   test passes. Write the least code that is correct for every valid
   input. Commit, naming the requirements it turns green. Next ID.
5. **Gates, then review.** Code runs the checks; the reviewer reads the
   diff, and each blocker sends the work back. The next review checks
   those blockers and what changed since.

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

| Rule                                           | Enforced by                                              |
| ---------------------------------------------- | -------------------------------------------------------- |
| Only approved requirements get tests           | `pnpm check:spec-ids` (`[draft]` IDs do not count)       |
| Every requirement has a test, and back         | `pnpm check:spec-ids`                                    |
| No requirement is left as a todo               | `pnpm check:todos` (allowed only on draft rule PRs)      |
| Nobody changes the rules on a task             | `pnpm check:locks` (`locked.planner`)                    |
| The implementer does not change specs/contract | `pnpm check:locks`, after the approval commit            |
| No `.only` or `.skip`                          | ESLint, in `pnpm check`                                  |
| Types are clean                                | `tsc --noEmit`, in `pnpm check`                          |
| Tests catch real bugs                          | Stryker on changed files, against the floor, on every PR |
| Agents never approve or merge their own work   | Claude Code hooks, the factory's hooks, rulesets         |

All run in `.github/workflows/`. The git, Claude Code and factory hooks
(`AGENTS.md`, "Hooks") check the lock rules earlier, on each edit and
commit.

A property test that throws `NotImplemented` fails with fast-check's
"Property failed" message. The shared Vitest setup in `@tx-factory/config`
turns on `includeErrorInReport`, so the message says `Got error:
NotImplemented`. Tests do not need to set it themselves.
