# @tx-factory/create

Starts a new tx-factory project:

```sh
npm create @tx-factory@next
```

It asks for a project name, where on GitHub, visibility and an optional
first feature, then:

1. writes the project from the template, runs `pnpm install` and
   `pnpm check`;
2. creates the GitHub repo;
3. creates your builder and reviewer GitHub Apps from prefilled manifest
   pages (you click **Create GitHub App** on each) and stores their IDs
   and private keys as repo secrets;
4. opens each app's install page (you click **Install**) and waits;
5. makes the first commit and pushes `main`;
6. asks for a Claude Code token and an OpenAI API key and stores them as
   secrets;
7. creates the labels and the three rulesets (skipped on a private repo
   on GitHub Free, where they are not enforced);
8. files the first spec issue, runs the factory smoke test, and sets
   `FACTORY_ENABLED=true` once it passes.

It uses your `gh` login (scopes `repo` and `workflow`) and needs Node 22.22+, 24.11+ or 26+,
pnpm and git. `--dry-run` stops after step 1 and touches nothing on
GitHub. `--skip-scope-check` skips the check that gh has the `repo` and `workflow`
scopes, for tokens whose scopes it cannot read.
