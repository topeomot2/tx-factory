# Workflows in a factory project

The factory itself runs on the project's box, not here
(`docs/rules/automation.md`). Two kinds of file live in this folder.

**Local checks: `ci.yml`, `owner-review.yml`, `mutation.yml`.** These run
the required checks (`Check`, `Locks`, `Integration tests`, `E2E tests`,
`Owner review`, `Stryker (changed files)`). They stay full copies in the
project because a check from a reusable workflow is renamed to
`<caller job> / <job>`, which would change every name the `main: checks`
ruleset and the broker's `REQUIRED_CHECKS` list. Their logic is in
`@tx-factory/checks` anyway, run through the project's `pnpm` scripts.

**Callers: `spec-lint.yml`, `digest.yml`, `owner-review-recheck.yml`.**
Each keeps its triggers and concurrency and calls the shared workflow of
the same name in tx-factory, pinned to a release tag. To change one for
this project only, add steps around the call, or point `uses:` at your own
copy.

None of them needs a repo secret.
