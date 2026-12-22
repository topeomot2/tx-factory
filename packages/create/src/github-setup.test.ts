import { describe, expect, it } from "vitest";
import {
  ACTIONS_CHECKS,
  LABELS,
  appManifest,
  appName,
  builderOf,
  manifestPage,
  manifestUrl,
  nodeProblem,
  projectNameProblem,
  rulesets,
  rulesetsEnforced,
} from "./github-setup.ts";

describe("appName", () => {
  it("joins owner, project and builder", () => {
    expect(appName("ada", "shop")).toBe("ada-shop-builder");
  });

  it("stays within GitHub's 34 characters, without a dash before the role", () => {
    const name = appName("a-very-long-owner-name", "and-a-long-project");
    expect(name.length).toBeLessThanOrEqual(34);
    expect(name.endsWith("-builder")).toBe(true);
    expect(name).not.toContain("--");
  });
});

describe("appManifest", () => {
  it("asks only for what the broker uses, never workflows or administration", () => {
    const manifest = appManifest(
      "b",
      "https://github.com/a/b",
      "http://127.0.0.1:1/callback",
    );
    expect(manifest["default_permissions"]).toEqual({
      contents: "write",
      pull_requests: "write",
      issues: "write",
      checks: "read",
      metadata: "read",
    });
    expect(manifest["public"]).toBe(false);
    expect(manifest["hook_attributes"]).toEqual({
      url: "https://github.com/a/b",
      active: false,
    });
  });
});

describe("builderOf", () => {
  const file = (factory: unknown) => ({
    content: Buffer.from(JSON.stringify(factory)).toString("base64"),
  });

  it("reads the app's slug from a repo's factory.json, if it is there", () => {
    expect(builderOf(file({ agents: { builder: "tp-builder[bot]" } }))).toBe(
      "tp-builder",
    );
    expect(builderOf(file({}))).toBeUndefined();
    expect(builderOf(undefined)).toBeUndefined();
  });
});

describe("manifestUrl", () => {
  it("posts to the user's settings or the organization's", () => {
    expect(manifestUrl("ada", false, "s1")).toBe(
      "https://github.com/settings/apps/new?state=s1",
    );
    expect(manifestUrl("acme", true, "s2")).toBe(
      "https://github.com/organizations/acme/settings/apps/new?state=s2",
    );
  });
});

describe("manifestPage", () => {
  it("escapes the manifest so it cannot break out of the attribute", () => {
    const page = manifestPage("https://github.com/x", { name: '"><script>' });
    expect(page).not.toContain('"><script>');
    expect(page).toContain("&lt;script>");
  });
});

describe("rulesets", () => {
  it("requires every Actions check, with no bypass", () => {
    const [checks] = rulesets();
    expect(checks?.["name"]).toBe("main: checks");
    expect(checks?.["bypass_actors"]).toEqual([]);
    const rules = checks?.["rules"] as {
      type: string;
      parameters?: {
        required_status_checks: { context: string; integration_id: number }[];
      };
    }[];
    const required =
      rules.find((r) => r.type === "required_status_checks")?.parameters
        ?.required_status_checks ?? [];
    expect(required.map((r) => r.context)).toEqual(ACTIONS_CHECKS);
  });

  it("names the three rulesets project-tx-ind uses", () => {
    expect(rulesets().map((r) => r["name"])).toEqual([
      "main: checks",
      "main: review",
      "spec branches",
    ]);
  });
});

describe("rulesetsEnforced", () => {
  it("is false only for a private repo on the free plan", () => {
    expect(rulesetsEnforced(false, "free")).toBe(true);
    expect(rulesetsEnforced(true, "pro")).toBe(true);
    expect(rulesetsEnforced(true, "free")).toBe(false);
    expect(rulesetsEnforced(true, undefined)).toBeUndefined();
    expect(rulesetsEnforced(false, undefined)).toBe(true);
  });
});

describe("LABELS", () => {
  it("has every label the factory reads or sets, once", () => {
    const names = LABELS.map((l) => l.name);
    // GitHub refuses a label with a longer description.
    expect(LABELS.filter((l) => l.description.length > 100)).toEqual([]);
    expect(new Set(names).size).toBe(names.length);
    for (const used of [
      "spec",
      "approved",
      "resume",
      "stop",
      "factory:working",
      "autonomy:ask",
      "autonomy:review",
      "autonomy:full",
      "autonomy:confirm-full",
      "owner-review",
      "needs-human",
      "digest",
    ]) {
      expect(names).toContain(used);
    }
  });
});

describe("projectNameProblem", () => {
  it("accepts npm-safe names and rejects others", () => {
    expect(projectNameProblem("my-app2")).toBeUndefined();
    expect(projectNameProblem("My App")).toBeDefined();
    expect(projectNameProblem("-x")).toBeDefined();
    expect(projectNameProblem("")).toBeDefined();
  });
});

describe("nodeProblem", () => {
  it("accepts the minimum and anything newer", () => {
    expect(nodeProblem("22.22.0")).toBeUndefined();
    expect(nodeProblem("24.11.0")).toBeUndefined();
    expect(nodeProblem("v26.15.0")).toBeUndefined();
    expect(nodeProblem("27.1.0")).toBeUndefined();
  });

  it("rejects anything older", () => {
    expect(nodeProblem("22.21.1")).toContain("22.21.1");
    expect(nodeProblem("23.11.0")).toBeDefined();
    expect(nodeProblem("24.10.0")).toBeDefined();
    expect(nodeProblem("25.2.0")).toBeDefined();
    expect(nodeProblem("20.19.0")).toBeDefined();
  });
});
