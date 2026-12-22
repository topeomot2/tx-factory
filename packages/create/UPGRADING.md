# Moving a project from factory v1 to v2

v1 (`0.1.0`) ran its agents in GitHub Actions. v2 (`0.2.0`) runs them on a box,
and a broker holds the keys. Your code, specs, tests and history stay as they
are. The factory's own files change.

## 1. Upgrade the repo

Finish or close v1's open pull requests first: v2 does not carry on with them.
Then work on a branch named `spec/<topic>`, because these files are locked.

1. Write a v2 project next to yours to copy from. This makes nothing on GitHub:

   ```sh
   npm create @tx-factory@next -- --dry-run
   ```

2. Delete what v2 does not use:
   - `.github/workflows/`: `approval.yml`, `build.yml`, `factory-smoke.yml`,
     `merge.yml`, `review.yml`
   - `.agents/skills/`: `implement`, `review`, `write-specs`
   - `red/`
   - `LICENSES/anthropic-*.txt`, which covered those skills
3. Copy the rest of `.github/`, `.agents/`, `docs/`, `AGENTS.md`,
   `LICENSES/README.md`, `lefthook.yml`, `turbo.json` and `specs/README.md`
   from the new project. Keep what you added yourself, such as a deploy
   workflow.
4. In `factory.json`:
   - keep your `approvers`, `apps`, `services` and `ownerReview`;
   - set `agents.builder` to `<app slug>[bot]`, the GitHub App your broker
     acts as, and delete `agents.reviewer`;
   - replace `locked.hard` and `locked.light` with the new project's
     `locked.planner` and `locked.implementer`;
   - delete `fill`, `merge` and `review.maxReworks`;
   - add the new project's `orchestrator`.
5. In the root `package.json`, take the new project's `scripts`. Set every
   `@tx-factory/*` package, in every `package.json`, to the same exact version.
6. Run `pnpm install`, `pnpm format:check`, `pnpm check` and `pnpm test:e2e`.
7. Open the pull request. `main` still requires v1's **Agent review**, and v1
   still runs from `main`, so its review comes as usual. Merge it.

From the merge until step 2 is done, no factory works on the repo.

## 2. Connect the box

```sh
npm create @tx-factory@next -- --connect <owner>/<name>
```

It also takes **Agent review** out of the required checks. Without that, v2's
pull requests can never merge. See the [README](README.md) for what it does to
a box that serves another project.

## 3. Clean up

When v2 has merged its first pull request, delete what only v1 used:

- the repo secrets and variables `FACTORY_*`, `CLAUDE_CODE_OAUTH_TOKEN` and
  `OPENAI_API_KEY`;
- v1's builder and reviewer GitHub Apps.
