import { createPrivateKey, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { normalizePem, parseEnv } from "./config.ts";

const { privateKey: PEM } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

const valid = {
  GITHUB_REPO: "o/r",
  GITHUB_APP_ID: "1",
  GITHUB_INSTALLATION_ID: "2",
  GITHUB_APP_PRIVATE_KEY: PEM.trim().replace(/\n/g, "\\n"),
  ANTHROPIC_API_KEY: "sk-ant-x",
  BROKER_ORCHESTRATOR_TOKEN: "o".repeat(32),
  BROKER_AGENT_TOKEN: "a".repeat(32),
  OWNERS: "owner, other ",
  REQUIRED_CHECKS: "Check,Locks",
};

describe("parseEnv", () => {
  it("reads lists, unescapes the key and fills defaults", () => {
    const env = parseEnv(valid);
    expect(env.OWNERS).toEqual(["owner", "other"]);
    expect(env.REQUIRED_CHECKS).toEqual(["Check", "Locks"]);
    expect(env.GITHUB_APP_PRIVATE_KEY).toBe(PEM);
    expect(env.PORT).toBe(8787);
    expect(env.BASE_BRANCH).toBe("main");
    expect(env.PUSH_PREFIXES).toEqual(["task", "wip", "shadow"]);
    expect(env.PR_PREFIXES).toEqual(["task"]);
    expect(env.BOT_LABELS).toEqual(["needs-human", "factory:working"]);
    expect(env.MAX_TIME_MINUTES).toBe(720);
    expect(env.MAX_BUDGET_USD).toBe(200);
    expect(env.ANTHROPIC_UPSTREAM).toBe("https://api.anthropic.com");
    expect(env.OPENAI_UPSTREAM).toBe("https://api.openai.com");
    expect(env.OPENAI_API_KEY).toBeUndefined();
  });

  it("takes an optional OpenAI key, trimmed, and refuses one with spaces", () => {
    expect(
      parseEnv({ ...valid, OPENAI_API_KEY: " sk-x \n" }).OPENAI_API_KEY,
    ).toBe("sk-x");
    expect(() => parseEnv({ ...valid, OPENAI_API_KEY: "sk x" })).toThrow(
      /OPENAI_API_KEY/,
    );
  });

  it("accepts multi-digit ids and longer names", () => {
    const env = parseEnv({
      ...valid,
      GITHUB_REPO: "owner-1/repo.name",
      GITHUB_APP_ID: "12345",
      GITHUB_INSTALLATION_ID: "67890",
    });
    expect(env.GITHUB_REPO).toBe("owner-1/repo.name");
    expect(env.GITHUB_API).toBe("https://api.github.com");
    expect(env.GITHUB_GIT).toBe("https://github.com");
  });

  it("drops empty items from lists", () => {
    expect(parseEnv({ ...valid, OWNERS: "a,,b," }).OWNERS).toEqual(["a", "b"]);
  });

  it("refuses short tokens and names the variable, not the value", () => {
    expect(() =>
      parseEnv({ ...valid, BROKER_AGENT_TOKEN: "short-secret" }),
    ).toThrow(/BROKER_AGENT_TOKEN: must be at least 32 characters/);
    expect(() =>
      parseEnv({ ...valid, BROKER_AGENT_TOKEN: "short-secret" }),
    ).not.toThrow(/short-secret/);
  });

  it("refuses the same token for agents and the orchestrator", () => {
    expect(() =>
      parseEnv({
        ...valid,
        BROKER_AGENT_TOKEN: valid.BROKER_ORCHESTRATOR_TOKEN,
      }),
    ).toThrow(/must differ/);
  });

  it.each([
    ["GITHUB_REPO", "not-a-repo"],
    ["GITHUB_REPO", "o/r/x"],
    ["GITHUB_REPO", "/o/r"],
    ["GITHUB_APP_ID", "1a"],
    ["GITHUB_APP_ID", "a1"],
    ["GITHUB_INSTALLATION_ID", "2x"],
    ["GITHUB_INSTALLATION_ID", "x2"],
    ["GITHUB_APP_ID", "abc"],
    ["GITHUB_APP_PRIVATE_KEY", "nope"],
    ["OWNERS", " , "],
    ["REQUIRED_CHECKS", ""],
  ])("refuses a bad %s", (name, value) => {
    expect(() => parseEnv({ ...valid, [name]: value })).toThrow(name);
  });

  it("trims the Anthropic key", () => {
    expect(
      parseEnv({ ...valid, ANTHROPIC_API_KEY: "  sk-ant-x\n" })
        .ANTHROPIC_API_KEY,
    ).toBe("sk-ant-x");
  });

  it.each(["sk-ant\u00a0x", "sk ant", "sk-ant-\u200bx", ""])(
    "refuses an Anthropic key that cannot go in a header: %j",
    (key) => {
      expect(() => parseEnv({ ...valid, ANTHROPIC_API_KEY: key })).toThrow(
        "ANTHROPIC_API_KEY: must be printable ASCII with no spaces",
      );
    },
  );

  it("repairs a private key whose line breaks became spaces", () => {
    const oneLine = PEM.trim().replace(/\n/g, " ");
    const env = parseEnv({ ...valid, GITHUB_APP_PRIVATE_KEY: oneLine });
    expect(env.GITHUB_APP_PRIVATE_KEY).toBe(PEM);
    expect(() => createPrivateKey(env.GITHUB_APP_PRIVATE_KEY)).not.toThrow();
  });

  it("refuses a private key that cannot be read", () => {
    expect(() =>
      parseEnv({
        ...valid,
        GITHUB_APP_PRIVATE_KEY:
          "-----BEGIN RSA PRIVATE KEY-----\nnotakey\n-----END RSA PRIVATE KEY-----",
      }),
    ).toThrow("GITHUB_APP_PRIVATE_KEY: is not a readable private key");
  });

  it("refuses a missing key", () => {
    const rest: Record<string, string> = { ...valid };
    delete rest["ANTHROPIC_API_KEY"];
    expect(() => parseEnv(rest)).toThrow("ANTHROPIC_API_KEY");
  });
});

describe("normalizePem", () => {
  it("keeps a well-formed key as it is", () => {
    expect(normalizePem(PEM)).toBe(PEM);
  });
  it("turns \\n escapes into line breaks", () => {
    expect(normalizePem(PEM.replace(/\n/g, "\\n"))).toBe(PEM);
  });
  it("leaves text with no PEM armour alone, trimmed", () => {
    expect(normalizePem("  not a key  ")).toBe("not a key");
  });
  it("wraps the body at 64 characters", () => {
    const body = "A".repeat(130);
    expect(
      normalizePem(`-----BEGIN X KEY----- ${body} -----END X KEY-----`),
    ).toBe(
      `-----BEGIN X KEY-----\n${"A".repeat(64)}\n${"A".repeat(64)}\nAA\n-----END X KEY-----\n`,
    );
  });
});
