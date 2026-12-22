# Factory box

Builds the Fly.io Sprite one project's factory runs on. The scripts ship with
`@tx-factory/orchestrator`.

| Script               | Runs on      | Does                                                                                                                                             |
| -------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `bootstrap.sh`       | the Sprite   | Installs Docker, Node, pnpm and the orchestrator, clones the project, and gets the browser and images its tests use, if any. Safe to run again.  |
| `scrub.sh --yes`     | the Sprite   | Deletes credentials, git identity, task state, worktrees, containers, logs. No undo.                                                             |
| `check-clean.sh`     | the Sprite   | Fails if any of that is left. Changes nothing, and never prints a value.                                                                         |
| `set-aside.sh`       | the Sprite   | Moves a box to another project: stops the factory and parks the old project's checkout and task state in `~/parked`. Before `connect-broker.sh`. |
| `connect-broker.sh`  | the Sprite   | Stores the broker's address and tokens. Before `bootstrap.sh`, so it clones through the broker.                                                  |
| `install-factory.sh` | the Sprite   | Installs the orchestrator's systemd units (below).                                                                                               |
| `golden.sh`          | your machine | All of it on an existing Sprite: bootstrap, `pnpm check` and `pnpm test:integration`, scrub, check, then the checkpoint.                         |

```sh
sprite/golden.sh <sprite> <repo url>                # make a golden checkpoint
fly sprites checkpoint list --sprite <sprite>       # find its version
fly sprites restore --sprite <sprite> <version>     # go back to it
fly sprites fork <sprite> --checkpoint <version>    # or copy it to a new one
```

Run `golden.sh` again after a change to `.nvmrc`, `packageManager`,
`compose.yaml` or the Playwright version. No version is written in these
scripts: they read them from the project. The orchestrator's version is the
project's version of `@tx-factory/checks`; the packages are released together.

## Run the orchestrator on it

`npm create @tx-factory@next` does all of this for a new project. By hand:

`factory.service` runs the queued tasks and exits when none is left.
`factory-poll.service` reads the issues' labels and starts it. What they do is
in [the orchestrator's README](../README.md).

```sh
# The tokens go in on standard input, from a file with the two BROKER_* lines.
fly sprites exec --sprite <sprite> --no-port-forward \
  --file sprite/connect-broker.sh:/tmp/connect-broker.sh -- \
  bash /tmp/connect-broker.sh https://<broker app>.fly.dev <broker-tokens.env

fly sprites exec --sprite <sprite> --no-port-forward \
  --file sprite/bootstrap.sh:/tmp/bootstrap.sh -- \
  bash /tmp/bootstrap.sh https://github.com/<owner>/<repo>.git

fly sprites exec --sprite <sprite> --no-port-forward -- \
  bash /opt/tx-factory/node_modules/@tx-factory/orchestrator/sprite/install-factory.sh

# Poll every 5 minutes. This also wakes a sleeping Sprite.
fly sprites automations create -s <sprite> factory-poll --cron '*/5 * * * *' \
  --exec -- sudo systemctl start factory-poll.service

fly sprites exec --sprite <sprite> -- sudo journalctl -u factory -u factory-poll -f
```

The mode is `dry-run` until `/etc/tx-factory/env` says otherwise, for example
`FACTORY_MODE=shadow`. To update the code, run `bootstrap.sh` again while the
service is stopped.

## What to know

- **Node:** the Sprite image has its own, older Node. The pinned one is in
  `/opt/node-v<version>-linux-<arch>`, linked from `~/.local/bin` (ahead of
  the image's in every session) and `/usr/local/bin`. A systemd unit sets its
  own `PATH`, so put one of those first there.
- **Docker group:** `docker` works without `sudo` from the next session on.
- **Orchestrator:** in `/opt/tx-factory`, owned by root, so no agent can
  change it.
- **Private repos:** `bootstrap.sh` clones them through the broker, so run
  `connect-broker.sh` first. Without a broker, as in `golden.sh`, the repo
  must be public.
- **Checkout:** `~/project` is a detached HEAD, so any branch is free
  for a worktree.
- **Git identity:** none, on purpose. Whatever commits on the box sets its own.
- **Secrets:** none belong on this box. `check-clean.sh` skips registry
  packages, image layers and the Sprite image's own tools, which hold example
  keys. It is a check on a box that was never given a secret, not a way to
  make one safe that was: for that, go back to the golden checkpoint.
