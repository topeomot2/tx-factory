---
id: CHK
status: approved
issue: 52
contracts: []
---

# Checks

Where it lives: `packages/checks`

## Purpose

The rules in `docs/rules/tdd.md` that a script can enforce, so CI checks
them instead of trusting agents. The logic is pure functions; small CLIs in
`src/cli/` read git and files and call them.

## Interface

Everything a caller must know to use this module. Tests use only this.

### Exports

| Export                    | Kind     | Summary                                                                    |
| ------------------------- | -------- | -------------------------------------------------------------------------- |
| `idsFromSpec`             | function | Status, live requirement IDs and `[draft]` IDs of one spec                 |
| `approvedIds`             | function | IDs of one spec that tests may be written for                              |
| `idsFromTestSource`       | function | IDs that test names start with in one test file                            |
| `idFromTitle`             | function | The ID a test title starts with                                            |
| `compareIds`              | function | Approved IDs with no test; test IDs with no approved requirement           |
| `workKind`                | function | `spec/...` branches are spec work; all others implementation               |
| `lockViolations`          | function | Changed files a kind of work may not touch                                 |
| `fillOnlyFiles`           | function | Changed files implementation may fill in but not rewrite                   |
| `fillProblems`            | function | Lines of a fill-only file that were changed or removed                     |
| `classifyFailure`         | function | Why a test failed: assertion, NotImplemented, or other                     |
| `redProblems`             | function | New requirement tests that do not fail for the right reason                |
| `filesToRestore`          | function | Unlocked files to put back as they were at the proof's commit              |
| `redTestFiles`            | function | Test files RED judges, and the ones it skips                               |
| `proofPath`               | function | Where a branch keeps its red proof                                         |
| `parseProof`              | function | Reads a red proof, or says what is wrong with it                           |
| `unprovenIds`             | function | IDs that need a red proof but are not in the proof                         |
| `testIds`                 | function | IDs a test file names, split into real tests and todos                     |
| `todoTitles`              | function | Full titles of the todo tests in one test file                             |
| `idsToProve`              | function | IDs a test file turned from todo (or nothing) into a real test             |
| `todosAllowed`            | function | Todos may stay only on a draft spec PR                                     |
| `baseFor`                 | function | The branch a branch's work is compared with                                |
| `editProblems`            | function | Why a change to one file breaks the rules for a branch                     |
| `approvalProblems`        | function | Whether a spec change approves it, which only the owner does               |
| `shellWriteTargets`       | function | Files a shell command writes, moves or removes                             |
| `commandProblems`         | function | Commands that skip the hooks or approve for the owner                      |
| `prProblems`              | function | Whether a pull request has the shape "Branches" asks for                   |
| `commitProblems`          | function | Whether a commit keeps the red proof's order                               |
| `messageProblems`         | function | Whether a commit message names the requirements it turns green             |
| `doneSteps`               | function | The checks "done means" runs on a branch                                   |
| `issueApproval`           | function | Whether an approver gave a spec issue the `approved` label                 |
| `specIssue`               | function | The spec issue a spec's front matter names (`issue: 12`)                   |
| `closedIssues`            | function | Issues a PR description closes ("Closes #12")                              |
| `issuesToClose`           | function | Spec issues that changed specs newly name                                  |
| `closesProblems`          | function | Spec issues a PR description does not close                                |
| `issueSections`           | function | The Spec and Contracts sections of a spec issue's body                     |
| `requirementTexts`        | function | Each requirement ID in a spec, with its text normalised                    |
| `specIssueProblems`       | function | Problems with a spec issue's shape that would fail planning                |
| `specLintComment`         | function | The comment the spec lint workflow posts on a spec issue                   |
| `specMatchProblems`       | function | Requirements a spec PR adds or changes that differ from its approved issue |
| `contractMatchProblems`   | function | Contract code in the issue that the PR's contract files do not contain     |
| `recordedBodyHash`        | function | The issue body hash recorded when the owner approved it                    |
| `bodyHash`                | function | The hash the approval workflow records for an issue body                   |
| `approvalCurrentProblems` | function | Whether the issue still says what was approved                             |
| `ownerReviewRules`        | function | The `ownerReview` rules in factory.json, or what is wrong with them        |
| `parseDiff`               | function | The files of a diff, with their added lines and line counts                |
| `ruleMatches`             | function | Rules that cover a changed file by path or an added line by pattern        |
| `sizeMatch`               | function | The `size` match when a change has too many files or lines                 |
| `linkedIssues`            | function | Issues a PR description names with "Closes #n" or "Part of #n"             |
| `labelMatch`              | function | The `label` match when the PR or its issue has `owner-review`              |
| `ownerReviewComment`      | function | The comment that lists each matched rule                                   |
| `mutationTargets`         | function | Changed files each package's Stryker config mutates                        |
| `factoryPr`               | function | Whether a PR is the builder's impl or spec PR, or why not                  |
| `mergeAction`             | function | Whether the merge workflow merges a PR now, waits, or skips it             |
| `ownerApproved`           | function | Whether an approver approved a PR's head commit                            |
| `ownerReviewVerdict`      | function | Whether Owner review passes, or what it waits for                          |
| `agentReviewOnMain`       | function | The Agent review a PR into main gets, if any                               |
| `mutationScore`           | function | The share of covered mutants a Stryker report killed                       |
| `mutationFloorProblems`   | function | Packages whose score on changed files is below the floor                   |
| `digestBody`              | function | The weekly digest of PRs merged without an approver                        |

CLIs, run from the repo root: `pnpm check:spec-ids`, `pnpm check:locks`,
`pnpm check:todos`, `pnpm check:red`, and `pnpm red:record`, which writes
the red proof that `pnpm check:red` checks.

Hooks, which check the same rules before work reaches CI:
`pnpm hooks:check-edit <file>...` (`--stdin` for proposed content),
`pnpm hooks:check-commit`, `pnpm hooks:check-msg <file>`,
`pnpm hooks:check-push`, `pnpm hooks:check-pr --base <branch>` and
`pnpm hooks:done`. `pnpm spec:approved <issue>` says whether a spec issue
is approved (it reads the issue's events with the GitHub CLI).
`pnpm check:closes` checks that a PR into main says "Closes #<n>" for
each spec issue its specs newly name (CI passes the description as
`PR_BODY`; locally use `--body-file <file>`). `pnpm check:spec-matches-issue`
checks that a spec PR says what the owner approved: for each spec issue
its changed specs name, it reads the issue body and comments with the
GitHub CLI and reports every problem from CHK-44 to CHK-47; on other
branches it reports nothing. `pnpm spec:lint <issue>` (or `--body-file <file>` for a draft)
reports every problem from CHK-59 to CHK-64 with a spec issue's shape;
`--comment` prints the comment from CHK-65 instead.
`.github/workflows/spec-lint.yml` posts it when a spec issue is opened,
edited or labelled, and `approval.yml` stops before recording an approval
while it fails. `pnpm spec:record <issue>` prints the
approval record that `.github/workflows/approval.yml` posts as the
builder app. `lefthook.yml` runs them as git hooks; `.claude/settings.json`
runs them through `src/cli/hooks/claude.ts` as Claude Code hooks.
`doneSteps` takes an optional stage, `all` (the default) or `tests`; the
hooks read it from `FACTORY_STAGE`, which only the build workflow sets.
`pnpm check:owner-review` lists the `ownerReview` rules a PR matches
(CHK-48 to CHK-55) and writes `reports/owner-review.md` and `.json`; it
fails only when the rules are not valid. Given the PR's author and head
commit, it also reads the PR's reviews and writes whether Owner review
passes (CHK-70, CHK-71); `owner-review.yml` fails while it does not.
`pnpm mutation:targets` prints the changed files to mutate, per package
(CHK-56). `pnpm mutation:floor <package>...` reads each package's Stryker
report, prints the scores as a Markdown table and fails when one is below
the floor (CHK-73). `pnpm merge:decide <pr>` prints what the merge
workflow does with a PR: merge it at its head commit, wait (and why), or
skip it (CHK-66 to CHK-69). `pnpm review:main <pr>` prints the Agent
review a PR into main gets, or nothing (CHK-72). `pnpm factory:digest`
prints the title and body of the weekly digest issue, or nothing when
every PR merged in the last 7 days had an approver (CHK-74).

### Error modes

| Situation              | Result                                   |
| ---------------------- | ---------------------------------------- |
| A check finds problems | The CLI lists them and exits with code 1 |

### Configuration

- `BASE_REF`: branch the PR merges into. Default `origin/main`.
- `GITHUB_HEAD_REF`: branch being checked (set by GitHub on pull
  requests). Default: the current git branch.
- `PR_DRAFT`: `true` when the pull request is a draft (set by CI).
  Default: not a draft.
- `FACTORY_STAGE`: `tests` while the tester agent runs (set by
  `build.yml`). Default: all of "done".
- `DIFF_RANGE`, `PR_BODY`, `PR_LABELS`: what `pnpm check:owner-review`
  compares (default `<BASE_REF>...HEAD`), the PR description, and its
  labels, comma-separated (set by `owner-review.yml`).
- `PR_NUMBER`, `PR_AUTHOR`, `HEAD_SHA`: the PR, who opened it and its
  head commit, for the Owner review verdict (set by `owner-review.yml`).
- Owner review rules come from `factory.json` (`ownerReview`).
- The checks a factory PR needs before it merges come from `factory.json`
  (`merge.checks`), and the mutation floor from `mutation.floor`.
- The reviewer app, whose Agent review counts, comes from `factory.json`
  (`agents.reviewer`).
- Approvers come from `factory.json` (`approvers`).
- The builder app, whose comments carry approval records, comes from
  `factory.json` (`agents.builder`).
- Locked paths come from `factory.json` (`locked.hard` + `locked.light`),
  fill-only paths from `factory.json` (`fill`).
- A red proof is `red/<topic>.json`: the commit whose new tests failed,
  when it was recorded, and how each test failed.

## Examples

### CHK-1: Reads status and live IDs from a spec

- **Input:** a spec with `status: approved`, headings `### SHOP-1: ...`,
  `### ~~SHOP-2: ...~~` and `### SHOP-3: ...`, and `SHOP-9` in body text
- **Expected:** status `approved`, IDs `SHOP-1`, `SHOP-3`, no drafts

### CHK-2: Reads only the IDs that test names start with

- **Input:** `it("SHOP-1: ...")`, `test.only("SHOP-3: ...")`,
  `it.each(...)("SHOP-4: ...")`, a test with no ID, and a plain string
  `"SHOP-5: ..."`
- **Expected:** `SHOP-1`, `SHOP-3`, `SHOP-4`

### CHK-3: Compares approved and tested IDs

- **Input:** approved `A-1`, `A-2`, `B-1`; tested `A-1`, `B-1`, `C-7`
- **Expected:** untested `A-2`; unknown `C-7`

### CHK-4: Only spec/ branches are spec work

- **Input:** `spec/orders`, `impl/orders`, `main`, `feature/spec/x`
- **Expected:** `spec`, `impl`, `impl`, `impl`

### CHK-5: Implementation work may not touch locked paths

- **Input:** impl work changing a source file, a test, a spec and a contract
- **Expected:** the test, the spec and the contract are violations

### CHK-6: Spec work may touch locked paths

- **Input:** spec work changing a spec
- **Expected:** no violations

### CHK-7: Classifies failures

- **Input:** an `AssertionError`, an `Error: NotImplemented`, a missing
  module, a `TypeError`
- **Expected:** `assertion`, `not-implemented`, `other`, `other`

### CHK-8: New tests that fail for the right reason pass the RED check

- **Input:** new IDs `ORD-1`, `ORD-2`, failing with an assertion and with
  NotImplemented
- **Expected:** no problems

### CHK-9: New tests that pass, fail wrongly or never ran are reported

- **Input:** new `ORD-1` passes, new `ORD-2` fails on a missing module,
  new `ORD-3` has no result
- **Expected:** one problem for each, in that order

### CHK-10: Tests for requirements that are not new are ignored

- **Input:** new IDs `ORD-2`; `ORD-1` passes, `ORD-2` fails with an
  assertion
- **Expected:** no problems

### ~~CHK-11: Finds the locking commit~~

Retired: RED is now judged at the commit a red proof names (CHK-23 to
CHK-25), not at the newest commit that changed a test.

### CHK-12: Puts unlocked files back as they were at the proof's commit

- **Input:** changes since the red proof's commit: a source file modified, one
  added, one deleted, a test modified and a module spec modified; locked
  `**/*.test.ts`, `specs/modules/**`
- **Expected:** restore the modified and the deleted source files; remove
  the added one; leave the test and the spec alone
- **Why:** the CLI writes these files for the run and always puts HEAD's
  versions back afterwards.

### CHK-13: Contract and checks tests are not judged by RED

- **Input:** changed files: a contract test, a checks test, a unit test, a
  property test, an integration test and a source file
- **Expected:** judged: the unit and property tests; skipped: the contract
  test and the checks test
- **Why:** contracts are real schemas approved with the spec, so their
  tests pass before any implementation. The checks are tooling, changed
  only on spec branches with human approval, and land with their
  implementation. The CLI prints how many test IDs it skipped.

### CHK-14: Reads requirements marked draft

- **Input:** an approved spec with headings `### SHOP-1: ...`,
  `### SHOP-4: ... [draft]` and `### ~~SHOP-5: ... [draft]~~`
- **Expected:** IDs `SHOP-1`, `SHOP-4`; drafts `SHOP-4`
- **Why:** a requirement can be added to an approved spec without
  reopening the whole file. It stays `[draft]` until a human approves it
  by removing the marker.

### CHK-15: Approved IDs are the unmarked ones of an approved spec

- **Input:** a spec with `SHOP-1` and `SHOP-4 [draft]`, once with
  `status: approved` and once with `status: draft`
- **Expected:** `SHOP-1`; then none
- **Why:** `pnpm check:spec-ids` uses these, so a test for a draft
  requirement is reported as naming no approved requirement.

### CHK-16: Says when fast-check hid why a property failed

- **Input:** new `ORD-4` fails with `Property failed after 1 tests` and no
  `Got error:` line
- **Expected:** one problem, which names `includeErrorInReport`
- **Why:** fast-check 4 keeps the error as `cause`, which the test report
  leaves out. The shared Vitest setup turns `includeErrorInReport` on;
  this hint says what to check when that setup is missing.

### CHK-17: Splits the IDs a test file names into real tests and todos

- **Input:** `it("SHOP-1: ...")`, `it.todo("SHOP-2: ...")`,
  `test.fixme("SHOP-3: ...", () => {})`, `it.each(...)("SHOP-4: ...")`
  and `it.todo("SHOP-4: ...")`, `test.todo("SHOP-5: ...")`, and a plain
  string `"SHOP-6: ..."`
- **Expected:** real `SHOP-1`, `SHOP-4`; todo `SHOP-2`, `SHOP-3`, `SHOP-5`
- **Why:** planning writes a todo for each requirement, so its CI stays
  green. An ID with both a real test and a todo counts as real.

### CHK-18: Reads the full titles of todo tests

- **Input:** a real test, `it.todo("SHOP-2: adds an item")`, and a
  `test.fixme` whose title is on its own line
- **Expected:** `SHOP-2: adds an item`, then the `test.fixme` title

### CHK-19: The IDs to prove are the ones that became real tests

- **Input:** before: real `SHOP-1`, todos `SHOP-2`, `SHOP-3`; after: real
  `SHOP-1`, `SHOP-2`, todo `SHOP-3`; and the same "after" as a new file
- **Expected:** `SHOP-2`; then `SHOP-1`, `SHOP-2`

### CHK-20: Todos may stay only on a draft spec PR

- **Input:** spec and impl work, each as a draft and not
- **Expected:** allowed only for spec work that is a draft
- **Why:** a draft spec PR holds planning that implementation has not
  filled yet. Marking it ready, or any implementation PR, must leave no
  todo, so no requirement is skipped quietly.

### CHK-21: Test files and fakes are fill-only, unless hard locked

- **Input:** changed: a source file, a unit test, a shared fake, a
  contract test, an E2E test and a Playwright config; fill
  `**/*.test.ts`, `**/src/testing/**`, `tests/e2e/src/**`; hard
  `packages/contracts/**`, `tests/e2e/*`
- **Expected:** the unit test, the shared fake and the E2E test

### CHK-22: A fill-only file may only gain lines and lose todos

- **Input:** a test file with a real test, a todo over three lines and a
  `test.fixme`; after: both todos are real tests, an import changed and
  one was added. Then: a line of a real test changed and a test removed;
  then the file deleted.
- **Expected:** no problems; then one problem for each of the two lines;
  then `deleted`
- **Why:** implementation now writes the tests, but only where planning
  left a todo. It may not weaken or remove a test that was already there.

### CHK-23: Each topic keeps its red proof in one place

- **Input:** `impl/orders`, `spec/orders`, `claude/fix-x`
- **Expected:** `red/orders.json`, `red/orders.json`,
  `red/claude-fix-x.json`
- **Why:** the impl branch writes the proof, and the spec branch it merges
  into is checked against the same file.

### CHK-24: Reads a red proof

- **Input:** a proof with a full commit SHA, `recordedAt` and one result;
  then a list, a short commit, no results, a result with no `id`
- **Expected:** the same proof; then a problem for each

### CHK-25: Lists the requirements a proof does not cover

- **Input:** a proof for `ORD-1`, `ORD-2`, `ORD-2`; IDs to prove `ORD-3`,
  `ORD-1`, `ORD-2`, `ORD-0`
- **Expected:** `ORD-0`, `ORD-3`

### CHK-26: Implementation is compared with its spec branch

- **Input:** `impl/orders`, `spec/orders`, `claude/fix-x`, `main`
- **Expected:** `origin/spec/orders`, then `origin/main` for the rest
- **Why:** an impl PR merges into `spec/<topic>`, so its fill-only tests
  are compared with what planning wrote there.

### CHK-27: An implementation edit may not touch a locked path, a proved test or an existing test line

- **Input:** on `impl/orders`: a source file; a module spec; a unit test
  the red proof covers; a unit test where a todo becomes a real test; the
  same test with an existing line changed; a new unit test; and a hard
  locked test under `packages/contracts`
- **Expected:** no problem for the source file, the filled todo and the
  new test; one problem each for the spec, the proved test, the changed
  line and the contract test
- **Why:** the same rules as `pnpm check:locks` and `pnpm check:red`,
  refused before the edit is made instead of after the PR is opened.

### CHK-28: Spec work may edit anything

- **Input:** on `spec/orders`: a module spec, a proved test, a contract
- **Expected:** no problems

### CHK-29: Only the owner approves a spec

- **Input:** a draft spec set to `status: approved`; a spec losing a
  `[draft]` mark; a spec gaining a requirement and a `[draft]` mark
- **Expected:** one problem; one problem; no problems
- **Why:** agents never approve their own work (`AGENTS.md`, "Approval").

### CHK-30: Finds the files a shell command writes

- **Input:** `sed -i 's/a b/c/' specs/x.md`, `echo hi > a.txt 2>&1`,
  `cat a | tee b.txt`, `mv a.ts b.ts && rm -f c.ts`, `git rm d.ts`,
  `cp a.ts dir/`, `perl -pi -e 's/x/y/' e.ts`, `ls > /dev/null`,
  `sed 's/x/y/' f.ts`
- **Expected:** `specs/x.md`; `a.txt`; `b.txt`; `a.ts`, `b.ts`, `c.ts`;
  `d.ts`; `dir/`; `e.ts`; nothing; nothing
- **Why:** a shell edit must not get round the locked paths.

### CHK-31: Refuses commands that skip the hooks or approve for the owner

- **Input:** `git commit --no-verify -m x`, `git commit -nm x`,
  `git push --no-verify`, `LEFTHOOK=0 git commit`, `gh pr merge 3`, `gh pr review 3 --approve`,
  `gh api repos/o/r/pulls/3/merge`; and `git commit -m "no verify"`,
  `gh pr review 3 --comment`, `git push -n` (a dry run)
- **Expected:** a problem for each of the first six; none for the last
  three

### CHK-32: Pull requests have the branch shape

- **Input:** `spec/orders` into `main`, draft and not; `impl/orders` into
  `spec/orders` and into `main`; `claude/x` into `main` and into
  `spec/orders`
- **Expected:** problems for the spec PR that is not a draft, the impl PR
  into `main` and `claude/x` into `main`; no problems for the rest

### CHK-33: The red proof is committed on its own, after the tests and before any code

- **Input:** a commit on `main`; on `impl/orders` with no proof yet: tests
  only, the proof only, the proof with a test, a test with source code;
  then with the proof committed: source code; and on `spec/orders`: source
  code
- **Expected:** problems for `main`, the proof with a test and the code
  before the proof; no problems for the rest

### CHK-34: Each commit after the red proof names the requirements it turns green

- **Input:** on `impl/orders` with the proof committed: `ACC-3, ACC-4:
check the password`, `check the password`, `ACC-3 check`, a merge
  message, the proof's own commit; before the proof: `add tests`; on
  `spec/orders`: `add spec`
- **Expected:** problems for `check the password` and `ACC-3 check` only

### CHK-35: Done runs the checks CI runs on the branch

- **Input:** `spec/orders`, `impl/orders`, `main`
- **Expected:** all three run `check`, `format:check`, `check:spec-ids`
  and `check:todos`; todos allowed (`PR_DRAFT=true`) only on the spec
  branch; `check:locks` on both branches but not `main`; `check:red` on
  `impl/orders` only

### CHK-36: A spec issue is approved when an approver last added the approved label

- **Input:** approvers `owner`; events: none; `approved` added by
  `owner`; added by `bot`; added then removed by `owner`; added and
  removed by `bot`, then added by `owner` (each after an unrelated `spec`
  label)
- **Expected:** not approved, approved, not approved, not approved,
  approved
- **Why:** the owner approves a spec by labelling its issue, so any agent
  can check the approval before it writes tests, and nobody else's label
  counts.

### CHK-37: Agents may not add or remove the approved label

- **Input:** `gh issue edit 4 --add-label approved`, `--add-label
spec,approved`, `gh pr edit 4 --remove-label approved`, `gh api` POST
  of `labels[]=approved`, `gh api` DELETE of `.../labels/approved`; and
  `gh issue edit 4 --add-label spec`, `gh api repos/o/r/issues/4/labels`
- **Expected:** a problem for each of the first five; none for the last two

### CHK-38: A spec may be approved in a PR when it names an approved spec issue

- **Input:** a draft spec set to `status: approved` with `issue: 12`,
  where issue 12 is approved; the same with `issue: 13`, which is not; and
  with no `issue:` line
- **Expected:** no problems; one problem; one problem
- **Why:** the owner approves on the spec issue, so the agent that writes
  the spec PR may mark the spec approved, but only by naming that issue.

### CHK-39: Reads the issues a PR description closes

- **Input:** `Closes #12`; `fixes #3 and resolves #4`; `CLOSED: #7`;
  `Closes owner/repo#9`; `Part of #12`; `closes 12`; `Closes #`;
  `encloses #5`
- **Expected:** `12`; `3`, `4`; `7`; `9`; then nothing for the rest
- **Why:** GitHub closes an issue only through these keywords, and only
  when the PR merges into the default branch.

### CHK-40: The issues to close are the ones changed specs newly name

- **Input:** changed specs: a new spec naming `issue: 15`; a spec gaining
  `issue: 12`; one keeping `issue: 12`; one moving from `issue: 9` to
  `issue: 12`; one deleted that named `issue: 8`; one with no issue
- **Expected:** `12`, `15`
- **Why:** a spec keeps naming the issue that approved it, so a later
  change to that spec must not have to close it again.

### CHK-41: A spec PR's description closes every spec issue it brings in

- **Input:** issues `12`, `15` with a description closing both; the same
  with `Part of #15` instead; no issues and any description
- **Expected:** no problems; one problem (`#15`); no problems
- **Why:** the spec PR is the last to merge into main, so its closing
  lines close the spec issue when the work is done.

### CHK-42: Reads the Spec and Contracts sections of a spec issue

- **Input:** a body with `## Files`, `## Spec`, `## Contracts` and `## Open questions` sections, with `###` headings inside Spec; a body with no Contracts section; a body whose Spec holds a copied spec with its own `# Title`, `## Requirements`, `## SHOP-1: ...` and `## Open questions` headings and a `## Contracts` line inside a code block
- **Expected:** the text under `## Spec` (including its `###` headings) and under `## Contracts`; the Contracts text is empty for the second body; for the third, Spec keeps every copied heading and the code block, and Contracts is the text under the real `## Contracts`. Only the first `## Files`, `## Spec` and `## Contracts` and the last `## Open questions`, outside code, end a section.
- **Why:** a spec copied into the issue keeps its `##` headings; they must not hide its requirements (issue #41).

### CHK-43: Reads each requirement and its text from a spec

- **Input:** spec text with `### SHOP-1: Adds an item [draft]`, its bullets, then `### SHOP-2: Removes an item` and a paragraph with extra spaces and line breaks, then `## Invariants`; spec text with `## SHOP-1: Adds`, a code block holding `# not a heading`, `#### SHOP-2: Removes`, then `# Title`
- **Expected:** `SHOP-1` and `SHOP-2`, each with its heading title and body; the `[draft]` marker removed; runs of whitespace collapsed to one space; text ends at the next heading of any level outside code. Requirement headings may be `##`, `###` or `####`; the code block stays in SHOP-1's text.

### CHK-44: A spec PR's new or changed requirements match its approved issue

- **Input:** issue requirements `SHOP-1`, `SHOP-2`, `SHOP-4`; requirements the PR adds or changes: `SHOP-1` with the same text, `SHOP-2` with different text, `SHOP-3`
- **Expected:** three problems: `SHOP-2` differs from the issue, `SHOP-3` is not in the issue, `SHOP-4` is in the issue but not in the PR
- **Why:** the owner approves the words on the issue, so the spec in the repo must say the same thing.

### CHK-45: Contracts in the issue appear in the PR's contract files

- **Input:** a Contracts section with two code blocks, and changed `packages/contracts` files that contain the first (with different indentation) but not the second; a Contracts section saying `None.` with a changed contract file; `None.` with no changed contract file
- **Expected:** one problem (the second block); one problem (a contract changed that the issue did not approve); no problems

### CHK-46: Reads the issue body hash recorded at approval

- **Input:** comments: one by `tp-tx-builder[bot]` with `approved-body: sha256:aaa…`, a later one by `someone` with `approved-body: sha256:bbb…`, a later one by `tp-tx-builder[bot]` with `approved-body: sha256:ccc…`; and comments with no record
- **Expected:** `ccc…`; nothing for the second set
- **Why:** only the builder app writes the record (`factory.json` "agents"), and only the approval workflow on `main` holds its key.

### CHK-47: The approval holds only while the issue body is unchanged

- **Input:** a body whose sha256 equals the recorded hash; a body edited after the record; no record
- **Expected:** no problems; one problem saying the issue changed after approval and the owner must remove and add the `approved` label again; one problem saying no approval was recorded
- **Why:** an edit after the label would otherwise let a spec drift from what the owner approved.

### CHK-48: Reads the owner review rules from factory.json

- **Input:** `ownerReview` with one rule `{ "name": "database", "paths": ["apps/*/migrations/**"], "patterns": ["\\bcreate\\s+table\\b"] }` and `"size": { "files": 40, "lines": 1500 }`; the same with a rule `data` whose pattern `delete (from` is not a valid regular expression; a factory.json with no `ownerReview`
- **Expected:** one rule with its name, paths and patterns (patterns ignore case, so `CREATE TABLE users` matches) and the size limits; one problem naming rule `data` and its pattern; one problem saying `ownerReview` is missing

### CHK-49: Reads the files and added lines of a diff

- **Input:** a `git diff` with a changed file (a context line, one removed line, two added lines in a hunk starting at new line 10), a new file, a deleted file with two lines, and a renamed file with no content change
- **Expected:** four files: the changed file with its added lines at lines 11 and 12 (without the `+`), 2 added and 1 removed; the new file with its one line; the deleted file by its old path, 0 added and 2 removed; the renamed file by its new path with nothing added or removed

### CHK-50: A rule matches a changed file by path

- **Input:** rule `database` with paths `apps/*/migrations/**`; changed files `apps/api/migrations/0001_users.sql` and `apps/api/src/app.ts`
- **Expected:** one match: `database` on `apps/api/migrations/0001_users.sql`
- **Why:** a rule matches when one of its paths covers a changed file, or one of its patterns is in an added line.

### CHK-51: A rule matches an added line by pattern, never a removed one

- **Input:** rule `data` with pattern `\bdelete\s+from\b`; a file that adds `DELETE FROM users;` at line 12; a file that only removes a line
- **Expected:** one match: `data` on the first file, line 12, with the line's text trimmed

### CHK-52: Large changes match the size rule

- **Input:** limits 40 files and 1,500 lines; 41 files; 40 files with 1,500 added and removed lines in all; 10 files with 1,501 lines
- **Expected:** a `size` match saying `41 files (more than 40)`; no match; a `size` match saying `1501 lines (more than 1500)`

### CHK-53: Reads the issues a PR description names

- **Input:** `Closes #12`, `Part of #15, see #20`; a description naming no issue
- **Expected:** `12` and `15` (a plain `#20` does not count); nothing

### CHK-54: The owner-review label on the PR or its issue always matches

- **Input:** PR labels `spec` with issue `12` labelled `owner-review`; PR labels `owner-review` and no issues; PR labels `spec` with issue `12` labelled `approved`
- **Expected:** a `label` match naming `#12`; a `label` match naming this PR; no match
- **Why:** the owner, or the reviewer agent, can ask for an owner review on any PR. Agents may add the label but never remove it.

### CHK-55: The owner review comment lists each match

- **Input:** matches `database` on a file, `data` on a file at line 12, `size`, and twelve `infra` matches; no matches
- **Expected:** a comment that starts with `<!-- owner-review -->`, says 4 rules matched, lists each rule with its files (`file:line` and the line for a pattern), at most ten per rule then `and 2 more`, and says the check fails until an approver approves the PR's latest commit; for no matches, `No owner review rule matched.`

### CHK-56: Mutation runs only on changed files the package mutates

- **Input:** `packages/checks` mutating `src/**/*.ts`, `!src/**/*.test.ts`, `!src/cli/**`, and `apps/web` mutating `src/client.ts`; changed `packages/checks/src/owner-review.ts`, its test, `packages/checks/src/cli/owner-review.ts` and `apps/api/src/app.ts`
- **Expected:** `packages/checks` with `src/owner-review.ts` only; nothing for `apps/web`

### CHK-57: The tests stage of done runs typecheck and lint instead of check

- **Input:** `impl/orders` in the `tests` stage; `impl/orders` with no stage
- **Expected:** `typecheck`, `lint`, `format:check`, `check:spec-ids`, `check:todos`, `check:locks`, `check:red`; the steps CHK-35 gives
- **Why:** the tester agent stops once the red proof is committed, when the new tests fail on purpose. The build workflow sets the stage (`FACTORY_STAGE=tests`); only the agent's Stop hook reads it.

### CHK-58: Commands may not set the done stage

- **Input:** `FACTORY_STAGE=tests git push`; `export FACTORY_STAGE=tests`; `git push`
- **Expected:** one problem each for the first two; none for the third
- **Why:** an agent could otherwise skip the tests in its own pre-push hook.

### CHK-59: A spec issue in the template's shape has no problems

- **Input:** a body with `## Files`, `## Spec` holding `### SHOP-1: ...`, `## Contracts` saying `None.` and `## Open questions`; the same with a copied spec using `# Shop`, `## Requirements`, `## SHOP-1: ...` and `#### SHOP-2: ...`, and Contracts saying `None. Nothing changes.`
- **Expected:** no problems for either

### CHK-60: Each missing template section is a problem

- **Input:** a body with only `## Spec` and `## Contracts`
- **Expected:** two problems, naming `## Files` and `## Open questions`

### CHK-61: A Spec section with no requirement heading is a problem

- **Input:** a Spec section of prose only; a Spec section whose only `### SHOP-1: ...` is inside a code block
- **Expected:** one problem each: the Spec section has no requirements
- **Why:** planning would write a spec PR the issue approves nothing of, and `pnpm check:spec-matches-issue` would fail it.

### CHK-62: A requirement written twice or not as a heading is a problem

- **Input:** a Spec section with `### SHOP-1: Adds` twice, `**SHOP-2: Removes**`, `- **SHOP-3:** Counts`, `# SHOP-4: Empties`, and prose that mentions `SHOP-1`
- **Expected:** four problems: `SHOP-1` is written twice, and `SHOP-2`, `SHOP-3` and `SHOP-4` look like requirements but are not read as one; the prose is fine

### CHK-63: Contracts says None or holds code blocks

- **Input:** a Contracts section with a code block; an empty one; one with only an HTML comment; one with prose and no code block
- **Expected:** no problems; one problem (empty); one problem (empty); one problem (no code block)
- **Why:** only code blocks are compared with the spec PR's contract files (CHK-45), so contract prose approves nothing.

### CHK-64: A code block left open is a problem

- **Input:** a body in the template's shape followed by a ` ``` ` line with no closing line
- **Expected:** a problem saying the code block is never closed

### CHK-65: The lint comment lists the problems, or says the issue is ready

- **Input:** problems `one` and `two`; no problems
- **Expected:** both start with the `<!-- spec-issue-lint -->` marker; the first lists `- one` and `- two` and says to remove and add `approved` again if it is there; the second says the issue is ready for the owner to approve
- **Why:** the workflow edits its one marked comment instead of adding a new one on every edit.

### CHK-66: Tells a factory PR from any other

- **Input:** builder `tp-tx-builder[bot]`; `impl/orders` into `spec/orders` by the builder; `spec/orders` into `main` by the builder; `impl/orders` into `spec/cart` by the builder; `spec/orders` into `main` by `topeomot2`; `claude/fix` into `main` by the builder
- **Expected:** `impl`; `spec`; not a factory PR because `impl/orders` must go into `spec/orders`; not a factory PR because the builder did not open it; not a factory PR because `claude/fix` is not a factory branch
- **Why:** the merge workflow merges only the builder's PRs of the shape the build makes. The owner merges every other PR by hand.

### CHK-67: A factory PR merges when every required check passed on its head commit

- **Input:** required checks `Check` and `Agent review`; a ready impl PR `impl/orders` into `spec/orders` at commit `abc`, with both checks successful at `abc`
- **Expected:** merge commit `abc` into `spec/orders`
- **Why:** the merge names the commit the checks passed on, so GitHub refuses it if anything was pushed after the review.

### CHK-68: A factory PR waits while a required check has not passed

- **Input:** the same PR with `Check` successful at `abc` and `Agent review` in four ways: not reported; in progress; completed with `failure`; successful only at an older commit `old`
- **Expected:** wait, with one reason each: `Agent review has not reported`; `Agent review is still running`; `Agent review failed (failure)`; `Agent review has not reported`
- **Why:** when two runs of a check report on the same commit, the later one counts.

### CHK-69: A draft or needs-human factory PR does not merge

- **Input:** a draft spec PR whose required checks all passed; an impl PR labelled `needs-human` whose required checks all passed
- **Expected:** skipped, because it is a draft; skipped, because it is labelled `needs-human`

### CHK-70: An approver's approval counts only on the PR's head commit

- **Input:** approvers `topeomot2`, head commit `abc`, and these reviews in the order given: `topeomot2` approves at `abc`; `topeomot2` approves at `old`; `someone` approves at `abc`; `topeomot2` approves at `abc` then requests changes at `abc`; `topeomot2` approves at `abc` then comments at `abc`
- **Expected:** approved; not approved; not approved; not approved; approved
- **Why:** a comment does not change an approver's decision, but a later request for changes does, and a push after the approval needs a new one.

### CHK-71: Owner review passes only when nothing matched, an approver approved, or the owner opened the PR

- **Input:** approvers `topeomot2`; no match on a PR the builder opened; a match on a builder PR an approver approved at its head; a match on a PR `topeomot2` opened; a match on a builder PR nobody approved
- **Expected:** pass; pass; pass; fail, waiting for an approver (`topeomot2`) to approve the latest commit
- **Why:** the merge workflow merges only the builder's PRs, so a PR the owner opened still merges only when the owner merges it.

### CHK-72: Agent review on a PR into main carries over, or comes from the owner

- **Input:** approvers `topeomot2`; a spec PR whose head tree is `t1`, with impl PR #50 merged into it after a successful Agent review on a commit with tree `t1`; the same spec PR with head tree `t2`; a PR `topeomot2` opened; a PR `someone` opened that `topeomot2` approved at its head; a PR `someone` opened with no approval
- **Expected:** pass, carried over from #50; nothing; pass, opened by the owner; pass, approved by the owner; nothing
- **Why:** a spec branch whose tree equals the reviewed impl commit holds exactly the reviewed code. Anything else needs a new review, so no check is posted and the PR waits.

### CHK-73: The mutation score counts only covered mutants, against a floor

- **Input:** floor 70; a Stryker report with 6 `Killed`, 1 `Timeout`, 4 `Survived`, 5 `NoCoverage` and 1 `CompileError` mutants in `packages/checks`; one with 7 `Killed` and 3 `Survived`; one with only `NoCoverage` mutants
- **Expected:** a score of 63.6% and a problem saying `packages/checks` killed 63.6% of covered mutants, below the 70% floor; a score of 70% and no problem; no score and no problem
- **Why:** Stryker runs only unit and property tests, so code that only integration or E2E tests cover has `NoCoverage` mutants, which say nothing about the tests that do run.

### CHK-74: The weekly digest lists PRs merged without an approver

- **Input:** approvers `topeomot2`; PRs merged this week: #60 merged by `tp-tx-builder[bot]` with no approval; #61 merged by `topeomot2`; #62 merged by `tp-tx-builder[bot]` after `topeomot2` approved it; the same week with only #61
- **Expected:** a body that lists only #60, with its title, link and who merged it, and says 1 of 3 merged PRs had no approver; nothing for the second week, so no issue is opened

## Invariants

- None yet.

## Safeguards

- Only `approval.yml` on `main` posts the record: this depends on GitHub
  settings (CODEOWNERS on `.github/`, and the builder app having no
  Workflows permission), which a unit test cannot check. Review checks it
  by hand.
- The review, build and owner review workflows run their scripts from
  `main`, never from the PR's branch, and the reviewer model gets no
  GitHub token. A unit test cannot check workflow settings; review checks
  them by hand.
- `spec-lint.yml` runs from `main` (issue events always do), reads the
  issue body through the API rather than from the event into a shell
  command, and only comments: it never adds or removes a label. A unit
  test cannot check workflow settings; review checks them by hand.
- `merge.yml` uses no model: it runs `pnpm merge:decide` from `main` and
  merges through the REST merge endpoint with the head commit the checks
  passed on, so a push after the review makes GitHub refuse the merge. It
  never retries a refused merge. The `Agent review` check counts only when
  the reviewer app sets it, which the `main: checks` ruleset enforces. A
  unit test cannot check workflow or ruleset settings; review checks them
  by hand.

## Open questions

- None.
