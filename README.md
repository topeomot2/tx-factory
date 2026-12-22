# tx-factory

A TypeScript software factory. You describe a feature in a GitHub issue and approve it. AI agents plan it, write the tests and code, and review the work, then open a pull request for you to merge.

It has the following:

- **A project starter:** one command creates a TypeScript monorepo on GitHub with the factory set up and running.
- **Four agents:** a planner, a critic, an implementer and a reviewer. Claude models plan and write the code, and an OpenAI model checks their work.
- **Specs and tests first:** every requirement has an ID, and a test that names it.
- **Checks:** types, lint, unit, integration, E2E and mutation tests, plus locked files that agents cannot change.
- **Its own machine:** the agents run on a Fly.io box, separate from your computer.
- **A key broker:** a small Fly.io app that holds your API keys, so the agents never see them.
- **Limits:** each attempt at a feature has a time and spending limit.

tx-factory is a prerelease, so expect changes between versions.

## Requirements

| You need                                                           | What it is for                                                    |
| ------------------------------------------------------------------ | ----------------------------------------------------------------- |
| Node 22.22+, 24.11+ or 26+                                         | Runs the installer and your project                               |
| pnpm and git                                                       | Install packages and make the first commit                        |
| GitHub CLI (`gh`), signed in with the `repo` and `workflow` scopes | Creates the repo, labels and rules                                |
| Fly.io CLI (`fly`), signed in to an account with billing           | Creates the box and the key broker                                |
| Anthropic API key                                                  | The planner and implementer. A Claude Code token does not work    |
| OpenAI API key                                                     | The critic and reviewer                                           |
| Docker                                                             | Integration and E2E tests on your computer. Not needed to install |

To create the project in a GitHub organization, you must be an owner of it.

Fly.io, Anthropic and OpenAI all charge for what you use.

## Installation

```sh
npm create @tx-factory@next
```

The command asks for a project name, a GitHub account, public or private, a first feature, and a Fly.io organization and region. It then creates the repo, a GitHub App for the factory, the broker and the box. You confirm the GitHub App in your browser and paste in the two API keys.

To see the project files without creating anything on GitHub or Fly.io:

```sh
npm create @tx-factory@next -- --dry-run
```

On GitHub Free, private repos work, but GitHub does not enforce the rules that protect `main`.

## Usage

### Add an app

A new project has no app in it. Add your first one, such as an API or a website, on a `spec/<topic>` branch and merge it. You do this yourself because the factory cannot change an app's config files.

### Build a feature

1. Open an issue with the **Spec** template and describe what the feature must do.
2. Fix anything the Spec lint comment points out.
3. Add the `approved` label. The factory picks the issue up within 5 minutes.
4. Review the pull request and merge it.

### Control the factory

Add these labels to an issue:

| Label                  | What it does                                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------------------------------- |
| `approved`             | Starts the work                                                                                               |
| `autonomy:ask`         | Stops after the plan and waits for you                                                                        |
| `autonomy:review`      | Opens a pull request for you to merge (the default)                                                           |
| `autonomy:full`        | Merges the pull request when all checks pass, unless it needs your review. Also needs `autonomy:confirm-full` |
| `time:4h`, `budget:40` | Changes the limits for each attempt. The defaults are 2 hours and $25                                         |
| `resume`               | Approves the plan, or tries again after the factory stops                                                     |
| `stop`                 | Stops the work for good                                                                                       |

The factory adds `factory:working` to an issue while it works on it. If it gets stuck, it adds `needs-human` and explains why on the issue. Reply there, then add `resume`.

### Change the settings

Settings are in `factory.json` at the root of your project. They include who can approve work, the models, the limits, the locked files and which changes always need your review.

### Move a project from version 0.1

[Upgrade the repo](packages/create/UPGRADING.md), then connect it to a box and broker you already have:

```sh
npm create @tx-factory@next -- --connect <owner>/<name>
```

### Work on the code yourself

```sh
pnpm install
pnpm dev                # run the apps
pnpm check              # types, lint and unit tests
pnpm test:integration   # needs Docker
pnpm test:e2e           # needs Docker
```

`AGENTS.md` in your project explains its layout and rules.

## Packages

| Package                                             | What it does                                                     |
| --------------------------------------------------- | ---------------------------------------------------------------- |
| [`@tx-factory/create`](packages/create)             | Creates a new project                                            |
| [`@tx-factory/orchestrator`](packages/orchestrator) | Runs the agents, from approved issue to pull request             |
| [`@tx-factory/broker`](packages/broker)             | Holds the keys and controls what the factory can do on GitHub    |
| [`@tx-factory/checks`](packages/checks)             | The factory's rules, run with `tx-checks`                        |
| [`@tx-factory/config`](packages/config)             | Shared TypeScript, ESLint, Prettier, Vitest and Stryker settings |
| [`@tx-factory/services`](packages/services)         | Starts databases and other services for tests                    |

## Contributing

```sh
pnpm install
pnpm check
pnpm format:check
```

The files a new project starts with are in [`template/`](template).

To release, set the same version in every `packages/*/package.json` and merge. Then push a matching tag, such as `v0.2.0-next.0`, and GitHub Actions publishes the packages to npm.

## License

MIT

## Projects that use tx-factory

| Project                              | Code                                                                  |
| ------------------------------------ | --------------------------------------------------------------------- |
| [topeomot.com](https://topeomot.com) | [topeomot2/personal-site](https://github.com/topeomot2/personal-site) |
