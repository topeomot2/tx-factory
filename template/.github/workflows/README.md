# Workflows in a factory project

Two kinds of file live here.

**Local checks: `ci.yml`, `owner-review.yml`, `mutation.yml`.** These run
the required checks (`Check`, `Locks`, `Integration tests`, `E2E tests`,
`Owner review`, `Stryker (changed files)`). They stay full copies in the
project because a check from a reusable workflow is renamed to
`<caller job> / <job>`, which would change every name the `main: checks`
ruleset and `factory.json` `merge.checks` list. Their logic is in
`@tx-factory/checks` anyway, run through the project's `pnpm` scripts.

**Callers: `approval.yml`, `build.yml`, `review.yml`, `merge.yml`,
`spec-lint.yml`, `digest.yml`, `owner-review-recheck.yml`,
`factory-smoke.yml`.** Each keeps its triggers and concurrency and calls
the shared workflow of the same name in tx-factory, pinned to a release
tag. To change one for this project only, add steps around the call, or
point `uses:` at your own copy. `Agent review` is posted through the API,
so its name does not change.

The callers pass every secret (`secrets: inherit`): `FACTORY_BUILDER_APP_ID`,
`FACTORY_BUILDER_PRIVATE_KEY`, `FACTORY_REVIEWER_APP_ID`,
`FACTORY_REVIEWER_PRIVATE_KEY`, `CLAUDE_CODE_OAUTH_TOKEN` and
`OPENAI_API_KEY`.
