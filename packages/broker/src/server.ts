#!/usr/bin/env node
// Starts the broker. Run it on a machine outside the factory box, with the
// settings in config.ts set there (the keys as secrets). Run: tx-broker
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { parseEnv } from "./config.ts";
import { createRepoFacts } from "./facts.ts";
import { createGitHub } from "./github.ts";

const env = parseEnv(process.env);
const github = createGitHub({
  appId: env.GITHUB_APP_ID,
  installationId: env.GITHUB_INSTALLATION_ID,
  privateKey: env.GITHUB_APP_PRIVATE_KEY,
  repo: env.GITHUB_REPO,
  apiUrl: env.GITHUB_API,
  fetch,
  now: () => Date.now(),
});

const app = createApp({
  settings: {
    repo: env.GITHUB_REPO,
    owners: env.OWNERS,
    requiredChecks: env.REQUIRED_CHECKS,
    baseBranch: env.BASE_BRANCH,
    pushPrefixes: env.PUSH_PREFIXES,
    prPrefixes: env.PR_PREFIXES,
    botLabels: env.BOT_LABELS,
    maxTimeMinutes: env.MAX_TIME_MINUTES,
    maxBudgetUsd: env.MAX_BUDGET_USD,
    anthropicUpstream: env.ANTHROPIC_UPSTREAM,
    anthropicApiKey: env.ANTHROPIC_API_KEY,
    openaiUpstream: env.OPENAI_UPSTREAM,
    openaiApiKey: env.OPENAI_API_KEY,
    gitUpstream: env.GITHUB_GIT,
    orchestratorToken: env.BROKER_ORCHESTRATOR_TOKEN,
    agentToken: env.BROKER_AGENT_TOKEN,
  },
  github,
  facts: createRepoFacts(github, env.GITHUB_REPO),
  fetch,
  // One JSON line per call: the audit log, read with the host's log tools.
  log: (entry) => {
    console.log(JSON.stringify(entry));
  },
  now: () => new Date(),
});

const server = serve({ fetch: app.fetch, port: env.PORT }, (info) => {
  console.log(`broker listening on port ${String(info.port)}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close();
  });
}
