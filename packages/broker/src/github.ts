// Talks to GitHub as the project's builder GitHub App. The App's private key
// signs a short JWT, which buys a one-hour installation token scoped to the
// one repository and the permissions the broker needs. Both stay inside the
// broker: no caller ever receives a token.
import { createSign } from "node:crypto";

export type Fetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export interface GitHubAppSettings {
  appId: string;
  installationId: string;
  privateKey: string;
  /** owner/name. */
  repo: string;
  apiUrl: string;
  fetch: Fetch;
  /** Milliseconds since the epoch. */
  now: () => number;
}

function base64url(data: string | Buffer): string {
  return Buffer.from(data).toString("base64url");
}

/** An RS256 JWT for the App, valid for 9 minutes (GitHub allows 10). */
export function appJwt(
  appId: string,
  privateKey: string,
  nowMs: number,
): string {
  const now = Math.floor(nowMs / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  // iat is 60 seconds in the past, against clock drift (GitHub's advice).
  const payload = base64url(
    JSON.stringify({ iat: now - 60, exp: now + 9 * 60, iss: appId }),
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${payload}`);
  return `${header}.${payload}.${base64url(signer.sign(privateKey))}`;
}

/** The permissions every installation token is cut down to. */
export const TOKEN_PERMISSIONS = {
  contents: "write",
  pull_requests: "write",
  issues: "write",
  checks: "read",
  metadata: "read",
} as const;

export class GitHubError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "GitHubError";
    this.status = status;
  }
}

export interface GitHub {
  /** A current installation token (cached until 5 minutes before expiry). */
  token(): Promise<string>;
  /** A REST call; resolves the parsed JSON body, throws GitHubError if not 2xx. */
  rest(method: string, path: string, body?: unknown): Promise<unknown>;
}

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && key in value
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

export function createGitHub(settings: GitHubAppSettings): GitHub {
  let cached: { token: string; expiresAt: number } | undefined;
  const repoName = settings.repo.split("/")[1] ?? "";

  async function token(): Promise<string> {
    if (
      cached !== undefined &&
      cached.expiresAt - settings.now() > 5 * 60_000
    ) {
      return cached.token;
    }
    const jwt = appJwt(settings.appId, settings.privateKey, settings.now());
    const response = await settings.fetch(
      `${settings.apiUrl}/app/installations/${settings.installationId}/access_tokens`,
      {
        method: "POST",
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${jwt}`,
          "content-type": "application/json",
          "x-github-api-version": "2022-11-28",
        },
        body: JSON.stringify({
          repositories: [repoName],
          permissions: TOKEN_PERMISSIONS,
        }),
      },
    );
    if (!response.ok) {
      throw new GitHubError(
        response.status,
        `could not get an installation token (${String(response.status)})`,
      );
    }
    const body: unknown = await response.json();
    const value = field(body, "token");
    const expires = field(body, "expires_at");
    if (typeof value !== "string" || typeof expires !== "string") {
      throw new GitHubError(502, "GitHub sent no installation token");
    }
    cached = { token: value, expiresAt: Date.parse(expires) };
    return value;
  }

  async function rest(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<unknown> {
    const init: RequestInit = {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${await token()}`,
        "content-type": "application/json",
        "x-github-api-version": "2022-11-28",
      },
    };
    if (body !== undefined) init.body = JSON.stringify(body);
    const response = await settings.fetch(`${settings.apiUrl}${path}`, init);
    const text = await response.text();
    const parsed: unknown = text === "" ? null : JSON.parse(text);
    if (!response.ok) {
      const message = field(parsed, "message");
      throw new GitHubError(
        response.status,
        typeof message === "string"
          ? message
          : `GitHub said ${String(response.status)}`,
      );
    }
    return parsed;
  }

  return { token, rest };
}
