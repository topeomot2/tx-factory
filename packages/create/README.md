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

## Using a box and broker you already have

At "Broker and box", choose **Use ones I already have** and give the names of
the broker's Fly app and the Sprite. They serve one project at a time, so the
CLI moves them to the new one:

- it takes a checkpoint of the box, stops the old project's factory, and
  moves its checkout and task list to `~/parked/<owner>--<name>` on the box;
- it deploys the broker again for the new repo. The model keys and the GitHub
  App stay, so you only give that app access to the new repo.

Nothing of the old project is deleted, and its repo is not changed. Both repos
must belong to the same GitHub account. To go back to the old project, restore
the checkpoint and deploy the broker again with its `GITHUB_REPO`; the CLI
prints both at the end. A checkpoint brings back the whole box, so take one
first if the new project has work you want to keep.

## Connecting a repo you already have

```sh
npm create @tx-factory@next -- --connect <owner>/<name>
```

This points a broker and box you already have at a repo that is on factory v2.
Use it after an [upgrade from v1](UPGRADING.md), or to move the box back to a
project it served before. It makes no commit in the repo. It:

1. stops unless the repo's `main` is on v2 and its `agents.builder` is the
   GitHub App the broker acts as;
2. lists the open issues labelled `approved`, which the factory will start on;
3. opens the page where you give the app access to the repo;
4. adds the labels and rulesets that are missing, and takes v1's
   `Agent review` out of the required checks;
5. moves the box and broker over as described above, runs the smoke test, and
   switches the factory on.

The broker and box run the version of `@tx-factory/checks` that the repo's
`package.json` names.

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
