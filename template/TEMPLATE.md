# The project template

What `@tx-factory/create` copies into a new project. This file itself is
not copied.

## Placeholders

The CLI replaces these in every file it copies:

| Placeholder          | Becomes                                                                      |
| -------------------- | ---------------------------------------------------------------------------- |
| `{{name}}`           | the project's npm-safe name                                                  |
| `{{owner}}`          | the GitHub login of the owner (the first approver)                           |
| `{{builderSlug}}`    | the builder GitHub App's slug                                                |
| `{{factoryVersion}}` | the `@tx-factory/*` version, also the tag the shared workflows are pinned to |

`gitignore` is copied as `.gitignore` (npm drops files named `.gitignore`
from published packages).

## Generated, not copied

The CLI writes `README.md`, `LICENSE` and `.nvmrc` (the Node version that
ran the CLI).

## Where these files came from

Copied from project-tx-ind, with its own app and packages and the
hard-coded app names taken out. `factory.json` starts with no apps and no
services, and the `auth` owner-review rule starts with its patterns only: a
new project has no auth files yet.

## The first commit

The CLI makes the first commit on `main` with `LEFTHOOK=0`. Every file in
it is new and most are locked, and `main` is not a `spec/` branch, so the
commit hook would refuse it. It is the only commit made that way; after it,
work goes through branches and pull requests, and the rulesets are created.

## The first app

A new project has no app, and the factory cannot add one: an app's
`package.json` is open to it, but its `tsconfig.json`, `eslint.config.js`
and `vitest.config.ts`, and its entry in `factory.json`, are locked for
every role. The owner adds each app on a `spec/<topic>` branch (by hand or
with an agent), and approves features after that.

Placeholders are only the four names above, written `{{name}}`. GitHub
expressions in the workflows (`${{ ... }}`) are left alone.
