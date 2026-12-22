// The broker's HTTP surface. It runs outside the factory box and holds the
// keys; callers on the box hold only broker tokens:
//
//   /anthropic/*  Anthropic API proxy (ANTHROPIC_BASE_URL). Agent or
//                 orchestrator token. The real API key is added here.
//   /openai/*     OpenAI Responses API proxy, for the reviewer's Codex
//                 runs. Agent or orchestrator token; the real key is added
//                 here. Off when the broker has no OpenAI key.
//   /git/*        git smart-HTTP proxy. Orchestrator token. A push may only
//                 update <prefix>/<issue> branches of owner-approved issues.
//   /github/*     narrow GitHub actions. Orchestrator token. Each one checks
//                 its own policy (policy.ts) before it calls GitHub.
//
// Every call is logged with its actor and event id (x-factory-event).
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { RepoFacts } from "./facts.ts";
import { GitHubError, type Fetch, type GitHub } from "./github.ts";
import { parsePush, rejectPushReply } from "./pktline.ts";
import {
  checkRefUpdate,
  failingChecks,
  holdsSecret,
  mergeProblems,
  ownerApproved,
  parseControls,
  parseTaskBranch,
} from "./policy.ts";

export type Actor = "orchestrator" | "agent";

/** One line of the audit log. */
export interface AuditEntry {
  at: string;
  actor: Actor | "unknown";
  event: string;
  action: string;
  target: string;
  outcome: "allowed" | "refused" | "error";
  status: number;
  reasons?: string[];
}

export interface BrokerSettings {
  repo: string;
  owners: readonly string[];
  requiredChecks: readonly string[];
  baseBranch: string;
  pushPrefixes: readonly string[];
  prPrefixes: readonly string[];
  botLabels: readonly string[];
  maxTimeMinutes: number;
  maxBudgetUsd: number;
  anthropicUpstream: string;
  anthropicApiKey: string;
  openaiUpstream: string;
  /** Undefined turns the OpenAI proxy off. */
  openaiApiKey: string | undefined;
  gitUpstream: string;
  orchestratorToken: string;
  agentToken: string;
}

export interface BrokerDeps {
  settings: BrokerSettings;
  github: GitHub;
  facts: RepoFacts;
  /** For the model and git upstreams. */
  fetch: Fetch;
  log: (entry: AuditEntry) => void;
  now: () => Date;
}

/** The Anthropic endpoints model calls need; nothing else is proxied. */
const ANTHROPIC_ROUTES: readonly [string, RegExp][] = [
  ["POST", /^\/v1\/messages$/],
  ["POST", /^\/v1\/messages\/count_tokens$/],
  ["GET", /^\/v1\/models$/],
  ["GET", /^\/v1\/models\/[\w.-]+$/],
];

/** Request headers passed on to Anthropic; auth headers never are. */
const ANTHROPIC_HEADERS = [
  "accept",
  "anthropic-beta",
  "anthropic-version",
  "content-type",
  "user-agent",
];

/** The OpenAI endpoints Codex needs; nothing else is proxied. */
const OPENAI_ROUTES: readonly [string, RegExp][] = [
  ["POST", /^\/v1\/responses$/],
  ["POST", /^\/v1\/responses\/compact$/],
  ["GET", /^\/v1\/models$/],
];

/** Request headers passed on to OpenAI; auth headers never are. */
const OPENAI_HEADERS = [
  "accept",
  "content-type",
  "openai-beta",
  "originator",
  "session-id",
  "thread-id",
  "user-agent",
  "x-client-request-id",
];

/** Codex's own request headers (x-codex-*), which carry no secret. */
const CODEX_HEADER = /^x-codex-[a-z-]+$/;

/** The areas that proxy a model API, which agents may call. */
const MODEL_AREAS = new Set(["anthropic", "openai"]);

/** Response headers that describe the upstream connection, not the body. */
const HOP_HEADERS = new Set([
  "connection",
  "content-encoding",
  "content-length",
  "keep-alive",
  "transfer-encoding",
]);

const MAX_BODY = 64 * 1024 * 1024;
const EVENT_ID = /^[A-Za-z0-9._:-]{1,128}$/;

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/** Compares in constant time, so the token cannot be guessed byte by byte. */
function sameSecret(given: string, expected: string): boolean {
  return timingSafeEqual(digest(given), digest(expected));
}

const issueNumber = z.number().int().positive();
const text = (max: number) => z.string().min(1).max(max);

const PullRequestBody = z.strictObject({
  issue: issueNumber,
  branch: z.string().min(1),
  title: text(256),
  body: z.string().max(60_000).default(""),
  draft: z.boolean().default(false),
});

const CommentBody = z.strictObject({
  issue: issueNumber,
  body: text(60_000),
});

const LabelsBody = z.strictObject({
  issue: issueNumber,
  add: z.array(z.string()).default([]),
  remove: z.array(z.string()).default([]),
});

const MergeBody = z.strictObject({
  pull: issueNumber,
  sha: z.string().regex(/^[0-9a-f]{40}$/, "must be a full commit SHA"),
});

class Refused extends Error {
  readonly reasons: string[];
  constructor(reasons: string[]) {
    super(reasons.join("; "));
    this.reasons = reasons;
  }
}

export function createApp(deps: BrokerDeps): Hono {
  const { settings, github, facts } = deps;
  const app = new Hono();
  const known = [
    settings.anthropicApiKey,
    ...(settings.openaiApiKey === undefined ? [] : [settings.openaiApiKey]),
    settings.orchestratorToken,
    settings.agentToken,
  ];

  function actorOf(c: Context): Actor | undefined {
    const auth = c.req.header("authorization") ?? "";
    const given = auth.startsWith("Bearer ")
      ? auth.slice("Bearer ".length)
      : (c.req.header("x-api-key") ?? "");
    if (given === "") return undefined;
    if (sameSecret(given, settings.orchestratorToken)) return "orchestrator";
    if (sameSecret(given, settings.agentToken)) return "agent";
    return undefined;
  }

  function record(
    c: Context,
    action: string,
    target: string,
    outcome: AuditEntry["outcome"],
    status: number,
    reasons?: string[],
  ): void {
    const entry: AuditEntry = {
      at: deps.now().toISOString(),
      actor: c.get("actor") ?? "unknown",
      event: c.get("event") ?? "-",
      action,
      target,
      outcome,
      status,
    };
    if (reasons !== undefined) entry.reasons = reasons;
    deps.log(entry);
  }

  /** Approved by an owner; throws Refused if not. */
  async function requireApproved(issue: number): Promise<void> {
    if (!ownerApproved(await facts.labelEvents(issue), settings.owners)) {
      throw new Refused([
        `issue #${String(issue)} does not carry an owner's "approved" label`,
      ]);
    }
  }

  /**
   * An issue or PR the orchestrator may write to: an owner-approved issue,
   * or a PR from a task branch whose issue is owner-approved.
   */
  async function requireTaskTarget(number: number): Promise<void> {
    if (!(await facts.isPull(number))) {
      await requireApproved(number);
      return;
    }
    const pr = await facts.pull(number);
    const branch = parseTaskBranch(pr.head, settings.pushPrefixes);
    if (branch === undefined || pr.headRepo !== settings.repo) {
      throw new Refused([`PR #${String(number)} is not from a task branch`]);
    }
    await requireApproved(branch.issue);
  }

  function noSecrets(...texts: string[]): void {
    if (texts.some((t) => holdsSecret(t, known))) {
      throw new Refused(["the text looks like it holds a secret"]);
    }
  }

  async function jsonBody<T extends z.ZodType>(
    c: Context,
    schema: T,
  ): Promise<z.infer<T>> {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new Refused(["the body is not JSON"]);
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      throw new Refused(
        parsed.error.issues.map(
          (issue) => `${issue.path.join(".") || "body"}: ${issue.message}`,
        ),
      );
    }
    return parsed.data;
  }

  /** Runs a GitHub action, turning refusals and GitHub errors into replies. */
  async function guarded(
    c: Context,
    action: string,
    target: () => string,
    run: () => Promise<unknown>,
  ): Promise<Response> {
    try {
      const result = await run();
      record(c, action, target(), "allowed", 200);
      return c.json(result ?? { ok: true });
    } catch (error) {
      if (error instanceof Refused) {
        record(c, action, target(), "refused", 403, error.reasons);
        return c.json({ error: "refused", reasons: error.reasons }, 403);
      }
      if (error instanceof GitHubError) {
        const status = error.status >= 400 && error.status < 500 ? 409 : 502;
        record(c, action, target(), "error", status, [error.message]);
        return c.json(
          { error: "github", status: error.status, message: error.message },
          status,
        );
      }
      // Anything else (a bad key, an unexpected reply): a 502 with no details,
      // since an error message could quote a header or key.
      record(c, action, target(), "error", 502, ["the broker failed"]);
      return c.json({ error: "broker" }, 502);
    }
  }

  app.get("/health", (c) => c.json({ status: "ok", app: "broker" }));

  // Who is calling, and for which event. Unknown callers get nothing.
  app.use("*", async (c: Context, next): Promise<Response | undefined> => {
    const actor = actorOf(c);
    const area = c.req.path.split("/")[1] ?? "";
    const event = c.req.header("x-factory-event");
    if (event !== undefined && EVENT_ID.test(event)) c.set("event", event);
    if (actor === undefined) {
      record(c, `${c.req.method} ${c.req.path}`, area, "refused", 401, [
        "no valid broker token",
      ]);
      return c.json({ error: "unauthorized" }, 401);
    }
    c.set("actor", actor);
    const model = MODEL_AREAS.has(area);
    if (!model && actor !== "orchestrator") {
      record(c, `${c.req.method} ${c.req.path}`, area, "refused", 403, [
        "agents may only call the model",
      ]);
      return c.json({ error: "forbidden" }, 403);
    }
    if (model && c.get("event") === undefined) {
      c.set("event", `req-${randomUUID()}`);
    }
    if (!model && c.get("event") === undefined) {
      record(c, `${c.req.method} ${c.req.path}`, area, "refused", 400, [
        "missing or malformed x-factory-event header",
      ]);
      return c.json({ error: "x-factory-event header required" }, 400);
    }
    await next();
    return undefined;
  });

  // --- Model proxies ---------------------------------------------------

  /** One model API: its routes, the headers it may get, and its key. */
  interface ModelApi {
    area: "anthropic" | "openai";
    name: string;
    routes: readonly [string, RegExp][];
    passes: (header: string) => boolean;
    upstream: string;
    auth: (headers: Headers) => void;
  }

  async function proxyModel(c: Context, api: ModelApi): Promise<Response> {
    const path = c.req.path.slice(`/${api.area}`.length);
    const allowed = api.routes.some(
      ([method, route]) => method === c.req.method && route.test(path),
    );
    if (!allowed) {
      record(c, api.area, `${c.req.method} ${path}`, "refused", 404, [
        `not a proxied ${api.name} endpoint`,
      ]);
      return c.json({ error: "not found" }, 404);
    }
    const headers = new Headers();
    for (const [name, value] of Object.entries(c.req.header())) {
      if (api.passes(name.toLowerCase())) headers.set(name, value);
    }
    api.auth(headers);
    const init: RequestInit = { method: c.req.method, headers };
    if (c.req.method === "POST") {
      const body = await c.req.arrayBuffer();
      if (body.byteLength > MAX_BODY) {
        record(c, api.area, path, "refused", 413, ["body too large"]);
        return c.json({ error: "body too large" }, 413);
      }
      init.body = body;
    }
    const query = new URL(c.req.url).search;
    let upstream: Response;
    try {
      upstream = await deps.fetch(`${api.upstream}${path}${query}`, init);
    } catch {
      // The error can quote request headers, so only its kind is logged.
      record(c, api.area, `${c.req.method} ${path}`, "error", 502, [
        `could not reach ${api.name}`,
      ]);
      return c.json({ error: `could not reach ${api.name}` }, 502);
    }
    record(c, api.area, `${c.req.method} ${path}`, "allowed", upstream.status);
    const out = new Headers();
    upstream.headers.forEach((value, name) => {
      if (!HOP_HEADERS.has(name.toLowerCase())) out.set(name, value);
    });
    return new Response(upstream.body, {
      status: upstream.status,
      headers: out,
    });
  }

  app.all("/anthropic/*", (c) =>
    proxyModel(c, {
      area: "anthropic",
      name: "Anthropic",
      routes: ANTHROPIC_ROUTES,
      passes: (header) => ANTHROPIC_HEADERS.includes(header),
      upstream: settings.anthropicUpstream,
      auth: (headers) => {
        headers.set("x-api-key", settings.anthropicApiKey);
      },
    }),
  );

  app.all("/openai/*", (c) => {
    const key = settings.openaiApiKey;
    if (key === undefined) {
      record(c, "openai", `${c.req.method} ${c.req.path}`, "refused", 503, [
        "the broker has no OpenAI key",
      ]);
      return c.json({ error: "the broker has no OpenAI key" }, 503);
    }
    return proxyModel(c, {
      area: "openai",
      name: "OpenAI",
      routes: OPENAI_ROUTES,
      passes: (header) =>
        OPENAI_HEADERS.includes(header) || CODEX_HEADER.test(header),
      upstream: settings.openaiUpstream,
      auth: (headers) => {
        headers.set("authorization", `Bearer ${key}`);
      },
    });
  });

  // --- git smart-HTTP proxy --------------------------------------------

  async function gitUpstream(
    c: Context,
    path: string,
    body?: ArrayBuffer,
  ): Promise<Response> {
    let token: string;
    try {
      token = await github.token();
    } catch (error) {
      const why =
        error instanceof GitHubError ? error.message : "GitHub failed";
      return c.text(`the broker could not sign in to GitHub: ${why}`, 502);
    }
    const headers = new Headers({
      authorization: `Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
    });
    for (const name of [
      "accept",
      "content-type",
      "content-encoding",
      "git-protocol",
    ]) {
      const value = c.req.header(name);
      if (value !== undefined) headers.set(name, value);
    }
    const init: RequestInit = { method: c.req.method, headers };
    if (body !== undefined) init.body = body;
    let upstream: Response;
    try {
      upstream = await deps.fetch(
        `${settings.gitUpstream}/${settings.repo}.git${path}`,
        init,
      );
    } catch {
      return c.text("the broker could not reach GitHub", 502);
    }
    const out = new Headers();
    upstream.headers.forEach((value, name) => {
      if (!HOP_HEADERS.has(name.toLowerCase())) out.set(name, value);
    });
    return new Response(upstream.body, {
      status: upstream.status,
      headers: out,
    });
  }

  app.get("/git/info/refs", async (c) => {
    const service = c.req.query("service");
    if (service !== "git-upload-pack" && service !== "git-receive-pack") {
      record(c, "git refs", String(service), "refused", 403, [
        "unknown service",
      ]);
      return c.text("unknown git service", 403);
    }
    const response = await gitUpstream(c, `/info/refs?service=${service}`);
    record(c, "git refs", service, "allowed", response.status);
    return response;
  });

  app.post("/git/git-upload-pack", async (c) => {
    const body = await c.req.arrayBuffer();
    const response = await gitUpstream(c, "/git-upload-pack", body);
    record(c, "git fetch", settings.repo, "allowed", response.status);
    return response;
  });

  app.post("/git/git-receive-pack", async (c) => {
    const body = await c.req.arrayBuffer();
    if (body.byteLength > MAX_BODY) {
      record(c, "git push", settings.repo, "refused", 413, ["push too large"]);
      return c.text("push too large", 413);
    }
    let raw = new Uint8Array(body);
    if (c.req.header("content-encoding") === "gzip") {
      try {
        raw = new Uint8Array(gunzipSync(raw));
      } catch {
        record(c, "git push", settings.repo, "refused", 400, ["bad gzip body"]);
        return c.text("bad gzip body", 400);
      }
    }
    const push = parsePush(raw);
    if (!push.ok) {
      record(c, "git push", settings.repo, "refused", 403, [push.reason]);
      return c.text(`push refused by the broker: ${push.reason}`, 403);
    }
    const refused = new Map<string, string>();
    for (const update of push.updates) {
      const check = checkRefUpdate(update, settings.pushPrefixes);
      if (!check.ok) {
        refused.set(update.ref, check.reason);
      } else if (
        !ownerApproved(
          await facts.labelEvents(check.branch.issue),
          settings.owners,
        )
      ) {
        refused.set(
          update.ref,
          `issue #${String(check.branch.issue)} does not carry an owner's "approved" label`,
        );
      }
    }
    const target = push.updates.map((u) => u.ref).join(",");
    if (refused.size > 0) {
      record(c, "git push", target, "refused", 200, [...refused.values()]);
      // A git status reply, so git prints the reason and exits non-zero.
      return c.body(
        rejectPushReply(push, refused, "another ref in this push was refused"),
        200,
        { "content-type": "application/x-git-receive-pack-result" },
      );
    }
    const response = await gitUpstream(c, "/git-receive-pack", body);
    record(c, "git push", target, "allowed", response.status);
    return response;
  });

  // --- narrow GitHub actions -------------------------------------------

  app.post("/github/pulls", async (c) => {
    let target = "?";
    return guarded(
      c,
      "open PR",
      () => target,
      async () => {
        const req = await jsonBody(c, PullRequestBody);
        target = req.branch;
        const branch = parseTaskBranch(req.branch, settings.prPrefixes);
        if (branch === undefined) {
          throw new Refused([
            `${req.branch} may not open a PR (${settings.prPrefixes.map((p) => `${p}/<issue>`).join(", ")})`,
          ]);
        }
        if (branch.issue !== req.issue) {
          throw new Refused([
            `${req.branch} is not issue #${String(req.issue)}'s branch`,
          ]);
        }
        await requireApproved(req.issue);
        noSecrets(req.title, req.body);
        const created = await github.rest(
          "POST",
          `/repos/${settings.repo}/pulls`,
          {
            title: req.title,
            body: req.body,
            head: req.branch,
            base: settings.baseBranch,
            draft: req.draft,
          },
        );
        return pick(created, ["number", "html_url"]);
      },
    );
  });

  app.post("/github/comments", async (c) => {
    let target = "?";
    return guarded(
      c,
      "comment",
      () => target,
      async () => {
        const req = await jsonBody(c, CommentBody);
        target = `#${String(req.issue)}`;
        await requireTaskTarget(req.issue);
        noSecrets(req.body);
        const created = await github.rest(
          "POST",
          `/repos/${settings.repo}/issues/${String(req.issue)}/comments`,
          { body: req.body },
        );
        return pick(created, ["id", "html_url"]);
      },
    );
  });

  app.post("/github/labels", async (c) => {
    let target = "?";
    return guarded(
      c,
      "label",
      () => target,
      async () => {
        const req = await jsonBody(c, LabelsBody);
        target = `#${String(req.issue)}`;
        const notAllowed = [...req.add, ...req.remove].filter(
          (label) => !settings.botLabels.includes(label),
        );
        if (notAllowed.length > 0) {
          throw new Refused(
            notAllowed.map(
              (label) => `the broker may not set or clear "${label}"`,
            ),
          );
        }
        await requireTaskTarget(req.issue);
        if (req.add.length > 0) {
          await github.rest(
            "POST",
            `/repos/${settings.repo}/issues/${String(req.issue)}/labels`,
            { labels: req.add },
          );
        }
        for (const label of req.remove) {
          try {
            await github.rest(
              "DELETE",
              `/repos/${settings.repo}/issues/${String(req.issue)}/labels/${encodeURIComponent(label)}`,
            );
          } catch (error) {
            // Removing a label the issue does not have is already done.
            if (!(error instanceof GitHubError && error.status === 404))
              throw error;
          }
        }
        return { ok: true };
      },
    );
  });

  // What a poll reads. Anyone may label an issue "approved", so a caller
  // still asks for its controls, which say who did.
  app.get("/github/issues", async (c) =>
    guarded(
      c,
      "list approved issues",
      () => settings.repo,
      async () => ({ issues: await facts.openIssues("approved") }),
    ),
  );

  app.get("/github/issues/:number", async (c) => {
    const number = Number(c.req.param("number"));
    return guarded(
      c,
      "read issue",
      () => `#${String(number)}`,
      async () => {
        if (!Number.isInteger(number) || number < 1) {
          throw new Refused(["not an issue number"]);
        }
        await requireApproved(number);
        return facts.issueText(number, settings.owners);
      },
    );
  });

  // Lets a run that died after opening its PR find it again.
  app.get("/github/pulls", async (c) => {
    const name = c.req.query("branch") ?? "";
    return guarded(
      c,
      "find PR",
      () => name,
      async () => {
        if (parseTaskBranch(name, settings.prPrefixes) === undefined) {
          throw new Refused(["not a task branch"]);
        }
        return { pull: (await facts.openPull(name)) ?? null };
      },
    );
  });

  app.get("/github/issues/:number/controls", async (c) => {
    const number = Number(c.req.param("number"));
    return guarded(
      c,
      "read controls",
      () => `#${String(number)}`,
      async () => {
        if (!Number.isInteger(number) || number < 1) {
          throw new Refused(["not an issue number"]);
        }
        const controls = parseControls(
          await facts.labelEvents(number),
          settings.owners,
          {
            maxTimeMinutes: settings.maxTimeMinutes,
            maxBudgetUsd: settings.maxBudgetUsd,
          },
        );
        return { issue: number, ...controls };
      },
    );
  });

  app.post("/github/merge", async (c) => {
    let target = "?";
    return guarded(
      c,
      "merge",
      () => target,
      async () => {
        const req = await jsonBody(c, MergeBody);
        target = `#${String(req.pull)}@${req.sha}`;
        const pr = await facts.pull(req.pull);
        const problems = mergeProblems(pr, req.sha, {
          repo: settings.repo,
          base: settings.baseBranch,
          prefixes: settings.prPrefixes,
        });
        if (problems.length > 0) throw new Refused(problems);
        const branch = parseTaskBranch(pr.head, settings.prPrefixes);
        if (branch !== undefined) await requireApproved(branch.issue);
        const failing = failingChecks(
          await facts.checkRuns(req.sha),
          settings.requiredChecks,
        );
        if (failing.length > 0) throw new Refused(failing);
        // Naming the SHA makes GitHub refuse the merge if the branch moved.
        const merged = await github.rest(
          "PUT",
          `/repos/${settings.repo}/pulls/${String(req.pull)}/merge`,
          { sha: req.sha, merge_method: "merge" },
        );
        return pick(merged, ["sha", "merged"]);
      },
    );
  });

  return app;
}

declare module "hono" {
  interface ContextVariableMap {
    actor: Actor | undefined;
    event: string | undefined;
  }
}

/** Only the named fields of a GitHub reply, so nothing else leaks back. */
function pick(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (typeof value !== "object" || value === null) return out;
  for (const key of keys) {
    if (key in value) out[key] = (value as Record<string, unknown>)[key];
  }
  return out;
}
