// Reads from the GitHub API through the GitHub CLI (gh). The CLIs that use
// it run in workflows with GH_TOKEN set.
import { execFileSync } from "node:child_process";
import { readText } from "./shared.ts";

/** `gh api <path> --jq <jq>`: one JSON value per output line. */
export function ghApi(path: string, jq: string): unknown[] {
  const out = execFileSync("gh", ["api", path, "--jq", jq], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  return out
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line): unknown => JSON.parse(line));
}

/** A string field of a parsed JSON value, or "". */
export function str(value: unknown, key: string): string {
  const field =
    typeof value === "object" && value !== null && key in value
      ? (value as Record<string, unknown>)[key]
      : undefined;
  return typeof field === "string" ? field : "";
}

/** A field of a parsed JSON value. */
export function prop(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && key in value
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/** factory.json, parsed. */
export function factory(): unknown {
  return JSON.parse(readText("factory.json"));
}

/** A list of strings from factory.json, such as merge.checks. */
export function factoryList(...keys: string[]): string[] {
  let value = factory();
  for (const key of keys) value = prop(value, key);
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

/**
 * A number from factory.json, such as review.maxReworks, or the fallback
 * when it is not set. A value that is set but is not a number is an error,
 * so a typo does not quietly fall back.
 */
export function factoryNumber(fallback: number, ...keys: string[]): number {
  let value = factory();
  for (const key of keys) value = prop(value, key);
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`factory.json ${keys.join(".")} must be a number`);
  }
  return value;
}

/** An agent's login from factory.json "agents". */
export function agent(name: "builder" | "reviewer"): string {
  return str(prop(factory(), "agents"), name);
}

/** The PR number given as the first argument. */
export function prArgument(): number {
  const pr = Number(process.argv[2]);
  if (!Number.isInteger(pr) || pr <= 0) {
    console.error("Usage: <command> <pr number>");
    process.exit(2);
  }
  return pr;
}

/** A PR's reviews, oldest first. */
export function reviewsOf(repo: string, pr: number) {
  return ghApi(
    `repos/${repo}/pulls/${String(pr)}/reviews?per_page=100`,
    ".[] | {author: .user.login, state, commit: .commit_id}",
  ).map((review) => ({
    author: str(review, "author"),
    state: str(review, "state"),
    commit: str(review, "commit"),
  }));
}
