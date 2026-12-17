// What the CLI asks GitHub to create, as plain data: the two app
// manifests, the labels and the rulesets. No I/O here.

export type AppRole = "builder" | "reviewer";

/** GitHub limits an app's name to 34 characters. */
export function appName(owner: string, project: string, role: AppRole): string {
  const suffix = `-${role}`;
  const base = `${owner}-${project}`.slice(0, 34 - suffix.length);
  return `${base.replace(/-+$/, "")}${suffix}`;
}

/** Permissions each app gets: no more than its workflows use. */
export const APP_PERMISSIONS: Record<AppRole, Record<string, string>> = {
  builder: {
    contents: "write",
    pull_requests: "write",
    issues: "write",
    checks: "read",
    actions: "read",
    statuses: "read",
  },
  reviewer: {
    contents: "read",
    pull_requests: "write",
    checks: "write",
  },
};

/** The manifest GitHub's "create app from manifest" page reads. */
export function appManifest(
  name: string,
  role: AppRole,
  repoUrl: string,
  redirectUrl: string,
): Record<string, unknown> {
  return {
    name,
    url: repoUrl,
    description:
      role === "builder"
        ? "tx-factory builder: pushes branches, opens and merges factory PRs"
        : "tx-factory reviewer: reviews PRs and reports the Agent review check",
    public: false,
    redirect_url: redirectUrl,
    hook_attributes: { url: repoUrl, active: false },
    default_permissions: APP_PERMISSIONS[role],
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
    name: "factory:planned",
    color: "c5def5",
    description: "The planner opened the spec PR",
  },
  {
    name: "factory:build",
    color: "5319e7",
    description: "Run the tester and implementer on this PR",
  },
  {
    name: "factory:building",
    color: "d4c5f9",
    description: "The tester and implementer are working",
  },
  {
    name: "changes-requested",
    color: "e99695",
    description: "The Agent review asked for changes",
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

/** Checks reported by the project's own workflows (see factory.json merge.checks). */
export const ACTIONS_CHECKS = [
  "Check",
  "Locks",
  "Integration tests",
  "E2E tests",
  "Owner review",
  "Stryker (changed files)",
];

/** The three rulesets project-tx-ind runs with, for a new repo. */
export function rulesets(reviewerAppId: number): Record<string, unknown>[] {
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
            required_status_checks: [
              ...ACTIONS_CHECKS.map((context) => ({
                context,
                integration_id: GITHUB_ACTIONS_APP_ID,
              })),
              { context: "Agent review", integration_id: reviewerAppId },
            ],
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
