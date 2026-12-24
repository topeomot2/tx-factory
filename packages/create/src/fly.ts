// Everything the CLI does on Fly.io, through the user's own `fly` login: the
// broker (a Fly app) and the box (a Sprite). Secrets go to fly on standard
// input, never in its arguments or in a file.
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Where bootstrap.sh installs the orchestrator, with its box scripts. */
const BOX_SCRIPTS =
  "/opt/tx-factory/node_modules/@tx-factory/orchestrator/sprite";

/**
 * Runs fly and returns what it printed. Throws with fly's own error, unless
 * `partial` says that whatever was printed is enough.
 */
export function fly(args: string[], input?: string, partial = false): string {
  const run = spawnSync("fly", args, {
    encoding: "utf8",
    input: input ?? "",
  });
  if (run.error !== undefined) {
    throw run.error;
  }
  if (run.status !== 0 && !partial) {
    const said = `${run.stderr}${run.stdout}`.trim();
    throw new Error(`\`fly ${args.slice(0, 3).join(" ")}\` failed: ${said}`);
  }
  return run.stdout.trim();
}

/** Runs fly with its output shown, for the slow steps. */
function flyShown(args: string[], cwd?: string): void {
  execFileSync("fly", args, { cwd, stdio: ["ignore", "inherit", "inherit"] });
}

/** Why fly can't be used, or undefined when it is ready. */
export function flyProblem(): string | undefined {
  const version = spawnSync("fly", ["version"], { encoding: "utf8" });
  if (version.error !== undefined || version.status !== 0) {
    return "The Fly.io CLI (`fly`) is not installed, or not on your PATH. See https://fly.io/docs/flyctl/install/.";
  }
  const sprites = spawnSync("fly", ["sprites", "--help"], { encoding: "utf8" });
  if (!sprites.stdout.includes("automations")) {
    return "This `fly` is too old to manage Sprites. Run: fly version upgrade";
  }
  if (spawnSync("fly", ["auth", "whoami"]).status !== 0) {
    return "fly is not signed in. Run: fly auth login";
  }
  return undefined;
}

/** The Fly organizations of this login: `fly orgs list` maps slug to name. */
export function flyOrgs(): { slug: string; name: string }[] {
  const orgs = JSON.parse(fly(["orgs", "list", "--json"])) as Record<
    string,
    string
  >;
  return Object.entries(orgs).map(([slug, name]) => ({ slug, name }));
}

/** A Fly name: lowercase letters, digits and dashes, at most 63 characters. */
export function flyName(owner: string, project: string, role: string): string {
  const base = `${owner}-${project}`
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .slice(0, 62 - role.length)
    .replace(/-+$/, "");
  return `${base}-${role}`;
}

export function flyNameProblem(name: string): string | undefined {
  return /^[a-z][a-z0-9-]{1,61}[a-z0-9]$/.test(name)
    ? undefined
    : "Use 3 to 63 lowercase letters, digits and dashes, starting with a letter";
}

export interface BrokerTokens {
  orchestrator: string;
  agent: string;
}

export function newTokens(): BrokerTokens {
  return {
    orchestrator: randomBytes(32).toString("hex"),
    agent: randomBytes(32).toString("hex"),
  };
}

/** The tokens as NAME=value lines: what the broker and the box both read. */
export function tokenLines(tokens: BrokerTokens): string {
  return (
    `BROKER_ORCHESTRATOR_TOKEN=${tokens.orchestrator}\n` +
    `BROKER_AGENT_TOKEN=${tokens.agent}\n`
  );
}

/**
 * Secrets as the NAME=value lines `fly secrets import` reads. A key file's
 * line breaks become `\n`, which the broker turns back.
 */
export function secretLines(secrets: Record<string, string>): string {
  return Object.entries(secrets)
    .map(([name, value]) => {
      const line = value.trim().replace(/\r?\n/g, "\\n");
      return `${name}=${line}\n`;
    })
    .join("");
}

/** The Fly files: bundled next to dist/ when published, else the packages'. */
export function flyFile(name: string): string {
  const candidates = [
    `../fly/${name}`,
    `../../broker/${name}`,
    `../../orchestrator/sprite/${name}`,
  ].map((path) => fileURLToPath(new URL(path, import.meta.url)));
  const found = candidates.find((path) => existsSync(path));
  if (found === undefined) {
    throw new Error(`${name} not found in ${candidates.join(" or ")}`);
  }
  return found;
}

export function fillFlyToml(
  text: string,
  values: { app: string; repo: string; owners: string; region: string },
): string {
  return text
    .replaceAll("{{app}}", values.app)
    .replaceAll("{{repo}}", values.repo)
    .replaceAll("{{owners}}", values.owners)
    .replace(/^primary_region = .*$/m, `primary_region = "${values.region}"`);
}

/** Stores secrets on the broker's app, for its next deploy. */
export function setBrokerSecrets(app: string, lines: string): void {
  fly(["secrets", "import", "--app", app, "--stage"], lines);
}

export interface BrokerSettings {
  /** The repo it serves now, owner/name. */
  repo: string;
  region: string;
}

const BROKER_SECRETS = [
  "GITHUB_APP_ID",
  "GITHUB_INSTALLATION_ID",
  "GITHUB_APP_PRIVATE_KEY",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
];

/** What a deployed broker serves. Throws when `app` is not a ready broker. */
export function brokerSettings(app: string): BrokerSettings {
  const config = JSON.parse(fly(["config", "show", "--app", app])) as {
    env?: Record<string, string>;
    primary_region?: string;
  };
  const repo = config.env?.["GITHUB_REPO"];
  if (repo === undefined) {
    throw new Error(
      `${app} is not a tx-factory broker: it has no GITHUB_REPO setting.`,
    );
  }
  const secrets = fly(["secrets", "list", "--app", app]);
  const missing = BROKER_SECRETS.filter((name) => !secrets.includes(name));
  if (missing.length > 0) {
    throw new Error(`${app} has no ${missing.join(", ")} secret.`);
  }
  return { repo, region: config.primary_region ?? "iad" };
}

/** Deploys the published broker package as the app `app`. */
export async function deployBroker(options: {
  app: string;
  repo: string;
  owners: string;
  region: string;
  version: string;
}): Promise<void> {
  // A folder of its own: fly sends the folder it runs in to the builder.
  const dir = await mkdtemp(join(tmpdir(), "tx-broker-"));
  try {
    const toml = await readFile(flyFile("fly.toml"), "utf8");
    await writeFile(join(dir, "fly.toml"), fillFlyToml(toml, options));
    await copyFile(flyFile("Dockerfile"), join(dir, "Dockerfile"));
    flyShown(
      [
        "deploy",
        "--config",
        "fly.toml",
        "--build-arg",
        `VERSION=${options.version}`,
        // One machine, as fly.toml says: the box is its only caller.
        "--ha=false",
        "--yes",
      ],
      dir,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The status of a GET to the broker, or undefined when it can't be reached. */
export async function brokerStatus(
  url: string,
  path: string,
): Promise<number | undefined> {
  try {
    const response = await fetch(`${url}${path}`, {
      signal: AbortSignal.timeout(15_000),
    });
    await response.body?.cancel();
    return response.status;
  } catch {
    return undefined;
  }
}

/** The message in an error reply from a model API or from the broker. */
function errorMessage(body: string): string {
  try {
    const { error } = JSON.parse(body) as {
      error?: string | { message?: string };
    };
    return (typeof error === "string" ? error : error?.message) ?? body;
  } catch {
    return body;
  }
}

/**
 * Why the broker can't use a model API with the key it holds, in the API's
 * own words, or undefined when it can.
 */
export async function modelProblem(
  url: string,
  api: "anthropic" | "openai",
  token: string,
): Promise<string | undefined> {
  const name = api === "anthropic" ? "Anthropic" : "OpenAI";
  try {
    const response = await fetch(`${url}/${api}/v1/models`, {
      headers: {
        authorization: `Bearer ${token}`,
        // Anthropic refuses any request without it, whatever the key. The
        // broker passes it on but does not add it.
        ...(api === "anthropic" ? { "anthropic-version": "2023-06-01" } : {}),
      },
      signal: AbortSignal.timeout(15_000),
    });
    const body = await response.text();
    if (response.ok) {
      return undefined;
    }
    const said = `${name} answered ${String(response.status)}: ${errorMessage(body).slice(0, 300)}`;
    return response.status === 401 || response.status === 403
      ? said
      : `${said}\nThis may not be the key's fault. Enter the same key to try again.`;
  } catch (error) {
    return `The broker's ${name} check got no answer (${String(error)}). Enter the same key to try again.`;
  }
}

/** The arguments that run a command on the box, uploading files first. */
export function onBox(
  sprite: { name: string; org: string },
  command: string[],
  files: string[] = [],
  flags: string[] = [],
): string[] {
  return [
    "sprites",
    "exec",
    "--org",
    sprite.org,
    "--sprite",
    sprite.name,
    "--no-port-forward",
    ...flags,
    ...files.flatMap((file) => ["--file", `${flyFile(file)}:/tmp/${file}`]),
    "--",
    ...command,
  ];
}

/** Sets the box up for a project, up to a factory that is not on yet. */
export function setUpBox(
  sprite: { name: string; org: string },
  options: {
    repoUrl: string;
    brokerUrl: string;
    /** Left out when the box keeps the tokens it has. */
    tokens: BrokerTokens | undefined;
    onStep: (step: string) => void;
  },
): void {
  options.onStep("Connecting the box to the broker");
  const connect = ["bash", "/tmp/connect-broker.sh", options.brokerUrl];
  fly(
    onBox(
      sprite,
      options.tokens === undefined ? [...connect, "--keep-tokens"] : connect,
      ["connect-broker.sh"],
    ),
    options.tokens === undefined ? undefined : tokenLines(options.tokens),
  );
  options.onStep("Installing Docker, Node and the factory on the box");
  flyShown(
    onBox(
      sprite,
      ["bash", "/tmp/bootstrap.sh", `${options.repoUrl}.git`],
      ["bootstrap.sh"],
      // Without input, fly picks a long command up again after a dropped line.
      ["--no-stdin"],
    ),
  );
  fly(onBox(sprite, ["bash", `${BOX_SCRIPTS}/install-factory.sh`]));
}

/** Whether the box holds the tokens of the broker at `brokerUrl`. */
export function pairedWith(
  sprite: { name: string; org: string },
  brokerUrl: string,
): boolean {
  try {
    // The unit too: a box set up before connect-broker.sh has the URL there.
    const urls = fly(
      onBox(sprite, [
        "sudo",
        "cat",
        "/etc/tx-factory/broker",
        "/etc/systemd/system/factory.service",
      ]),
      undefined,
      true,
    );
    fly(onBox(sprite, ["sudo", "test", "-s", "/etc/tx-factory/agent-token"]));
    const found = /BROKER_URL=(\S+)/.exec(urls)?.[1];
    return found === brokerUrl;
  } catch {
    return false;
  }
}

/** Checkpoints a box in use, then moves its project aside for `repoUrl`. */
export function takeOverBox(
  sprite: { name: string; org: string },
  repoUrl: string,
): void {
  fly([
    "sprites",
    "checkpoint",
    "create",
    "--org",
    sprite.org,
    "--sprite",
    sprite.name,
    "--comment",
    `before ${repoUrl.replace("https://github.com/", "")}`,
  ]);
  fly(
    onBox(
      sprite,
      ["bash", "/tmp/set-aside.sh", `${repoUrl}.git`],
      ["set-aside.sh"],
    ),
  );
}

/** One poll in dry-run mode. Throws with the poll's log when it fails. */
export function smokeTest(sprite: { name: string; org: string }): void {
  const poll = ["sudo", "systemctl", "start", "factory-poll.service"];
  try {
    fly(onBox(sprite, poll));
  } catch (error) {
    let log = "";
    try {
      log = fly(
        onBox(sprite, [
          "sudo",
          "journalctl",
          "--unit=factory-poll",
          "--lines=30",
          "--no-pager",
        ]),
      );
    } catch {
      // The first error is the one to show.
    }
    throw new Error(`${String(error)}\n${log}`, { cause: error });
  }
}

/** Lets the factory act on GitHub, and polls every 5 minutes from now on. */
export function switchOn(sprite: { name: string; org: string }): void {
  fly(
    onBox(sprite, ["sudo", "tee", "/etc/tx-factory/env"]),
    "FACTORY_MODE=ship\n",
  );
  const target = ["--org", sprite.org, "--sprite", sprite.name];
  // A box that served another project has the automation already.
  const automations = fly(["sprites", "automations", "list", ...target]);
  if (automations.includes("factory-poll")) {
    return;
  }
  fly([
    "sprites",
    "automations",
    "create",
    ...target,
    "factory-poll",
    "--cron",
    "*/5 * * * *",
    "--exec",
    "--",
    "sudo",
    "systemctl",
    "start",
    "factory-poll.service",
  ]);
}
