import { accessSync, constants } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseEnv, parseFactory } from "./config.ts";

const manifest = (orchestrator?: unknown) => ({
  agents: { builder: "acme-builder[bot]" },
  locked: { planner: ["docs/**"], implementer: ["specs/modules/**"] },
  review: { minBlockerConfidence: 0.8 },
  ...(orchestrator === undefined ? {} : { orchestrator }),
});

describe("factory.json", () => {
  it("has a default for every setting", () => {
    const { settings, bot, locked, minBlockerConfidence } =
      parseFactory(manifest());
    expect(bot).toBe("acme-builder[bot]");
    expect(locked).toEqual(["docs/**", "specs/modules/**"]);
    expect(minBlockerConfidence).toBe(0.8);
    expect(settings).toMatchObject({
      autonomy: "review",
      effort: {
        planner: "medium",
        critic: "medium",
        implementer: "medium",
        reviewer: "medium",
      },
      minutes: 120,
      budgetUsd: 25,
    });
    // The checkers are another model family than the agents that write.
    expect(settings.models.reviewer).toBe("gpt-6.2-sol");
    expect(settings.models.critic).toBe("gpt-6.2-sol");
    expect(settings.models.planner).toBe("claude-opus-5-5");
    expect(settings.maxTasks).toBeUndefined();
    expect(settings.maxHeavy).toBeUndefined();
  });

  it("needs the builder app's login, which commits are made as", () => {
    expect(() => parseFactory({ ...manifest(), agents: {} })).toThrow(
      "builder",
    );
  });

  it("refuses a setting it does not know, so a typo is not ignored", () => {
    expect(() => parseFactory(manifest({ maxTask: 1 }))).toThrow("maxTask");
    expect(() => parseFactory(manifest({ maxTasks: 0 }))).toThrow();
  });

  it("keeps the critic from the planner, and the reviewer from the implementer", () => {
    const same = (a: string, b: string) => () =>
      parseFactory(manifest({ models: { [a]: "m", [b]: "m" } }));
    expect(same("planner", "critic")).toThrow("critic and planner");
    expect(same("implementer", "reviewer")).toThrow("reviewer and implementer");
    expect(same("planner", "reviewer")).not.toThrow();
  });

  it("takes one effort for every role, or one per role", () => {
    expect(parseFactory(manifest({ effort: "high" })).settings.effort).toEqual({
      planner: "high",
      critic: "high",
      implementer: "high",
      reviewer: "high",
    });
    expect(
      parseFactory(manifest({ effort: { critic: "xhigh" } })).settings.effort,
    ).toEqual({
      planner: "medium",
      critic: "xhigh",
      implementer: "medium",
      reviewer: "medium",
    });
    expect(() =>
      parseFactory(manifest({ effort: { judge: "high" } })),
    ).toThrow();
    expect(() => parseFactory(manifest({ effort: "extreme" }))).toThrow();
  });

  it("refuses the old two-planner settings", () => {
    expect(() =>
      parseFactory(manifest({ models: { plannerB: "claude-sonnet-5-5" } })),
    ).toThrow("plannerB");
  });
});

describe("the environment", () => {
  const good = {
    FACTORY_STATE_DIR: "/state",
    FACTORY_REPO_DIR: "/repo",
    BROKER_URL: "https://broker.test/",
    CREDENTIALS_DIRECTORY: "/creds",
  };
  const read = (path: string) => `${path}-${"x".repeat(32)}\n`;

  it("starts in dry-run mode, with the tokens from their files", () => {
    const env = parseEnv(good, read);
    expect(env).toEqual({
      mode: "dry-run",
      stateDir: "/state",
      repoDir: "/repo",
      brokerUrl: "https://broker.test",
      orchestratorToken: `/creds/orchestrator-token-${"x".repeat(32)}`,
      agentToken: `/creds/agent-token-${"x".repeat(32)}`,
      spriteEnv: undefined,
      codex: env.codex,
    });
  });

  it("names every bad variable", () => {
    const bad = { ...good, FACTORY_MODE: "live", FACTORY_STATE_DIR: "state" };
    expect(() => parseEnv(bad, read)).toThrow(
      /FACTORY_MODE[\s\S]*FACTORY_STATE_DIR/,
    );
  });

  it("runs the Codex this package depends on", () => {
    const { codex } = parseEnv(good, read);
    expect(() => {
      accessSync(codex, constants.X_OK);
    }).not.toThrow();
  });

  it("takes another Codex program", () => {
    expect(parseEnv({ ...good, FACTORY_CODEX: "/opt/codex" }, read).codex).toBe(
      "/opt/codex",
    );
  });

  it("refuses an empty token", () => {
    expect(() => parseEnv(good, () => "\n")).toThrow(
      "orchestrator-token credential is empty",
    );
  });
});
