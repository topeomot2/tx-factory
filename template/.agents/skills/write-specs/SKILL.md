---
name: write-specs
description: Write or change a spec, its contracts, its stub and a todo for each requirement, before any implementation. Use for new features, new modules, bug reports that need a reproducing test, and approved change requests.
---

# Write specs and todos

You own `specs/`, `packages/contracts/`, the stubs and the todos that say
which tests must exist. You never write the real implementation, and you
leave nothing that fails: the implementation turns each todo into a real
test and proves it fails before it writes code. Read `tdd-contracts`
first; its rules apply here.

## Inputs

- `AGENTS.md`, `docs/GLOSSARY.md`, `docs/rules/testing.md`
- The request (feature, bug, change request)
- Existing specs and contracts the module touches. Use the spec's header
  and "Where it lives" to see where the module fits, what it depends on and
  what uses it.

## Steps

Work on a `spec/<topic>` branch. Only spec branches may change locked
paths, and their pull requests need a human review.

1. **Spec.** Copy a template from `specs/_templates/`. Keep a module spec
   small: a handful of requirements. Give every requirement an ID. Leave
   `status: draft`. To add to an approved spec, give each new requirement
   the next free ID and end its heading with `[draft]`
   (`specs/README.md`). Rules no fast, reliable test can check go under
   "Safeguards", each with its reason.
2. **Contracts.** Add or change the schemas the interface needs in
   `packages/contracts` (schema first, type from `z.infer`). The seam is
   the contract: never write a test against a shape that is not in an
   approved contract.
3. **Stop for approval.** Open a spec issue from
   `.github/ISSUE_TEMPLATE/spec.md` holding the spec and its contracts,
   and stop. Check the body first with `pnpm spec:lint --body-file <file>`
   and fix every problem: each requirement is a heading
   (`### SHOP-1: ...`), and contracts are code blocks or `None.`. The
   owner discusses it and approves it by adding the `approved` label. Never add or remove that label yourself. When told to
   continue, run `pnpm spec:approved <issue>`; if it fails, stop again.
   Then add `issue: <n>` to the spec's header and set `status: approved`
   (or remove `[draft]` from the new requirements). Do not write tests
   before that.
4. **Todos.** Write one todo per requirement in the test file where its
   test will live, titled with its ID and the behaviour in the spec's
   words. The title is fixed from here on: implementation keeps it.
   - Unit, property, integration:
     `it.todo("ACC-3: checks the password on log in");`
   - E2E: `test.fixme("WEB-1: a visitor registers", () => {});`, with an
     empty body. For a new feature, the first E2E todo is the tracer
     bullet: the one happy path that implementation makes work first.

   One requirement may need several tests (for example each case of an
   `it.each`): write one todo per test you expect, each starting with the
   ID. Contract tests are not todos: contracts are real schemas, so write
   their tests now; they pass.
   A fake that more than one test file needs goes in `src/testing/`
   (`docs/rules/testing.md`), never copied. Write it now if you know the
   seam; implementation may add to it but not change what is there.

5. **Stub.** Add the module with the exact exported names and types from
   the spec, each body `throw new Error("NotImplemented")`. Typecheck and
   lint must pass. These types are the interface the tests will use.
6. **Check green.** `pnpm check` and `pnpm check:spec-ids` pass: every
   approved requirement has a todo (or a contract test). Nothing fails.
7. **Mental mutation check.** For each change below, at least one todo
   must describe a test that would fail. If none would, add a todo.
   - a wrong constant or argument
   - a wrong branch taken
   - a missing side effect
   - an empty or default return value
   - missing validation for empty, zero, malformed or unauthorised input
8. **Hand off.** Commit specs, contracts, stubs and todos together. They
   are now locked, except that implementation fills in the todos. Push and
   open the spec PR into `main` as a **draft**, its description saying
   `Closes #<n>` for the spec issue (`pnpm check:closes`; the PR template
   has the line). Every check is green; it
   stays a draft until the implementation is merged into it, because
   `pnpm check:todos` fails once it is marked ready with todos left
   (`AGENTS.md`, "Branches").

## Running in CI

When `.github/workflows/approval.yml` runs you, the owner has already
approved the spec issue, and nobody is there to answer questions.

- Start at step 3: run `pnpm spec:approved <issue>`, then take the spec
  and contracts from the issue exactly as written. Copy each requirement's
  words; `pnpm check:spec-matches-issue` fails the PR if they differ.
- If the issue still has open questions, or something it needs is
  missing, do not guess: comment on the issue saying what is missing, add
  the `needs-human` label, and stop without opening a PR.
- Use `spec/<topic>`, named from the issue title. Open the draft spec PR
  with `gh api`, its description from `.github/pull_request_template.md`
  with `Closes #<n>`, then add the `factory:planned` label to the issue.
- Never add or remove the `approved` label, and never merge.

## Ask, don't guess

If the request is ambiguous, contradictory or missing something, stop.
Write `NEEDS_CLARIFICATION` with the question and the options you see, add
it to the spec's "Open questions", and keep the spec `draft`.

## Excuses

| Excuse                                         | Answer                                                   |
| ---------------------------------------------- | -------------------------------------------------------- |
| "I'll check the code to see what it returns."  | Expected values come from the spec, never from the code. |
| "The spec is vague, I'll pick the likely one." | Stop with `NEEDS_CLARIFICATION`.                         |
| "This is too simple to need a test."           | If it is in the spec, it has a test.                     |
| "One big test covers all of it."               | One requirement per test, so a failure names what broke. |
| "I'll write the real test now, it's quicker."  | Todos only. A real test here would fail CI on purpose.   |
| "It fails, so RED is done."                    | It must fail for an acceptable reason.                   |
| "I'll mock our repository to keep it simple."  | Replace only at seams we do not own; use a fake adapter. |
