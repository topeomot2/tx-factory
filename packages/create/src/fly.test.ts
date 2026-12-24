import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  brokerSettings,
  deployBroker,
  fillFlyToml,
  flyFile,
  flyName,
  flyNameProblem,
  flyOrgs,
  flyProblem,
  modelProblem,
  pairedWith,
  secretLines,
  setUpBox,
  smokeTest,
  switchOn,
  takeOverBox,
} from "./fly.ts";

const sprite = { name: "ada-shop-factory", org: "personal" };
const tokens = { orchestrator: "o".repeat(64), agent: "a".repeat(64) };

describe("flyName", () => {
  it("makes a valid Fly name from any GitHub login, within 63 characters", () => {
    expect(flyName("Ada", "shop", "broker")).toBe("ada-shop-broker");
    const long = flyName("a".repeat(39), "b".repeat(100), "broker");
    expect(long).toHaveLength(63);
    expect(flyNameProblem(long)).toBeUndefined();
    expect(flyNameProblem("Ada Shop")).toBeDefined();
  });
});

describe("secretLines", () => {
  it("keeps a key file on one line", () => {
    expect(secretLines({ KEY: "-----BEGIN-----\nabc\n-----END-----\n" })).toBe(
      "KEY=-----BEGIN-----\\nabc\\n-----END-----\n",
    );
  });
});

describe("fillFlyToml", () => {
  it("leaves no placeholder in the broker's fly.toml", async () => {
    const toml = fillFlyToml(await readFile(flyFile("fly.toml"), "utf8"), {
      app: "ada-shop-broker",
      repo: "ada/shop",
      owners: "ada",
      region: "yyz",
    });
    expect(toml).toContain('app = "ada-shop-broker"');
    expect(toml).toContain('GITHUB_REPO = "ada/shop"');
    expect(toml).toContain('OWNERS = "ada"');
    expect(toml).toContain('primary_region = "yyz"');
    expect(toml).not.toMatch(/^[^#]*\{\{/m);
  });
});

describe("modelProblem", () => {
  // A stand-in for the broker with Anthropic behind it: like Anthropic, it
  // refuses a bad key first, then a request without a version.
  const server = createServer((request, response) => {
    const reply = (status: number, body: unknown) => {
      response.statusCode = status;
      response.end(typeof body === "string" ? body : JSON.stringify(body));
    };
    const token = request.headers.authorization;
    if (token === "Bearer bad-key") {
      reply(401, { error: { message: "invalid x-api-key" } });
    } else if (token === "Bearer unreachable") {
      reply(502, { error: "could not reach Anthropic" });
    } else if (token === "Bearer not-json") {
      reply(503, "busy");
    } else if (
      request.url === "/anthropic/v1/models" &&
      request.headers["anthropic-version"] === undefined
    ) {
      reply(400, { error: { message: "anthropic-version: is required" } });
    } else {
      reply(200, { data: [] });
    }
  });
  let url = "";
  beforeEach(async () => {
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });
  afterEach(async () => {
    await new Promise((done) => server.close(done));
  });

  it("accepts a good key for either API", async () => {
    expect(await modelProblem(url, "anthropic", "good")).toBeUndefined();
    expect(await modelProblem(url, "openai", "good")).toBeUndefined();
  });

  it("says why a key was refused, in the API's words", async () => {
    expect(await modelProblem(url, "anthropic", "bad-key")).toBe(
      "Anthropic answered 401: invalid x-api-key",
    );
  });

  it("does not blame the key for any other failure", async () => {
    const unreachable = await modelProblem(url, "anthropic", "unreachable");
    expect(unreachable).toContain("502: could not reach Anthropic");
    expect(unreachable).toContain("may not be the key's fault");
    expect(await modelProblem(url, "openai", "not-json")).toContain(
      "OpenAI answered 503: busy",
    );
    expect(
      await modelProblem("http://127.0.0.1:1", "anthropic", "good"),
    ).toContain("got no answer");
  });
});

// A stand-in for fly that logs its arguments and input, one call per line.
describe.skipIf(process.platform === "win32")("with a fake fly", () => {
  const path = process.env["PATH"];
  let dir = "";
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "fake-fly-"));
    await writeFile(
      join(dir, "fly"),
      `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const input = fs.readFileSync(0, "utf8");
fs.appendFileSync(${JSON.stringify(join(dir, "log"))}, JSON.stringify({ args, input, files: fs.readdirSync(".") }) + "\\n");
const line = args.join(" ");
if (line === "orgs list --json") console.log('{"personal":"Ada","acme":"Acme"}');
if (line === "sprites --help") console.log("automations");
if (line.includes("start factory-poll") && fs.existsSync(${JSON.stringify(join(dir, "broken"))})) process.exit(1);
if (line.startsWith("config show --app good")) console.log('{"env":{"GITHUB_REPO":"ada/old"},"primary_region":"yyz"}');
if (line.startsWith("config show --app other")) console.log('{"env":{}}');
if (line.startsWith("secrets list")) console.log("GITHUB_APP_ID GITHUB_INSTALLATION_ID GITHUB_APP_PRIVATE_KEY ANTHROPIC_API_KEY" + (line.includes("keyless") ? "" : " OPENAI_API_KEY"));
if (line.startsWith("config show --app keyless")) console.log('{"env":{"GITHUB_REPO":"ada/old"}}');
if (line.includes("automations list") && fs.existsSync(${JSON.stringify(join(dir, "polls"))})) console.log("factory-poll");
if (line.includes("sudo cat")) { console.log("Environment=BROKER_URL=https://good.fly.dev"); process.exit(1); }
if (line.includes("journalctl")) console.log("the broker said 401");
`,
    );
    await chmod(join(dir, "fly"), 0o755);
    process.env["PATH"] = `${dir}:${path ?? ""}`;
  });
  afterEach(async () => {
    process.env["PATH"] = path;
    await rm(dir, { recursive: true, force: true });
  });

  async function calls() {
    const log = await readFile(join(dir, "log"), "utf8");
    return log
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as {
            args: string[];
            input: string;
            files: string[];
          },
      );
  }

  it("is ready when fly runs, knows Sprites and is signed in", () => {
    expect(flyProblem()).toBeUndefined();
    process.env["PATH"] = "/nowhere";
    expect(flyProblem()).toContain("not installed");
  });

  it("reads the organizations as slug and name", () => {
    expect(flyOrgs()).toEqual([
      { slug: "personal", name: "Ada" },
      { slug: "acme", name: "Acme" },
    ]);
  });

  it("deploys from a folder with only the image's two files", async () => {
    await deployBroker({
      app: "ada-shop-broker",
      repo: "ada/shop",
      owners: "ada",
      region: "iad",
      version: "1.2.3",
    });
    const [deploy] = await calls();
    expect(deploy?.files.sort()).toEqual(["Dockerfile", "fly.toml"]);
    expect(deploy?.args).toContain("VERSION=1.2.3");
  });

  it("sets up the box in order, with the tokens only on standard input", async () => {
    setUpBox(sprite, {
      repoUrl: "https://github.com/ada/shop",
      brokerUrl: "https://ada-shop-broker.fly.dev",
      tokens,
      onStep: () => undefined,
    });
    smokeTest(sprite);
    switchOn(sprite);
    const all = await calls();
    expect(
      all.map((c) => c.args.slice(c.args.indexOf("--") + 1).join(" ")),
    ).toEqual([
      "bash /tmp/connect-broker.sh https://ada-shop-broker.fly.dev",
      "bash /tmp/bootstrap.sh https://github.com/ada/shop.git",
      "bash /opt/tx-factory/node_modules/@tx-factory/orchestrator/sprite/install-factory.sh",
      "sudo systemctl start factory-poll.service",
      "sudo tee /etc/tx-factory/env",
      "sprites automations list --org personal --sprite ada-shop-factory",
      "sudo systemctl start factory-poll.service",
    ]);
    expect(all.at(0)?.input).toContain(tokens.orchestrator);
    expect(JSON.stringify(all.map((c) => c.args))).not.toContain(tokens.agent);
    expect(all.at(-3)?.input).toBe("FACTORY_MODE=ship\n");
    expect(all.at(-1)?.args).toContain("*/5 * * * *");
    for (const script of ["connect-broker.sh", "bootstrap.sh"]) {
      expect(existsSync(flyFile(script))).toBe(true);
    }
  });

  it("reads what a broker serves, and refuses an app that is not one", () => {
    expect(brokerSettings("good")).toEqual({ repo: "ada/old", region: "yyz" });
    expect(() => brokerSettings("other")).toThrow("not a tx-factory broker");
    expect(() => brokerSettings("keyless")).toThrow("no OPENAI_API_KEY secret");
  });

  it("knows a box by the broker in its files, even when one is missing", () => {
    expect(pairedWith(sprite, "https://good.fly.dev")).toBe(true);
    expect(pairedWith(sprite, "https://go.fly.dev")).toBe(false);
  });

  it("takes over a box: checkpoint first, its tokens kept, one automation", async () => {
    await writeFile(join(dir, "polls"), "");
    takeOverBox(sprite, "https://github.com/ada/shop");
    setUpBox(sprite, {
      repoUrl: "https://github.com/ada/shop",
      brokerUrl: "https://good.fly.dev",
      tokens: undefined,
      onStep: () => undefined,
    });
    switchOn(sprite);
    const lines = (await calls()).map((c) => c.args.join(" "));
    expect(lines[0]).toContain("checkpoint create");
    expect(lines[1]).toContain("set-aside.sh https://github.com/ada/shop.git");
    expect(lines[2]).toContain("https://good.fly.dev --keep-tokens");
    expect(lines.join("\n")).not.toContain("automations create");
  });

  it("shows the poll's log when the smoke test fails", async () => {
    await writeFile(join(dir, "broken"), "");
    expect(() => {
      smokeTest(sprite);
    }).toThrow("the broker said 401");
  });
});
