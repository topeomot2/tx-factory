# tx-factory

The shared parts of the Project TX software factory: the checks, shared
config, reusable GitHub workflows, skills and the `@tx-factory/create` CLI
that starts a new project from them.

Work in progress. [project-tx-ind](https://github.com/topeomot2/project-tx-ind)
is the first project built on it.

## Layout

| Folder                    | Package                    | What it is                                                                                                                                     |
| ------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/checks`         | `@tx-factory/checks`       | The factory's rules as scripts: locks, red proof, spec IDs, spec lint, owner review, merge decision, hooks, digest                             |
| `packages/config`         | `@tx-factory/config`       | Shared tsconfig, ESLint, Prettier, Vitest and Stryker settings                                                                                 |
| `packages/services`       | `@tx-factory/services`     | Starts a project's compose services for integration tests                                                                                      |
| `packages/orchestrator`   | `@tx-factory/orchestrator` | v2: takes an approved issue to a reviewed pull request on the project's Fly.io Sprite, with its role skills and the scripts that build the box |
| `packages/broker`         | `@tx-factory/broker`       | v2: holds the project's GitHub App and model keys, outside the box                                                                             |
| `packages/create`         | `@tx-factory/create`       | The CLI that starts a new project: `npm create @tx-factory@next`                                                                               |
| `template/`               |                            | What the CLI copies into a new project (see `template/TEMPLATE.md`)                                                                            |
| `specs/modules/checks.md` |                            | The spec the checks are tested against                                                                                                         |

Factory v2 runs on a project's own box instead of in GitHub Actions. Its two
packages are here, but `checks`, `template/` and the CLI are still v1, so new
projects do not use them yet.

## Using the packages

Each package is published to npm as JavaScript (`pnpm build` writes it to
`dist/`); inside this repo the TypeScript source runs directly. The checks
run through one command, from a project's root:

```sh
pnpm add -D @tx-factory/checks @tx-factory/config
pnpm exec tx-checks locks
pnpm exec tx-checks hooks/check-msg .git/COMMIT_EDITMSG
```

`@tx-factory/services` looks for `compose.yaml` in the current folder or
above it.

## Releasing

Set the same version in every `packages/*/package.json`, merge, then push
a tag such as `v0.1.0`. The Release workflow checks that the tag matches,
runs the checks and publishes all packages. A prerelease version and tag
such as `v0.1.0-next.0` publishes under npm's `next` tag, so it is only
installed when asked for by version or `@next`. It needs an `NPM_TOKEN` repo
secret that can publish to the `@tx-factory` npm scope. Every package must
stay inside that scope, because a scope-limited token cannot create an
unscoped package (that is why the CLI is `@tx-factory/create`).

## Workflows

The factory's agent workflows (approval, build, review, merge, spec lint,
digest, owner-review recheck, smoke test) are reusable workflows in
`.github/workflows/`. A project calls them from short files in its own
`.github/workflows/`; `template/.github/workflows/` holds those callers and
the three check workflows that stay local (its README says why). The
callers pin the release tag, e.g. `@v0.1.0-next.1`, the same tag that publishes
the npm packages.

## Working on it

Node 22.22+, 24.11+ or 26+ (`.nvmrc` pins the version used here) and pnpm
(through corepack):

```sh
pnpm install
pnpm check          # typecheck, lint and unit tests
pnpm format:check
```

MIT licensed.
