# @tx-factory/broker

The factory's key-holding broker. One broker serves one project. Agents on the factory box
run shell commands and Docker, so no secret may live there. This small HTTP
service runs **outside** the box and is the only place that holds:

- the project's builder GitHub App private key,
- the Anthropic API key, and
- the OpenAI API key, for the reviewer.

The box holds only two broker tokens. Neither token can read a key, and each
one is good only for what the broker allows.

| Caller       | Token                       | May call                            |
| ------------ | --------------------------- | ----------------------------------- |
| Agents       | `BROKER_AGENT_TOKEN`        | `/anthropic/*` and `/openai/*` only |
| Orchestrator | `BROKER_ORCHESTRATOR_TOKEN` | everything below                    |

## Endpoints

Every call except `/health` needs `Authorization: Bearer <token>` (the
Anthropic proxy also takes `x-api-key: <token>`). `/git/*` and `/github/*`
need an `x-factory-event` header (letters, digits, `._:-`, up to 128), which
goes into the audit log with the actor.

### Anthropic proxy: `/anthropic/*`

Set `ANTHROPIC_BASE_URL=https://<broker>/anthropic` and
`ANTHROPIC_AUTH_TOKEN=<agent token>` on the box. The broker drops the
caller's auth headers, adds the real `x-api-key`, and streams the reply
back. Only `POST /v1/messages`, `POST /v1/messages/count_tokens`,
`GET /v1/models` and `GET /v1/models/<id>` are proxied.

### OpenAI proxy: `/openai/*`

For the reviewer's Codex runs (`packages/orchestrator/src/codex.ts`). Codex
gets `https://<broker>/openai/v1` as its provider's `base_url`, over HTTP
(no WebSocket), and the agent token as its key. The broker drops the
caller's auth headers, adds the real `Authorization`, and streams the reply
back. Only `POST /v1/responses`, `POST /v1/responses/compact` and
`GET /v1/models` are proxied. Without `OPENAI_API_KEY` it answers `503`.

### git: `/git`

A git smart-HTTP proxy for the one repository. The orchestrator pushes with

```sh
git -c "http.extraHeader=Authorization: Bearer $BROKER_ORCHESTRATOR_TOKEN" \
    -c "http.extraHeader=x-factory-event: issue-42:run-3" \
    push https://<broker>/git HEAD:refs/heads/task/42
```

Before a push reaches GitHub, the broker reads its ref updates and refuses
the whole push unless every ref is a branch named `<prefix>/<issue>`
(`PUSH_PREFIXES`, default `task`, `wip`, `shadow`) whose issue carries the
`approved` label added by an owner. Tags and deletions are refused; a force
push to the task's own branch (after a rebase) is allowed. git prints the
reason as `[remote rejected]`. Fetches go through unchanged.

### GitHub actions: `/github/*`

| Endpoint                         | Body                                    | Policy                                                                                                                                |
| -------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /github/pulls`             | `{ issue, branch, title, body, draft }` | `branch` is `<PR prefix>/<issue>` (`PR_PREFIXES`, default `task`), the issue is owner-approved, base is `BASE_BRANCH`.                |
| `POST /github/comments`          | `{ issue, body }`                       | An owner-approved issue, or a PR from a task branch of one.                                                                           |
| `POST /github/labels`            | `{ issue, add, remove }`                | Only `BOT_LABELS` (default `needs-human`, `factory:working`); never a control label. Same targets as comments.                        |
| `GET /github/issues`             |                                         | Numbers of the open issues labelled `approved`, whoever added the label.                                                              |
| `GET /github/issues/:n`          |                                         | An owner-approved issue's title, body and owners' comments. Other people's comments are left out.                                     |
| `GET /github/pulls?branch=`      |                                         | The open PR from a `<PR prefix>/<issue>` branch, or `null`.                                                                           |
| `GET /github/issues/:n/controls` |                                         | The owner's controls, parsed strictly (below).                                                                                        |
| `POST /github/merge`             | `{ pull, sha }`                         | An open task PR into `BASE_BRANCH` whose head is exactly `sha`, its issue owner-approved, every `REQUIRED_CHECKS` run green on `sha`. |

Titles, bodies and comments are refused if they look like they hold a
secret (the `secrets` patterns in `factory.json`, or any of the broker's own
secrets verbatim). Replies carry only the fields the orchestrator needs.
A merge names the SHA, so GitHub refuses it if the branch moved.

### Owner controls

`GET /github/issues/:n/controls` reads the issue's label events and counts a
label only if an owner (`OWNERS`) added it and it is still there:

| Label                        | Meaning                    | Rules                                               |
| ---------------------------- | -------------------------- | --------------------------------------------------- |
| `approved`, `resume`, `stop` | flags                      |                                                     |
| `time:<n>m`, `time:<n>h`     | wall-clock limit           | capped at `MAX_TIME_MINUTES` (default 720)          |
| `budget:<n>`                 | spend limit, whole dollars | capped at `MAX_BUDGET_USD` (default 200)            |
| `autonomy:ask\|review\|full` | autonomy override          | `full` counts only with `autonomy:confirm-full` too |

Two labels of one kind cancel each other. Every label that does not count
is listed under `ignored` with who added it and why.

## Audit log

One JSON line per call on stdout:

```json
{
  "at": "…",
  "actor": "orchestrator",
  "event": "issue-42:run-3",
  "action": "git push",
  "target": "refs/heads/task/42",
  "outcome": "refused",
  "status": 200,
  "reasons": ["issue #42 does not carry an owner's \"approved\" label"]
}
```

Secrets never appear in it.

## Settings

All from the environment (`src/config.ts`); the broker refuses to start if
one is missing or malformed, naming the variable but never its value.

Required: `GITHUB_REPO`, `GITHUB_APP_ID`, `GITHUB_INSTALLATION_ID`,
`GITHUB_APP_PRIVATE_KEY` (PEM; `\n` escapes allowed), `ANTHROPIC_API_KEY`,
`BROKER_ORCHESTRATOR_TOKEN` and `BROKER_AGENT_TOKEN` (32+ characters, and
different), `OWNERS`, `REQUIRED_CHECKS` (comma-separated).

Optional: `PORT` (8787), `BASE_BRANCH`, `PUSH_PREFIXES`, `PR_PREFIXES`,
`BOT_LABELS`, `MAX_TIME_MINUTES`, `MAX_BUDGET_USD`, `ANTHROPIC_UPSTREAM`,
`OPENAI_API_KEY` (the reviewer's model; without it `/openai` is off),
`OPENAI_UPSTREAM`, `GITHUB_API`, `GITHUB_GIT`.

Installation tokens are requested for the one repository with only
`contents: write`, `pull_requests: write`, `issues: write`, `checks: read`
and `metadata: read`, and cached until 5 minutes before they expire.

## Run

Locally: `pnpm --filter @tx-factory/broker start`.

In production it runs as its own Fly.io app, separate from the project's
Sprite, with the keys as Fly secrets. The image is only this package from
npm. Copy `fly.toml` and `Dockerfile` into an empty folder, fill in the
`{{app}}`, `{{repo}}` and `{{owners}}` placeholders in `fly.toml`, and run
there:

```sh
# The box needs the same two tokens (the orchestrator's sprite/README.md).
umask 077
printf 'BROKER_ORCHESTRATOR_TOKEN=%s\nBROKER_AGENT_TOKEN=%s\n' \
  "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" >broker-tokens.env

fly apps create <app>
fly secrets import --app <app> --stage <broker-tokens.env
fly secrets set --app <app> --stage \
  GITHUB_APP_ID=… GITHUB_INSTALLATION_ID=… \
  GITHUB_APP_PRIVATE_KEY="$(cat builder.private-key.pem)" \
  ANTHROPIC_API_KEY=… OPENAI_API_KEY=…
fly deploy --config fly.toml --build-arg VERSION=<version>
```

The non-secret settings (`GITHUB_REPO`, `OWNERS`, `REQUIRED_CHECKS`) are in
`fly.toml`. The image holds no secrets.
