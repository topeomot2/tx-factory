// Every call to GitHub goes through the user's own `gh` login, so the CLI
// holds no token of its own.
import { execFileSync, spawnSync } from "node:child_process";

export function gh(args: string[], input?: string): string {
  return execFileSync("gh", args, {
    encoding: "utf8",
    input,
    stdio: ["pipe", "pipe", "pipe"],
  }).trim();
}

/** `gh api` with a JSON body; returns the parsed answer. */
export function api(method: string, path: string, body?: unknown): unknown {
  const args = ["api", "-X", method, path];
  if (body !== undefined) {
    args.push("--input", "-");
  }
  const out = gh(args, body === undefined ? undefined : JSON.stringify(body));
  return out === "" ? undefined : (JSON.parse(out) as unknown);
}

/** Like `api`, but answers undefined instead of throwing on an HTTP error. */
export function tryApi(method: string, path: string, body?: unknown): unknown {
  try {
    return api(method, path, body);
  } catch {
    return undefined;
  }
}

/**
 * The scopes of the `gh` login, from the X-OAuth-Scopes header. Empty when
 * the token is not a classic OAuth token (a fine-grained or app token), whose
 * access can't be read this way.
 */
export function scopes(): string[] {
  const head = gh(["api", "-i", "-X", "HEAD", "user"]);
  const line = head
    .split("\n")
    .find((l) => l.toLowerCase().startsWith("x-oauth-scopes:"));
  return (line?.split(":")[1] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

/** Stores a repo secret. The value goes to gh on stdin, never argv or disk. */
export function setSecret(repo: string, name: string, value: string): void {
  gh(["secret", "set", name, "-R", repo], value);
}

export function setVariable(repo: string, name: string, value: string): void {
  gh(["variable", "set", name, "-R", repo, "--body", value]);
}

/**
 * Looks for a command on PATH. "missing" only when it can't be found at all;
 * "broken" (with its output) when it is there but `--version` fails, so the
 * user sees the real reason instead of being told to install it.
 */
export function probe(
  command: string,
):
  { state: "ok" } | { state: "missing" } | { state: "broken"; output: string } {
  const run = spawnSync(command, ["--version"], {
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  if ((run.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
    return { state: "missing" };
  }
  if (run.status === 0) {
    return { state: "ok" };
  }
  const output = `${run.stderr}${run.stdout}`.trim();
  const fallback = run.error?.message ?? `exit ${String(run.status)}`;
  return { state: "broken", output: output === "" ? fallback : output };
}

/** Opens a URL in the user's browser; false if no opener worked. */
export function openBrowser(url: string): boolean {
  const opener =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "explorer"
        : "xdg-open";
  return spawnSync(opener, [url], { stdio: "ignore" }).status === 0;
}
