# @tx-factory/create

Starts a new tx-factory project:

```sh
npm create @tx-factory@next
```

It asks for a project name, where on GitHub, visibility, an optional first
feature, and the Fly.io organization and region, then:

1. writes the project from the template, runs `pnpm install` and
   `pnpm check`;
2. creates the GitHub repo;
3. creates your builder GitHub App, which the factory acts as, from a
   prefilled page (you click **Create GitHub App**, then **Install**);
4. makes the first commit and pushes `main`;
5. asks for an Anthropic API key and an OpenAI API key, and deploys the
   project's [broker](../broker/README.md) as a Fly app that holds them and
   the app's key;
6. creates the labels and the three rulesets (skipped on a private repo
   on GitHub Free, where they are not enforced);
7. creates the project's [box](../orchestrator/sprite/README.md), a Fly.io
   Sprite, installs the factory on it, runs one poll as a smoke test, and
   switches it on;
8. files the first spec issue.

The factory then picks up issues labelled `approved` and opens pull requests
for you to merge (autonomy `review`). A new project has no app yet: add it on
a `spec/<topic>` branch first, because an app's config files are locked for
the factory.

## What you need

- Node 22.22+, 24.11+ or 26+, pnpm, git, and `gh` signed in with the scopes
  `repo` and `workflow`.
- `fly` signed in to a Fly.io account with billing. The broker runs all the
  time on the smallest machine; the box wakes every 5 minutes to poll, and
  while it works. Set a limit with `fly sprites spend-limit`.
- An Anthropic API key (a Claude Code token does not work) and an OpenAI
  API key. Both are billed per use.

Keys go straight to the broker's Fly secrets. They are never written to
disk, to the repo or to the box.

## Options

- `--dry-run` stops after step 1 and touches nothing on GitHub or Fly.io.
- `--skip-scope-check` skips the check of gh's scopes, for tokens whose
  scopes it cannot read.
- `--factory-version <version>` pins other `@tx-factory/*` versions.
