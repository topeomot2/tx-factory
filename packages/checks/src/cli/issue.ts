// Reads a spec issue's body and comments from GitHub (through the GitHub
// CLI, gh), for the checks that compare a spec PR with its issue.
import { execFileSync } from "node:child_process";
import type { IssueComment } from "../spec-match.ts";
import { repository } from "./approval.ts";
import { readText } from "./shared.ts";

function gh(...args: string[]): string {
  return execFileSync("gh", ["api", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** The issue's body, exactly as GitHub stores it. */
export function issueBody(issue: number): string {
  const issueJson: unknown = JSON.parse(
    gh(`repos/${repository()}/issues/${String(issue)}`),
  );
  const body =
    typeof issueJson === "object" && issueJson !== null && "body" in issueJson
      ? issueJson.body
      : "";
  return typeof body === "string" ? body : "";
}

/** Every comment on the issue, oldest first. */
export function issueComments(issue: number): IssueComment[] {
  return gh(
    "--paginate",
    `repos/${repository()}/issues/${String(issue)}/comments`,
    "--jq",
    ".[] | {author: .user.login, body}",
  )
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line): IssueComment => {
      const comment = JSON.parse(line) as Partial<IssueComment>;
      return { author: comment.author ?? "", body: comment.body ?? "" };
    });
}

/** The builder app's GitHub login: factory.json "agents" "builder". */
export function builderLogin(): string {
  const manifest = JSON.parse(readText("factory.json")) as {
    agents?: { builder?: string };
  };
  return manifest.agents?.builder ?? "";
}
