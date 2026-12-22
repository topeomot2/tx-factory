#!/usr/bin/env node
// npm create @tx-factory@next: asks a few questions, then creates a GitHub
// repo with the whole factory set up, its broker and box on Fly.io, and files
// its first spec issue.
// Run with --dry-run to only write the project folder and check it.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import * as p from "@clack/prompts";
import { createApp, installationId } from "./apps.ts";
import {
  brokerStatus,
  deployBroker,
  fly,
  flyName,
  flyNameProblem,
  flyOrgs,
  flyProblem,
  newTokens,
  secretLines,
  setBrokerSecrets,
  setUpBox,
  smokeTest,
  switchOn,
  tokenLines,
} from "./fly.ts";
import {
  LABELS,
  appName,
  nodeProblem,
  projectNameProblem,
  rulesets,
  rulesetsEnforced,
} from "./github-setup.ts";
import { api, inUserShell, probe, openBrowser, scopes, tryApi } from "./gh.ts";
import {
  mitLicense,
  readme,
  replaceInProject,
  writeTemplate,
} from "./template.ts";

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
  const flyIssue = flyProblem();
  if (flyIssue !== undefined) {
    stop(flyIssue);
  }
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

const builderName = appName(owner, name);
const factoryVersion =
  pinAt === -1 ? version : (process.argv[pinAt + 1] ?? version);

// Fly: which organization pays, and where the broker runs.
let flyOrg = "";
let region = "iad";
if (!dryRun) {
  const choices = flyOrgs();
  flyOrg =
    choices.length === 1
      ? (choices[0]?.slug ?? "")
      : answer(
          await p.select({
            message: "Which Fly.io organization pays for the box and broker",
            options: choices.map((o) => ({
              value: o.slug,
              label: `${o.name} (${o.slug})`,
            })),
          }),
        );
  region = answer(
    await p.text({
      message: "Fly.io region for the broker (fly platform regions lists them)",
      initialValue: region,
      validate: (v) =>
        /^[a-z]{3}$/.test(v ?? "") ? undefined : "Three letters, such as iad",
    }),
  );
}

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
  if (tryApi("GET", `/apps/${builderName}`) !== undefined) {
    problems.push(
      `A GitHub App named ${builderName} already exists (app names are unique on GitHub). ` +
        `If it's left from an earlier run, delete it at https://github.com/settings/apps/${builderName}/advanced.`,
    );
  }
  // The broker's image and the box install these two from npm.
  for (const part of ["broker", "orchestrator"]) {
    try {
      execFileSync(
        "npm",
        ["view", `@tx-factory/${part}@${factoryVersion}`, "version"],
        { stdio: "pipe", shell: process.platform === "win32" },
      );
    } catch {
      problems.push(
        `npm has no @tx-factory/${part}@${factoryVersion}, or can't be reached.`,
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
      "the repo and app names are free, git can commit, fly is signed in, and the GitHub API is reachable.",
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
  factoryVersion,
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
  p.outro(`Dry run done: ${dir}. Nothing was created on GitHub or Fly.io.`);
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

// 5. The builder app, from a manifest, then installed on the repo
p.note(
  "GitHub will show a prefilled page for the builder app, which the factory\n" +
    "acts as. Check it and click Create GitHub App. The ID and key come back\n" +
    "here and go to the broker; you never copy them.",
  "builder app",
);
const builder = await createApp({
  owner,
  isOrg,
  name: builderName,
  repoUrl,
  onUrl: (url, opened) => {
    p.log.info(opened ? `Opened ${url}` : `Open this in your browser: ${url}`);
  },
});
made.push(
  `the builder app: ${
    isOrg
      ? `https://github.com/organizations/${owner}/settings/apps/${builder.slug}/advanced`
      : `https://github.com/settings/apps/${builder.slug}/advanced`
  } (Delete GitHub App)`,
);
const installUrl = `https://github.com/apps/${builder.slug}/installations/new`;
p.log.info(
  `${openBrowser(installUrl) ? "Opened" : "Open"} ${installUrl}\nChoose only ${repo} and click Install.`,
);
s.start(`Waiting for ${builder.slug} to be installed on ${repo}`);
let installation: number | undefined;
while (installation === undefined) {
  try {
    installation = await installationId(builder, repo);
  } catch (error) {
    // A network blip or a GitHub error: say so and keep waiting.
    s.message(
      `Still waiting for ${builder.slug} (${String(error).slice(0, 120)})`,
    );
  }
  if (installation === undefined) {
    await wait(5000);
  }
}
s.stop(`${builder.slug} installed`);

// factory.json, AGENTS.md and the docs name the app by its final slug.
if (builder.slug !== builderName) {
  await replaceInProject(dir, builderName, builder.slug);
}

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

// 6. The broker, as its own Fly app: it alone holds the keys
const tokens = newTokens();
let brokerApp = flyName(owner, name, "broker");
for (;;) {
  try {
    fly(["apps", "create", brokerApp, "--org", flyOrg]);
    break;
  } catch (error) {
    // App names are unique across Fly, so the first choice may be taken.
    p.log.warn(error instanceof Error ? error.message : String(error));
    brokerApp = answer(
      await p.text({
        message: "Another name for the broker's Fly app",
        initialValue: `${brokerApp}-2`,
        validate: (v) => flyNameProblem(v ?? ""),
      }),
    );
  }
}
made.push(`the broker: fly apps destroy ${brokerApp}`);
const brokerUrl = `https://${brokerApp}.fly.dev`;

p.note(
  "The planner and implementer run Claude; the critic and reviewer run an\n" +
    "OpenAI model, so a different vendor checks the work. Use an Anthropic API\n" +
    "key (console.anthropic.com), not a Claude Code token. The keys go straight\n" +
    "to the broker's Fly secrets; the box never sees them.",
  "Model keys",
);
const required = (value: string | undefined) =>
  value === undefined || value.trim() === "" ? "This key is needed" : undefined;
const askAnthropic = async () =>
  answer(
    await p.password({ message: "Anthropic API key", validate: required }),
  );
const askOpenai = async () =>
  answer(await p.password({ message: "OpenAI API key", validate: required }));
let keys = {
  ANTHROPIC_API_KEY: await askAnthropic(),
  OPENAI_API_KEY: await askOpenai(),
};
setBrokerSecrets(
  brokerApp,
  tokenLines(tokens) +
    secretLines({
      GITHUB_APP_ID: String(builder.id),
      GITHUB_INSTALLATION_ID: String(installation),
      GITHUB_APP_PRIVATE_KEY: builder.pem,
    }),
);
for (;;) {
  setBrokerSecrets(brokerApp, secretLines(keys));
  p.log.step(`Deploying the broker to ${brokerUrl}`);
  await deployBroker({
    app: brokerApp,
    repo,
    owners: login,
    region,
    version: factoryVersion,
  });
  s.start("Checking the broker and both keys");
  let healthy = false;
  for (let i = 0; i < 60 && !healthy; i++) {
    healthy = (await brokerStatus(brokerUrl, "/health")) === 200;
    if (!healthy) {
      await wait(5000);
    }
  }
  if (!healthy) {
    s.stop("The broker does not answer");
    stop(
      `${brokerUrl}/health did not answer. See: fly logs --app ${brokerApp}`,
    );
  }
  const anthropic = await brokerStatus(
    brokerUrl,
    "/anthropic/v1/models",
    tokens.agent,
  );
  const openai = await brokerStatus(
    brokerUrl,
    "/openai/v1/models",
    tokens.agent,
  );
  if (anthropic === 200 && openai === 200) {
    s.stop("The broker is up and both keys work");
    break;
  }
  s.stop("A key did not work");
  if (anthropic !== 200) {
    p.log.warn(`Anthropic answered ${String(anthropic ?? "nothing")}.`);
    keys = { ...keys, ANTHROPIC_API_KEY: await askAnthropic() };
  }
  if (openai !== 200) {
    p.log.warn(`OpenAI answered ${String(openai ?? "nothing")}.`);
    keys = { ...keys, OPENAI_API_KEY: await askOpenai() };
  }
}

// 7. Labels and rulesets, before the factory can open a PR
s.start("Labels and rulesets");
for (const label of LABELS) {
  tryApi("POST", `/repos/${repo}/labels`, label);
}
let rulesetsMade = 0;
let rulesetError = "";
if (enforced !== false) {
  for (const ruleset of rulesets()) {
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

// 8. The box: a Sprite that runs the factory
const sprite = { name: flyName(owner, name, "factory"), org: flyOrg };
p.log.step(`Creating the box ${sprite.name} (a few minutes)`);
fly(["sprites", "create", sprite.name, "--org", sprite.org, "--skip-console"]);
made.push(
  `the box: fly sprites destroy --org ${sprite.org} --sprite ${sprite.name}`,
);
setUpBox(sprite, {
  repoUrl,
  brokerUrl,
  tokens,
  onStep: (step) => {
    p.log.step(step);
  },
});
s.start("Smoke test: the box reads the repo's issues through the broker");
try {
  smokeTest(sprite);
} catch (error) {
  s.stop("The smoke test did not pass");
  stop(error instanceof Error ? error.message : String(error));
}
switchOn(sprite);
s.stop("Smoke test passed; the factory is on and polls every 5 minutes");

// 9. The first spec issue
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
}) as { html_url: string };

p.note(
  [
    `Repo:        ${repoUrl}`,
    `First spec:  ${issue.html_url}`,
    `App:         https://github.com/apps/${builder.slug}`,
    `Broker:      ${brokerUrl} (fly logs --app ${brokerApp})`,
    `Box:         fly sprites console --org ${sprite.org} --sprite ${sprite.name}`,
    "",
    "First add the app the feature belongs to, on a spec/<topic> branch: the",
    "factory may not create an app's config files. Then refine the spec issue",
    "until Spec lint is happy and add the `approved` label. The factory picks",
    "it up within 5 minutes and opens a pull request for you to merge.",
  ].join("\n"),
  "Done",
);
p.outro(`cd ${name}`);
