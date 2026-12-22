// What the CLI asks GitHub to create, as plain data: the builder app's
// manifest, the labels and the rulesets. No I/O here.

/** GitHub limits an app's name to 34 characters. */
export function appName(owner: string, project: string): string {
  const suffix = "-builder";
  const base = `${owner}-${project}`.slice(0, 34 - suffix.length);
  return `${base.replace(/-+$/, "")}${suffix}`;
}

/** What the builder app may do: no more than the broker asks for. */
export const APP_PERMISSIONS: Record<string, string> = {
  contents: "write",
  pull_requests: "write",
  issues: "write",
  checks: "read",
  metadata: "read",
};

/** A JSON file of a repo, as GitHub's contents API returns it. */
export function jsonFile(file: unknown): unknown {
  try {
    const { content } = file as { content: string };
    return JSON.parse(Buffer.from(content, "base64").toString("utf8"));
  } catch {
    return undefined;
  }
}

/** The builder app's slug in a repo's factory.json, as GitHub returns it. */
export function builderOf(file: unknown): string | undefined {
  const factory = jsonFile(file) as
    { agents?: { builder?: string } } | undefined;
  return /^([a-z0-9-]+)\[bot\]$/.exec(factory?.agents?.builder ?? "")?.[1];
}

export interface FactoryRepo {
  version: string;
  owners: string;
  builderSlug: string;
}

/** What the box and broker need from a v2 repo, or why it can't run there. */
export function factoryRepo(
  factoryFile: unknown,
  packageFile: unknown,
): FactoryRepo | string {
  const factory = jsonFile(factoryFile) as
    { approvers?: string[]; locked?: { planner?: unknown } } | undefined;
  const pkg = jsonFile(packageFile) as
    { devDependencies?: Record<string, string> } | undefined;
  const version = pkg?.devDependencies?.["@tx-factory/checks"] ?? "";
  const builderSlug = builderOf(factoryFile);
  if (factory === undefined || version === "") {
    return "it is not a tx-factory project (no factory.json, or no @tx-factory/checks in package.json)";
  }
  if (factory.locked?.planner === undefined) {
    return "it is still on factory v1. Merge its upgrade to v2 into the main branch first";
  }
  if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version)) {
    return `package.json must name an exact version of @tx-factory/checks, not ${version}`;
  }
  if (builderSlug === undefined || (factory.approvers ?? []).length === 0) {
    return "factory.json needs agents.builder and approvers";
  }
  return { version, owners: (factory.approvers ?? []).join(","), builderSlug };
}

/** The manifest GitHub's "create app from manifest" page reads. */
export function appManifest(
  name: string,
  repoUrl: string,
  redirectUrl: string,
): Record<string, unknown> {
  return {
    name,
    url: repoUrl,
    description:
      "tx-factory builder: pushes task branches, opens and merges factory PRs",
    public: false,
    redirect_url: redirectUrl,
    hook_attributes: { url: repoUrl, active: false },
    default_permissions: APP_PERMISSIONS,
    default_events: [],
  };
}

/** Where the manifest is posted: the user's or the organization's settings. */
export function manifestUrl(
  owner: string,
  isOrg: boolean,
  state: string,
): string {
  const base = isOrg
    ? `https://github.com/organizations/${owner}/settings/apps/new`
    : "https://github.com/settings/apps/new";
  return `${base}?state=${encodeURIComponent(state)}`;
}

/** A page that posts the manifest to GitHub as soon as it opens. */
export function manifestPage(
  action: string,
  manifest: Record<string, unknown>,
): string {
  const value = JSON.stringify(manifest)
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;");
  return `<!doctype html>
<html><body>
<p>Opening GitHub to create the app...</p>
<form id="f" method="post" action="${action}">
<input type="hidden" name="manifest" value="${value}">
<button type="submit">Continue to GitHub</button>
</form>
<script>document.getElementById("f").submit();</script>
</body></html>
`;
}

export interface Label {
  name: string;
  color: string;
  description: string;
}

export const LABELS: Label[] = [
  {
    name: "spec",
    color: "1d76db",
    description: "A spec issue for the owner to approve",
  },
  {
    name: "approved",
    color: "0e8a16",
    description: "The owner approved this spec; the factory starts",
  },
  {
    name: "resume",
    color: "0e8a16",
    description: "Owner: start a new attempt, or approve the plan",
  },
  {
    name: "stop",
    color: "b60205",
    description: "Owner: stop this task for good",
  },
  {
    name: "factory:working",
    color: "d4c5f9",
    description: "The factory is working on this",
  },
  {
    name: "autonomy:ask",
    color: "c5def5",
    description: "Owner: stop after the plan and wait for resume",
  },
  {
    name: "autonomy:review",
    color: "c5def5",
    description: "Owner: open the PR; the owner merges it",
  },
  {
    name: "autonomy:full",
    color: "c5def5",
    description: "Owner: merge the PR when green (needs autonomy:confirm-full)",
  },
  {
    name: "autonomy:confirm-full",
    color: "c5def5",
    description: "Owner: confirms autonomy:full on this issue",
  },
  {
    name: "owner-review",
    color: "fbca04",
    description: "The owner must approve before this merges",
  },
  {
    name: "needs-human",
    color: "b60205",
    description: "The factory stopped; a person must look",
  },
  {
    name: "digest",
    color: "bfdadc",
    description: "Weekly list of PRs merged without an approver",
  },
];

/** GitHub Actions' app ID, the source of every check the workflows report. */
export const GITHUB_ACTIONS_APP_ID = 15368;

/** Checks reported by the project's own workflows (also the broker's REQUIRED_CHECKS). */
export const ACTIONS_CHECKS = [
  "Check",
  "Locks",
  "Integration tests",
  "E2E tests",
  "Owner review",
  "Stryker (changed files)",
];

/** The three rulesets project-tx-ind runs with, for a new repo. */
export function rulesets(): Record<string, unknown>[] {
  const main = { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } };
  return [
    {
      name: "main: checks",
      target: "branch",
      enforcement: "active",
      bypass_actors: [],
      conditions: main,
      rules: [
        { type: "deletion" },
        { type: "non_fast_forward" },
        {
          type: "required_status_checks",
          parameters: {
            strict_required_status_checks_policy: false,
            do_not_enforce_on_create: false,
            required_status_checks: ACTIONS_CHECKS.map((context) => ({
              context,
              integration_id: GITHUB_ACTIONS_APP_ID,
            })),
          },
        },
      ],
    },
    {
      name: "main: review",
      target: "branch",
      enforcement: "active",
      bypass_actors: [],
      conditions: main,
      rules: [
        {
          type: "pull_request",
          parameters: {
            required_approving_review_count: 0,
            dismiss_stale_reviews_on_push: true,
            require_code_owner_review: false,
            require_last_push_approval: false,
            required_review_thread_resolution: false,
            allowed_merge_methods: ["merge", "squash", "rebase"],
          },
        },
      ],
    },
    {
      name: "spec branches",
      target: "branch",
      enforcement: "active",
      bypass_actors: [],
      conditions: { ref_name: { include: ["refs/heads/spec/*"], exclude: [] } },
      rules: [{ type: "non_fast_forward" }],
    },
  ];
}

interface Rule {
  type: string;
  parameters?: { required_status_checks?: { context: string }[] };
}

/**
 * The rules of a ruleset from factory v1 without its "Agent review" check,
 * which nothing reports in v2, or undefined when it does not require it.
 * Everything else the owner set stays.
 */
export function withoutAgentReview(ruleset: unknown): Rule[] | undefined {
  const { rules = [] } = ruleset as { rules?: Rule[] };
  const isAgentReview = (check: { context: string }) =>
    check.context === "Agent review";
  if (
    !rules.some((rule) =>
      rule.parameters?.required_status_checks?.some(isAgentReview),
    )
  ) {
    return undefined;
  }
  return rules.map((rule) => {
    const checks = rule.parameters?.required_status_checks;
    return checks === undefined
      ? rule
      : {
          ...rule,
          parameters: {
            ...rule.parameters,
            required_status_checks: checks.filter((c) => !isAgentReview(c)),
          },
        };
  });
}

/**
 * Whether GitHub enforces rulesets on the repo: always on public repos, on
 * private ones only on a paid plan. Undefined when the plan is unknown,
 * which is usual: GitHub hides the plan unless the token has the `user`
 * scope (or, for an organization, the caller is an owner).
 */
export function rulesetsEnforced(
  isPrivate: boolean,
  plan: string | undefined,
): boolean | undefined {
  if (!isPrivate) {
    return true;
  }
  return plan === undefined ? undefined : plan !== "free";
}

/**
 * The Node versions the factory runs on, as an engines range. The floors
 * come from its dependencies: Testcontainers needs 22.22, Babel (through
 * Stryker) needs 24.11 on Node 24, and Vitest skips odd majors before 26.
 * The code itself needs 22.18 (TypeScript without a flag).
 */
export const NODE_RANGE = "^22.22.0 || ^24.11.0 || >=26.0.0";

/** The lowest supported version of each supported major (26 and up: any). */
const NODE_FLOORS: Record<number, [number, number]> = {
  22: [22, 0],
  24: [11, 0],
};

/** Why this Node version can't run the factory, or undefined if it can. */
export function nodeProblem(version: string): string | undefined {
  const [major = 0, minor = 0, patch = 0] = version
    .replace(/^v/, "")
    .split(".")
    .map(Number);
  const floor = NODE_FLOORS[major];
  const ok =
    major >= 26 ||
    (floor !== undefined &&
      (minor > floor[0] || (minor === floor[0] && patch >= floor[1])));
  return ok
    ? undefined
    : `Node 22.22+, 24.11+ or 26+ is needed (this is ${version}).`;
}

/** An npm-safe project name: lowercase letters, digits and dashes. */
export function projectNameProblem(name: string): string | undefined {
  if (!/^[a-z0-9][a-z0-9-]{0,99}$/.test(name)) {
    return "Use lowercase letters, digits and dashes, starting with a letter or digit";
  }
  return undefined;
}
