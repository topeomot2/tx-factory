#!/usr/bin/env node
// npm create @tx-factory@next: asks a few questions, then creates a GitHub
// repo with the whole factory set up and files its first spec issue.
// Run with --dry-run to only write the project folder and check it.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import * as p from "@clack/prompts";
import { createApp, installedOn } from "./apps.ts";
import {
  LABELS,
  appName,
  nodeProblem,
  projectNameProblem,
  rulesets,
  rulesetsEnforced,
} from "./github-setup.ts";
import {
  api,
  gh,
  inUserShell,
  probe,
  openBrowser,
  scopes,
  setSecret,
  setVariable,
  tryApi,
} from "./gh.ts";
import { mitLicense, readme, writeTemplate } from "./template.ts";

const dryRun = process.argv.includes("--dry-run");
const skipScopeCheck = process.argv.includes("--skip-scope-check");
// --factory-version pins other @tx-factory/* versions, e.g. to test this
// CLI against packages already on npm.
const pinAt = process.argv.indexOf("--factory-version");
const version = (
  JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { version: string }
).version;

/** Tools that only start through the shell on this machine (see probe). */
const viaShell = new Set<string>();

function run(command: string, args: string[], cwd: string, env = {}): void {
  try {
    const [file, argv] = viaShell.has(command)
      ? inUserShell(command, args)
      : [command, args];
    execFileSync(file, argv, {
      cwd,
      stdio: "inherit",
      env: { ...process.env, ...env },
    });
  } catch {
    stop(
      `\`${command} ${args.join(" ")}\` failed in ${cwd}. See the output above.`,
    );
  }
}

/** What this run made on GitHub and on disk, for the clean-up note. */
const made: string[] = [];

function stop(message: string): never {
  p.cancel(
    made.length === 0
      ? message
      : `${message}\n\nThis run already made these. Delete them before running it again:\n` +
          made.map((m) => `  - ${m}`).join("\n"),
  );
  process.exit(1);
}

// Anything unexpected still ends with the clean-up note, not a stack trace.
for (const event of ["uncaughtException", "unhandledRejection"] as const) {
  process.on(event, (error: unknown) => {
    stop(
      `Something went wrong: ${error instanceof Error ? error.message : String(error)}`,
    );
  });
}

function answer<T>(value: T): Exclude<T, symbol> {
  if (p.isCancel(value)) {
    stop("Cancelled. Nothing more was changed.");
  }
  return value as Exclude<T, symbol>;
}

async function wait(ms: number): Promise<void> {
  await new Promise((done) => setTimeout(done, ms));
}

p.intro(`@tx-factory/create ${version}${dryRun ? " (dry run)" : ""}`);

// 1. Preflight
for (const tool of ["git", "pnpm", "gh"]) {
  const found = probe(tool);
  if (found.state === "missing") {
    stop(`${tool} is not installed. Install it and run this again.`);
  }
  if (found.state === "broken") {
    // It exists, so carry on: a later step shows a clearer error if it
    // really can't run.
    p.log.warn(`\`${tool} --version\` failed:\n${found.output}`);
  }
  if (found.state === "ok" && found.shell) {
    viaShell.add(tool);
  }
}
const nodeIssue = nodeProblem(process.versions.node);
if (nodeIssue !== undefined) {
  stop(nodeIssue);
}
let login = "you";
if (!dryRun) {
  try {
    login = (api("GET", "/user") as { login: string }).login;
  } catch {
    stop("gh is not signed in. Run `gh auth login`, then run this again.");
  }
  const granted = scopes();
  const missing = ["repo", "workflow"].filter((s) => !granted.includes(s));
  if (granted.length === 0) {
    p.log.warn(
      "Couldn't read gh's scopes (GH_TOKEN, GITHUB_TOKEN or a fine-grained token?). " +
        "Carrying on; it needs repo and workflow access.",
    );
  } else if (missing.length > 0 && !skipScopeCheck) {
    stop(
      `gh is signed in as ${login} with scopes: ${granted.join(", ")}.\n` +
        `It also needs: ${missing.join(", ")}. Run: gh auth refresh -h github.com -s ${missing.join(",")}\n` +
        "(If `gh auth status` already lists them, rerun with --skip-scope-check.)",
    );
  }
}

// 2. Questions
const name = answer(
  await p.text({
    message: "Project name",
    placeholder: "my-app",
    validate: (v) => projectNameProblem(v ?? ""),
  }),
);
if (existsSync(resolve(name))) {
  stop(`./${name} already exists here. Pick another name or remove it first.`);
}
const orgs = dryRun
  ? []
  : (api("GET", "/user/orgs") as { login: string }[]).map((o) => o.login);
const owner =
  orgs.length === 0
    ? login
    : answer(
        await p.select({
          message: "Where on GitHub",
          options: [login, ...orgs].map((o) => ({ value: o, label: o })),
          initialValue: login,
        }),
      );
const isOrg = owner !== login;
if (!dryRun && tryApi("GET", `/repos/${owner}/${name}`) !== undefined) {
  stop(`github.com/${owner}/${name} already exists. Pick another name.`);
}
const visibility = answer(
  await p.select({
    message: "Visibility",
    options: [
      { value: "public", label: "Public" },
      { value: "private", label: "Private" },
    ],
    initialValue: "public",
  }),
);
const isPrivate = visibility === "private";
// GitHub only shows the plan to a token with the `user` scope (or an org
// owner), so it is often unknown.
const plan = dryRun
  ? undefined
  : (
      tryApi("GET", isOrg ? `/orgs/${owner}` : "/user") as
        { plan?: { name?: string } } | undefined
    )?.plan?.name;
const enforced = rulesetsEnforced(isPrivate, plan);
if (enforced === undefined) {
  p.note(
    "GitHub doesn't show your plan to this login. On GitHub Free, rulesets\n" +
      "are not enforced on private repos, so required checks won't block\n" +
      "merges. The CLI will try to create them and tell you if GitHub refuses.",
    "Heads up",
  );
}
if (enforced === false) {
  p.note(
    "Rulesets are not enforced on private repos on GitHub Free, so required\n" +
      "checks will not block merges until you upgrade (Pro or Team). The\n" +
      "factory still works; only main's protection is missing.",
    "Heads up",
  );
  if (
    !answer(
      await p.confirm({ message: "Continue with a private repo anyway?" }),
    )
  ) {
    stop("Stopped. Run it again and choose Public, or upgrade the plan first.");
  }
}
const idea = answer(
  await p.text({
    message: "First feature, in a sentence or two (Enter to skip)",
    placeholder: "A health check endpoint that says the app is up",
    defaultValue: "",
  }),
);

const repo = `${owner}/${name}`;
const repoUrl = `https://github.com/${repo}`;
const dir = resolve(name);

const builderName = appName(owner, name, "builder");
const reviewerName = appName(owner, name, "reviewer");

// 2b. Readiness: everything the run needs, checked before anything is
// made, so it can't stop halfway for a reason known up front.
if (!dryRun) {
  const problems: string[] = [];
  // `git var` fails exactly when a commit would, for want of a name or email.
  for (const ident of ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"]) {
    try {
      execFileSync("git", ["var", ident], { stdio: "pipe" });
    } catch {
      problems.push(
        'git has no name or email, so the first commit would fail. Run: git config --global user.name "Your Name" and git config --global user.email "you@example.com"',
      );
      break;
    }
  }
  if (isOrg) {
    const membership = tryApi("GET", `/user/memberships/orgs/${owner}`) as
      { role?: string; state?: string } | undefined;
    if (membership?.state !== "active" || membership.role !== "admin") {
      problems.push(
        `You are not an owner of ${owner}. Creating its repo and GitHub Apps needs an owner.`,
      );
    }
  }
  for (const appSlug of [builderName, reviewerName]) {
    if (tryApi("GET", `/apps/${appSlug}`) !== undefined) {
      problems.push(
        `A GitHub App named ${appSlug} already exists (app names are unique on GitHub). ` +
          `If it's left from an earlier run, delete it at https://github.com/settings/apps/${appSlug}/advanced.`,
      );
    }
  }
  try {
    const base = process.env["GITHUB_API_URL"] ?? "https://api.github.com";
    const response = await fetch(`${base}/zen`, {
      headers: { "user-agent": "tx-factory-create" },
    });
    if (!response.ok && response.status !== 403) {
      problems.push(
        `Node can't reach ${base} (HTTP ${String(response.status)}).`,
      );
    }
  } catch (error) {
    problems.push(
      `Node can't reach the GitHub API, which it needs to see the app installs: ${String(error)}`,
    );
  }
  if (problems.length > 0) {
    stop(
      `Nothing was created. Fix these first:\n${problems.map((x) => `  - ${x}`).join("\n")}`,
    );
  }
  p.log.success(
    `Ready: gh has repo and workflow access as ${login}, ${owner === login ? "your account" : `you own ${owner}`}, ` +
      "the repo and app names are free, git can commit, and the GitHub API is reachable.",
  );
}

// 3. Files
const s = p.spinner();
s.start("Writing the project");
await writeTemplate(dir, {
  name,
  owner: login,
  // Final slugs come from GitHub; fixed below if GitHub changed them.
  builderSlug: builderName,
  reviewerSlug: reviewerName,
  factoryVersion: pinAt === -1 ? version : (process.argv[pinAt + 1] ?? version),
});
// The project (and its CI) uses the Node that created it.
writeFileSync(resolve(dir, ".nvmrc"), `${process.versions.node}\n`);
writeFileSync(resolve(dir, "README.md"), readme(name, repo));
writeFileSync(
  resolve(dir, "LICENSE"),
  mitLicense(owner, new Date().getFullYear()),
);
s.stop("Project written");
made.push(`the folder ${dir}`);

// git first: "prepare" installs the lefthook hooks, which needs a repo.
run("git", ["init", "-q", "-b", "main"], dir);
s.start("Installing and checking (pnpm install, pnpm check)");
run("pnpm", ["install"], dir);
run("pnpm", ["check"], dir);
s.stop("Installed and checked");

if (dryRun) {
  p.outro(`Dry run done: ${dir}. Nothing was created on GitHub.`);
  process.exit(0);
}

// 4. Repo and first commit
s.start(`Creating ${repo}`);
api("POST", isOrg ? `/orgs/${owner}/repos` : "/user/repos", {
  name,
  private: isPrivate,
  delete_branch_on_merge: true,
  allow_auto_merge: false,
});
s.stop(`Created ${repoUrl}`);
made.push(
  `the repo: ${repoUrl}/settings (Danger Zone, Delete this repository)`,
);

// 5 and 6. Apps, from manifests, then installed on the repo
const apps: Record<
  "builder" | "reviewer",
  { id: number; slug: string; pem: string }
> = {
  builder: { id: 0, slug: "", pem: "" },
  reviewer: { id: 0, slug: "", pem: "" },
};
for (const role of ["builder", "reviewer"] as const) {
  p.note(
    `GitHub will show a prefilled page for the ${role} app. Check it and click\n` +
      "Create GitHub App. The ID and key come back here and are stored as\n" +
      "secrets; you never copy them.",
    `${role} app`,
  );
  const app = await createApp({
    owner,
    isOrg,
    name: role === "builder" ? builderName : reviewerName,
    role,
    repoUrl,
    onUrl: (url, opened) => {
      p.log.info(
        opened ? `Opened ${url}` : `Open this in your browser: ${url}`,
      );
    },
  });
  const ROLE = role.toUpperCase();
  setSecret(repo, `FACTORY_${ROLE}_APP_ID`, String(app.id));
  setSecret(repo, `FACTORY_${ROLE}_PRIVATE_KEY`, app.pem);
  apps[role] = { id: app.id, slug: app.slug, pem: app.pem };
  made.push(
    `the ${role} app: ${
      isOrg
        ? `https://github.com/organizations/${owner}/settings/apps/${app.slug}/advanced`
        : `https://github.com/settings/apps/${app.slug}/advanced`
    } (Delete GitHub App)`,
  );
  p.log.success(`${app.slug} created; its ID and key are stored as secrets`);
}

for (const role of ["builder", "reviewer"] as const) {
  const { slug } = apps[role];
  const url = `https://github.com/apps/${slug}/installations/new`;
  p.log.info(
    `${openBrowser(url) ? "Opened" : "Open"} ${url}\nChoose ${repo} (or all repositories) and click Install.`,
  );
  s.start(`Waiting for ${slug} to be installed on ${repo}`);
  for (;;) {
    let installed = false;
    try {
      installed = await installedOn(apps[role], repo);
    } catch (error) {
      // A network blip or a GitHub error: say so and keep waiting.
      s.message(`Still waiting for ${slug} (${String(error).slice(0, 120)})`);
    }
    if (installed) {
      break;
    }
    await wait(5000);
  }
  s.stop(`${slug} installed`);
}

// factory.json names the apps by their final slugs.
const manifestPath = resolve(dir, "factory.json");
const factory = readFileSync(manifestPath, "utf8")
  .replace(`${builderName}[bot]`, `${apps.builder.slug}[bot]`)
  .replace(`${reviewerName}[bot]`, `${apps.reviewer.slug}[bot]`);
writeFileSync(manifestPath, factory);

s.start("Committing and pushing main");
run("git", ["add", "-A"], dir);
// The one commit and push made without hooks: the hooks forbid adding
// locked files to main and pushing to main, which only this seed may do.
run("git", ["commit", "-q", "-m", "Start the project from tx-factory"], dir, {
  LEFTHOOK: "0",
});
run("git", ["remote", "add", "origin", `${repoUrl}.git`], dir);
// Push with gh's login, whatever git's own credential setup is.
run(
  "git",
  [
    "-c",
    "credential.https://github.com.helper=",
    "-c",
    "credential.https://github.com.helper=!gh auth git-credential",
    "push",
    "-q",
    "-u",
    "origin",
    "main",
  ],
  dir,
  { LEFTHOOK: "0" },
);
s.stop("main pushed");
// From here on the project is usable; a failed step can be redone by hand.
made.length = 0;

// 7. Engine keys and settings
p.note(
  "The planner, tester and implementer run Claude Code; the reviewer runs\n" +
    "Codex (a different vendor). Keys go straight to repo secrets.",
  "Agent keys",
);
const claude = answer(
  await p.password({
    message: "Claude Code token (from `claude setup-token`)",
  }),
);
setSecret(repo, "CLAUDE_CODE_OAUTH_TOKEN", claude);
const openai = answer(await p.password({ message: "OpenAI API key" }));
setSecret(repo, "OPENAI_API_KEY", openai);
setVariable(repo, "FACTORY_ENABLED", "false");

s.start("Labels and rulesets");
for (const label of LABELS) {
  tryApi("POST", `/repos/${repo}/labels`, label);
}
let rulesetsMade = 0;
let rulesetError = "";
if (enforced !== false) {
  for (const ruleset of rulesets(apps.reviewer.id)) {
    try {
      api("POST", `/repos/${repo}/rulesets`, ruleset);
      rulesetsMade++;
    } catch (error) {
      rulesetError = error instanceof Error ? error.message : String(error);
    }
  }
}
s.stop(
  enforced === false
    ? "Labels created (rulesets skipped)"
    : `Labels and ${String(rulesetsMade)} of 3 rulesets created`,
);
if (rulesetError !== "") {
  p.log.warn(
    `GitHub refused a ruleset (on GitHub Free it needs a public repo):\n${rulesetError}\n` +
      `Add them later under ${repoUrl}/settings/rules.`,
  );
}

// 8. First spec issue, smoke test, switch on
const issueBody = readFileSync(
  resolve(dir, ".github/ISSUE_TEMPLATE/spec.md"),
  "utf8",
)
  .replace(/^---[\s\S]*?---\n/, "")
  .replace(
    "## Spec\n",
    `## Spec\n\n${idea === "" ? "A health check that says the app is up." : idea}\n`,
  );
const issue = api("POST", `/repos/${repo}/issues`, {
  title: `Spec: ${idea === "" ? "health check" : idea.slice(0, 60)}`,
  body: issueBody,
  labels: ["spec"],
}) as { number: number; html_url: string };

s.start("Smoke test: both apps sign in from Actions");
// GitHub can take a moment to pick up the workflows of a new repo.
for (let attempt = 1; ; attempt++) {
  try {
    gh([
      "workflow",
      "run",
      "factory-smoke.yml",
      "-R",
      repo,
      "-f",
      `issue=${String(issue.number)}`,
    ]);
    break;
  } catch (error) {
    if (attempt === 12) {
      s.stop("Could not start the smoke test");
      stop(
        `\`gh workflow run factory-smoke.yml\` kept failing: ${String(error)}\n` +
          `Run it from ${repoUrl}/actions, then set FACTORY_ENABLED to true.`,
      );
    }
    await wait(5000);
  }
}
await wait(10000);
let conclusion = "";
for (let i = 0; i < 60 && conclusion === ""; i++) {
  const runs = api(
    "GET",
    `/repos/${repo}/actions/workflows/factory-smoke.yml/runs?per_page=1`,
  ) as { workflow_runs: { status: string; conclusion: string | null }[] };
  const latest = runs.workflow_runs[0];
  if (latest?.status === "completed") {
    conclusion = latest.conclusion ?? "";
  } else {
    await wait(5000);
  }
}
if (conclusion !== "success") {
  s.stop("Smoke test did not pass");
  stop(
    `The smoke test ${conclusion === "" ? "did not finish" : `ended: ${conclusion}`}. ` +
      `See ${repoUrl}/actions. FACTORY_ENABLED stays false until it passes.`,
  );
}
setVariable(repo, "FACTORY_ENABLED", "true");
s.stop("Smoke test passed; the factory is on");

p.note(
  [
    `Repo:        ${repoUrl}`,
    `First spec:  ${issue.html_url}`,
    `Apps:        https://github.com/apps/${apps.builder.slug}, https://github.com/apps/${apps.reviewer.slug}`,
    `Settings:    ${repoUrl}/settings/variables/actions`,
    "",
    "Refine the spec issue with any tool until Spec lint is happy, then add",
    "the `approved` label. The factory takes it from there.",
  ].join("\n"),
  "Done",
);
p.outro(`cd ${name}`);
