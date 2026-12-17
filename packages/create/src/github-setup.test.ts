import { describe, expect, it } from "vitest";
import {
  ACTIONS_CHECKS,
  LABELS,
  appManifest,
  appName,
  manifestPage,
  manifestUrl,
  nodeProblem,
  projectNameProblem,
  rulesets,
  rulesetsEnforced,
} from "./github-setup.ts";

describe("appName", () => {
  it("joins owner, project and role", () => {
    expect(appName("ada", "shop", "builder")).toBe("ada-shop-builder");
  });

  it("stays within GitHub's 34 characters, without a dash before the role", () => {
    const name = appName(
      "a-very-long-owner-name",
      "and-a-long-project",
      "reviewer",
    );
    expect(name.length).toBeLessThanOrEqual(34);
    expect(name.endsWith("-reviewer")).toBe(true);
    expect(name).not.toContain("--");
  });
});

describe("appManifest", () => {
  it("gives the reviewer no issue or content write access", () => {
    const manifest = appManifest(
      "r",
      "reviewer",
      "https://github.com/a/b",
      "http://127.0.0.1:1/callback",
    );
    expect(manifest["default_permissions"]).toEqual({
      contents: "read",
      pull_requests: "write",
      checks: "write",
    });
    expect(manifest["public"]).toBe(false);
    expect(manifest["hook_attributes"]).toEqual({
      url: "https://github.com/a/b",
      active: false,
    });
  });

  it("never lets the builder change workflows or administration", () => {
    const manifest = appManifest("b", "builder", "u", "r");
    const permissions = manifest["default_permissions"] as Record<
      string,
      string
    >;
    expect(permissions["workflows"]).toBeUndefined();
    expect(permissions["administration"]).toBeUndefined();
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
  it("requires every Actions check plus the reviewer app's Agent review, with no bypass", () => {
    const [checks] = rulesets(4242);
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
    expect(required.map((r) => r.context)).toEqual([
      ...ACTIONS_CHECKS,
      "Agent review",
    ]);
    expect(required.at(-1)?.integration_id).toBe(4242);
  });

  it("names the three rulesets project-tx-ind uses", () => {
    expect(rulesets(1).map((r) => r["name"])).toEqual([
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
  it("has every label the workflows use, once", () => {
    const names = LABELS.map((l) => l.name);
    expect(new Set(names).size).toBe(names.length);
    for (const used of [
      "spec",
      "approved",
      "factory:build",
      "factory:building",
      "changes-requested",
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
