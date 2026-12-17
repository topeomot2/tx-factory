# tx-factory

The shared parts of the Project TX software factory: the checks, shared
config, reusable GitHub workflows, skills and the `create-tx-factory` CLI
that starts a new project from them.

Work in progress. [project-tx-ind](https://github.com/topeomot2/project-tx-ind)
is the first project built on it.

## Layout

| Folder                    | Package                | What it is                                                                                                         |
| ------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `packages/checks`         | `@tx-factory/checks`   | The factory's rules as scripts: locks, red proof, spec IDs, spec lint, owner review, merge decision, hooks, digest |
| `packages/config`         | `@tx-factory/config`   | Shared tsconfig, ESLint, Prettier, Vitest and Stryker settings                                                     |
| `packages/services`       | `@tx-factory/services` | Starts a project's compose services for integration tests                                                          |
| `specs/modules/checks.md` |                        | The spec the checks are tested against                                                                             |

Still to come: the reusable workflows, the project template (skills,
`AGENTS.md`, rules docs, spec templates) and the CLI.

## Working on it

Node 26 and pnpm (through corepack):

```sh
pnpm install
pnpm check          # typecheck, lint and unit tests
pnpm format:check
```

MIT licensed.
