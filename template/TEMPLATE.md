# The project template

What `@tx-factory/create` copies into a new project. This file itself is
not copied.

## Placeholders

The CLI replaces these in every file it copies:

| Placeholder          | Becomes                                            |
| -------------------- | -------------------------------------------------- |
| `{{name}}`           | the project's npm-safe name                        |
| `{{owner}}`          | the GitHub login of the owner (the first approver) |
| `{{builderSlug}}`    | the builder GitHub App's slug                      |
| `{{reviewerSlug}}`   | the reviewer GitHub App's slug                     |
| `{{factoryVersion}}` | the `@tx-factory/*` version, e.g. `0.1.0-next.4`   |

`gitignore` is copied as `.gitignore` (npm drops files named `.gitignore`
from published packages).

## Generated, not copied

The CLI writes these from the answers to its questions: `README.md`,
`LICENSE`, `.nvmrc` (the Node version that ran the CLI), `compose.yaml`, the apps and their `factory.json` entries
(`apps`, `services`, the `merge.checks` that exist), and the starter
contracts in `packages/contracts`.

## Where these files came from

Copied from project-tx-ind, with its own app (accounts, Postgres, Mailpit)
and the hard-coded app names taken out. `factory.json` starts with no
apps and no services, and the `auth` owner-review rule starts with its
patterns only: a new project has no auth files yet.

## The first commit

The CLI makes the first commit on `main` with `LEFTHOOK=0`. Every file in
it is new and most are locked, and `main` is neither a `spec/` nor an
`impl/` branch, so the commit hook would refuse it. It is the only commit
made that way; after it, work goes through `spec/<topic>` branches and
pull requests, and the rulesets are created.

Placeholders are only the five names above, written `{{name}}`. GitHub
expressions in the workflows (`${{ ... }}`) are left alone.
