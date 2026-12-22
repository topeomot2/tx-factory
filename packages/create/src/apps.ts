// Creates a GitHub App from a manifest: serves a page on 127.0.0.1 that
// posts the manifest to GitHub, waits for GitHub to send the browser back
// with a one-time code, and swaps the code for the app's ID and key.
import { createSign, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { appManifest, manifestPage, manifestUrl } from "./github-setup.ts";
import { api, openBrowser } from "./gh.ts";

export interface CreatedApp {
  id: number;
  slug: string;
  pem: string;
}

interface Conversion {
  id: number;
  slug: string;
  pem: string;
}

/** Waits for one callback with a matching state, then stops the server. */
export async function createApp(options: {
  owner: string;
  isOrg: boolean;
  name: string;
  repoUrl: string;
  onUrl: (url: string, opened: boolean) => void;
}): Promise<CreatedApp> {
  const state = randomBytes(16).toString("hex");
  let port = 0;

  const code = await new Promise<string>((resolve, reject) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${String(port)}`);
      if (url.pathname === "/") {
        const manifest = appManifest(
          options.name,
          options.repoUrl,
          `http://127.0.0.1:${String(port)}/callback`,
        );
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(
          manifestPage(
            manifestUrl(options.owner, options.isOrg, state),
            manifest,
          ),
        );
        return;
      }
      if (url.pathname === "/callback") {
        const got = url.searchParams.get("code");
        if (url.searchParams.get("state") !== state || got === null) {
          res.writeHead(400).end("This link is not for this run of the CLI.");
          return;
        }
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
        res.end(
          `Created ${options.name}. You can close this tab and go back to the terminal.`,
        );
        server.close();
        resolve(got);
        return;
      }
      res.writeHead(404).end();
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      port = (server.address() as AddressInfo).port;
      const start = `http://127.0.0.1:${String(port)}/`;
      options.onUrl(start, openBrowser(start));
    });
  });

  // The code works once, for an hour, and needs no authentication.
  const app = api("POST", `/app-manifests/${code}/conversions`) as Conversion;
  return { id: app.id, slug: app.slug, pem: app.pem };
}

/** A short-lived JWT that signs in as the app itself (RS256, 9 minutes). */
export function appJwt(appId: number, pem: string, now = Date.now()): string {
  const seconds = Math.floor(now / 1000);
  const encode = (part: unknown): string =>
    Buffer.from(JSON.stringify(part)).toString("base64url");
  const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({
    // A minute back, in case this machine's clock runs ahead of GitHub's.
    iat: seconds - 60,
    exp: seconds + 540,
    iss: String(appId),
  })}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(pem);
  return `${unsigned}.${signature.toString("base64url")}`;
}

/**
 * The app's installation on the repo, or undefined while it is not installed
 * there. Asks as the app itself (GET /repos/{repo}/installation), because a gh login token is not
 * allowed to list app installations. GITHUB_API_URL points it elsewhere
 * (GitHub Enterprise, or a test server).
 */
export async function installationId(
  app: { id: number; pem: string },
  repo: string,
): Promise<number | undefined> {
  const base = process.env["GITHUB_API_URL"] ?? "https://api.github.com";
  const response = await fetch(`${base}/repos/${repo}/installation`, {
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${appJwt(app.id, app.pem)}`,
      "user-agent": "tx-factory-create",
      "x-github-api-version": "2022-11-28",
    },
  });
  if (response.status === 404) {
    return undefined;
  }
  if (!response.ok) {
    throw new Error(
      `GitHub answered ${String(response.status)} when checking the install: ${await response.text()}`,
    );
  }
  return ((await response.json()) as { id: number }).id;
}
