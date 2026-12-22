// The broker's settings, parsed once from the environment at startup. The
// keys (GitHub App private key, Anthropic API key) exist only here, on the
// machine that runs the broker, never on the factory box.
import { createPrivateKey } from "node:crypto";
import { z } from "zod";

/**
 * A PEM key as pasted: "\n" escapes become line breaks, and a key whose
 * line breaks were turned into spaces (a one-line form field) is rebuilt.
 */
export function normalizePem(pem: string): string {
  const unescaped = pem.replace(/\\n/g, "\n").trim();
  const match =
    /^(-----BEGIN [A-Z ]+-----)\s+([\s\S]+?)\s+(-----END [A-Z ]+-----)$/.exec(
      unescaped,
    );
  if (
    match?.[1] === undefined ||
    match[2] === undefined ||
    match[3] === undefined
  ) {
    return unescaped;
  }
  const body = match[2].replace(/\s+/g, "");
  const lines = body.match(/.{1,64}/g) ?? [];
  return [match[1], ...lines, match[3], ""].join("\n");
}

function readablePrivateKey(pem: string): boolean {
  try {
    createPrivateKey(pem);
    return true;
  } catch {
    return false;
  }
}

const positiveInt = z.coerce.number().int().positive();

/** A comma-separated list in one variable: "a, b" -> ["a", "b"]. */
const list = z.string().transform((value) =>
  value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== ""),
);

/** A secret: at least 32 characters, so a guessable token never passes. */
const token = z.string().min(32, "must be at least 32 characters");

export const EnvSchema = z.object({
  PORT: positiveInt.default(8787),
  /** owner/name of the one repository the broker acts on. */
  GITHUB_REPO: z.string().regex(/^[\w.-]+\/[\w.-]+$/, "must be owner/name"),
  GITHUB_APP_ID: z.string().regex(/^\d+$/, "must be a number"),
  GITHUB_INSTALLATION_ID: z.string().regex(/^\d+$/, "must be a number"),
  /** PEM; "\n" escapes or spaces for line breaks are repaired. */
  GITHUB_APP_PRIVATE_KEY: z
    .string()
    .transform(normalizePem)
    .refine((pem) => pem.includes("PRIVATE KEY-----"), "must be a PEM key")
    .refine(readablePrivateKey, "is not a readable private key"),
  /** Trimmed, and refused at startup if it could not go in a header. */
  ANTHROPIC_API_KEY: z
    .string()
    .trim()
    .regex(/^[\x21-\x7e]+$/, "must be printable ASCII with no spaces"),
  /** Optional: without it the OpenAI proxy (the reviewer's model) is off. */
  OPENAI_API_KEY: z
    .string()
    .trim()
    .regex(/^[\x21-\x7e]+$/, "must be printable ASCII with no spaces")
    .optional(),
  /** The orchestrator's token: every endpoint. */
  BROKER_ORCHESTRATOR_TOKEN: token,
  /** The agents' token: the model proxies only. */
  BROKER_AGENT_TOKEN: token,
  /** Who may steer the factory with labels (factory.json "approvers"). */
  OWNERS: list.pipe(z.array(z.string().min(1)).min(1)),
  /** Checks that must be green on a PR's head commit before a merge. */
  REQUIRED_CHECKS: list.pipe(z.array(z.string().min(1)).min(1)),
  BASE_BRANCH: z.string().min(1).default("main"),
  /** Branch prefixes the orchestrator may push: <prefix>/<issue>. */
  PUSH_PREFIXES: list.default(["task", "wip", "shadow"]),
  /** Branch prefixes a PR may come from (shadow/ and wip/ never ship). */
  PR_PREFIXES: list.default(["task"]),
  /** Labels the orchestrator may add or remove itself. */
  BOT_LABELS: list.default(["needs-human", "factory:working"]),
  /** Caps on the owner's time: and budget: labels. */
  MAX_TIME_MINUTES: positiveInt.default(12 * 60),
  MAX_BUDGET_USD: positiveInt.default(200),
  ANTHROPIC_UPSTREAM: z.url().default("https://api.anthropic.com"),
  OPENAI_UPSTREAM: z.url().default("https://api.openai.com"),
  GITHUB_API: z.url().default("https://api.github.com"),
  GITHUB_GIT: z.url().default("https://github.com"),
});

export type Env = z.infer<typeof EnvSchema>;

/** Parses the environment, or throws naming every bad variable (not values). */
export function parseEnv(env: Record<string, string | undefined>): Env {
  const result = EnvSchema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `${issue.path.join(".")}: ${issue.message}`,
    );
    throw new Error(`Bad broker settings:\n${problems.join("\n")}`);
  }
  if (
    result.data.BROKER_AGENT_TOKEN === result.data.BROKER_ORCHESTRATOR_TOKEN
  ) {
    throw new Error(
      "Bad broker settings:\nBROKER_AGENT_TOKEN: must differ from BROKER_ORCHESTRATOR_TOKEN",
    );
  }
  return result.data;
}
