// The orchestrator's settings: where things live on the box (environment)
// and how the factory behaves (factory.json "orchestrator", all optional).
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { z } from "zod";

export type Role = "planner" | "critic" | "implementer" | "reviewer";

/**
 * What the orchestrator may do on GitHub:
 * - `dry-run`: nothing. The task stops after the review.
 * - `shadow`: push to shadow/<issue> only. No PR, comment or label.
 * - `ship`: everything. Only when nothing else acts on the `approved`
 *   label, as v1's workflows do.
 */
const MODES = ["dry-run", "shadow", "ship"] as const;
export type Mode = (typeof MODES)[number];

export const AutonomySchema = z.enum(["ask", "review", "full"]);
export type Autonomy = z.infer<typeof AutonomySchema>;

const model = z.string().min(1);

const level = z.enum(["low", "medium", "high", "xhigh", "max"]);
export type Effort = z.infer<typeof level>;

/**
 * How hard each role thinks: one level for all, or one per role. Unset,
 * the planner thinks hard and the rest at medium: planning is a small
 * share of the work, and a mistake there costs a whole loop.
 */
const efforts = z.union([
  level.transform((all) => ({
    planner: all,
    critic: all,
    implementer: all,
    reviewer: all,
  })),
  z.strictObject({
    planner: level.default("medium"),
    critic: level.default("medium"),
    implementer: level.default("medium"),
    reviewer: level.default("medium"),
  }),
]);

const SettingsSchema = z.strictObject({
  autonomy: AutonomySchema.default("review"),
  /** Caps on what box.ts works out; they only lower it. */
  maxTasks: z.number().int().positive().optional(),
  maxHeavy: z.number().int().positive().optional(),
  /**
   * The critic's model differs from the planner's, and the reviewer's from
   * the implementer's. Both checkers run on OpenAI's model through Codex
   * (codex.ts), so a different model family checks
   * what the Claude agents wrote.
   */
  models: z
    .strictObject({
      planner: model.default("claude-opus-5-5"),
      critic: model.default("gpt-6.2-sol"),
      implementer: model.default("claude-sonnet-5-5"),
      reviewer: model.default("gpt-6.2-sol"),
    })
    .prefault({}),
  /** How hard each agent thinks. Unset, it would differ per model. */
  effort: efforts.prefault({}),
  /** Per attempt; a `time:` or `budget:` label replaces the first two. */
  minutes: z.number().int().positive().default(120),
  budgetUsd: z.number().positive().default(25),
  tokens: z.number().int().positive().default(60_000_000),
});
export type Settings = z.infer<typeof SettingsSchema>;

const FactorySchema = z.object({
  /** The builder app's login, such as `my-app-builder[bot]`. */
  agents: z.object({ builder: z.string().min(1) }),
  locked: z.object({
    planner: z.array(z.string()),
    implementer: z.array(z.string()),
  }),
  review: z.object({ minBlockerConfidence: z.number().min(0).max(1) }),
  orchestrator: SettingsSchema.prefault({}),
});

export interface Factory {
  settings: Settings;
  /** Who the factory's commits are from: factory.json "agents.builder". */
  bot: string;
  /** Globs no implementer may change: factory.json "locked", both lists. */
  locked: string[];
  minBlockerConfidence: number;
}

export function parseFactory(json: unknown): Factory {
  const factory = FactorySchema.parse(json);
  const { models } = factory.orchestrator;
  if (models.critic === models.planner) {
    throw new Error("the critic and planner must use different models");
  }
  if (models.reviewer === models.implementer) {
    throw new Error("the reviewer and implementer must use different models");
  }
  return {
    settings: factory.orchestrator,
    bot: factory.agents.builder,
    locked: [...factory.locked.planner, ...factory.locked.implementer],
    minBlockerConfidence: factory.review.minBlockerConfidence,
  };
}

const EnvSchema = z.object({
  FACTORY_MODE: z.enum(MODES).default("dry-run"),
  /** factory.db, worktrees and transcripts. Never inside the repo. */
  FACTORY_STATE_DIR: z.string().startsWith("/"),
  /** The trusted checkout: factory.json is read from it. */
  FACTORY_REPO_DIR: z.string().startsWith("/"),
  BROKER_URL: z.url().transform((url) => url.replace(/\/+$/, "")),
  /** Set by systemd (LoadCredential). Holds the two token files. */
  CREDENTIALS_DIRECTORY: z.string().startsWith("/"),
  /** The Codex CLI, for a role on OpenAI's model. Unset: the pinned one. */
  FACTORY_CODEX: z.string().min(1).optional(),
  /** Program that holds the box awake (`<program> keep-awake --for 15m`). */
  FACTORY_SPRITE_ENV: z.string().optional(),
});

export interface Env {
  mode: Mode;
  stateDir: string;
  repoDir: string;
  brokerUrl: string;
  orchestratorToken: string;
  agentToken: string;
  spriteEnv: string | undefined;
  codex: string;
}

/** The Codex CLI this package depends on, wherever npm or pnpm put it. */
function pinnedCodex(): string {
  const manifest = createRequire(import.meta.url).resolve(
    "@openai/codex/package.json",
  );
  return join(dirname(manifest), "bin/codex.js");
}

/** Parses the environment, or throws naming every bad variable. */
export function parseEnv(
  source: Record<string, string | undefined>,
  read: (path: string) => string = (path) => readFileSync(path, "utf8"),
): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues.map(
      (issue) => `${issue.path.join(".")}: ${issue.message}`,
    );
    throw new Error(`Bad orchestrator settings:\n${problems.join("\n")}`);
  }
  const env = parsed.data;
  const token = (name: string): string => {
    const value = read(join(env.CREDENTIALS_DIRECTORY, name)).trim();
    if (value.length < 32) throw new Error(`The ${name} credential is empty`);
    return value;
  };
  return {
    mode: env.FACTORY_MODE,
    stateDir: env.FACTORY_STATE_DIR,
    repoDir: env.FACTORY_REPO_DIR,
    brokerUrl: env.BROKER_URL,
    orchestratorToken: token("orchestrator-token"),
    agentToken: token("agent-token"),
    spriteEnv: env.FACTORY_SPRITE_ENV,
    codex: env.FACTORY_CODEX ?? pinnedCodex(),
  };
}
