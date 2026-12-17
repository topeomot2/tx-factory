// Every call to GitHub goes through the user's own `gh` login, so the CLI
// holds no token of its own.
import {
  execFileSync,
  spawnSync,
  type SpawnSyncReturns,
} from "node:child_process";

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
  return parseScopes(gh(["api", "-i", "user"]));
}

/** The scopes in a raw HTTP response's X-OAuth-Scopes header. */
export function parseScopes(response: string): string[] {
  const line = response
    .split(/\r?\n/)
    .find((l) => l.toLowerCase().startsWith("x-oauth-scopes:"));
  // Scopes such as "read:org" contain colons, so cut at the first one only.
  return (line?.slice(line.indexOf(":") + 1) ?? "")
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

export type Probe =
  | { state: "ok"; shell: boolean }
  | { state: "missing" }
  | { state: "broken"; output: string };

function describe(run: SpawnSyncReturns<string>): string {
  if (run.error !== undefined) {
    const code = (run.error as NodeJS.ErrnoException).code ?? "";
    return `${code} ${run.error.message}`.trim();
  }
  const output = `${run.stderr}${run.stdout}`.trim();
  const ended =
    run.signal === null ? `exit ${String(run.status)}` : `signal ${run.signal}`;
  return output === "" ? ended : `${output}\n(${ended})`;
}

/**
 * The way to run `command args` through the user's own shell, as typing it
 * in a terminal would: an interactive login shell, so PATH changes, aliases
 * and functions from their shell setup apply.
 */
export function inUserShell(
  command: string,
  args: string[],
): [file: string, args: string[]] {
  const line = [command, ...args].join(" ");
  const shell = process.env["SHELL"];
  return shell === undefined || shell === ""
    ? ["/bin/sh", ["-c", line]]
    : [shell, ["-ilc", line]];
}

/**
 * Looks for a command. When starting it directly fails (seen with some
 * pnpm installs, where it exists only through the user's shell setup), it
 * tries again through the user's shell; `shell: true` says later calls must
 * do the same. "missing" when neither finds it, "broken" with the real
 * error when it is found but fails.
 */
export function probe(command: string): Probe {
  const direct = spawnSync(command, ["--version"], {
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  if (direct.error === undefined && direct.status === 0) {
    return { state: "ok", shell: false };
  }
  if (process.platform !== "win32") {
    const [file, args] = inUserShell(command, ["--version"]);
    const viaShell = spawnSync(file, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (viaShell.error === undefined && viaShell.status === 0) {
      return { state: "ok", shell: true };
    }
  }
  if ((direct.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
    return { state: "missing" };
  }
  return { state: "broken", output: describe(direct) };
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
