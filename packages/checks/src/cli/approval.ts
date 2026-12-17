// Reads whether the owner approved a spec issue, from the issue's label
// events on GitHub (through the GitHub CLI, gh).
import { execFileSync } from "node:child_process";
import { type Approval, issueApproval, type LabelEvent } from "../hooks.ts";
import { git, readText } from "./shared.ts";

/** owner/name: GITHUB_REPOSITORY, or else the origin remote. */
export function repository(): string {
  const fromEnv = process.env["GITHUB_REPOSITORY"];
  if (fromEnv !== undefined && fromEnv !== "") {
    return fromEnv;
  }
  const url = git("remote", "get-url", "origin");
  const match = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(url);
  if (match?.[1] === undefined) {
    throw new Error(`Cannot tell the GitHub repo from origin (${url})`);
  }
  return match[1];
}

/** Who may approve: factory.json "approvers". */
export function approvers(): string[] {
  const manifest: unknown = JSON.parse(readText("factory.json"));
  const listed =
    typeof manifest === "object" && manifest !== null && "approvers" in manifest
      ? manifest.approvers
      : [];
  return Array.isArray(listed)
    ? listed.filter((login): login is string => typeof login === "string")
    : [];
}

function text(value: unknown, key: string): string | undefined {
  if (typeof value !== "object" || value === null || !(key in value)) {
    return undefined;
  }
  const field: unknown = (value as Record<string, unknown>)[key];
  return typeof field === "string" ? field : undefined;
}

/** Whether the issue is approved; not approved if GitHub cannot be read. */
export function approvalOf(issue: number): Approval {
  let out: string;
  try {
    out = execFileSync(
      "gh",
      [
        "api",
        "--paginate",
        `repos/${repository()}/issues/${String(issue)}/events`,
        "--jq",
        ".[] | {event, actor: .actor.login, label: .label.name}",
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (error) {
    const why = error instanceof Error ? error.message.split("\n")[0] : "";
    return {
      approved: false,
      reason: `could not read the issue from GitHub (${why ?? ""})`,
    };
  }
  const events = out
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line): LabelEvent => {
      const event: unknown = JSON.parse(line);
      return {
        event: text(event, "event") ?? "",
        actor: text(event, "actor") ?? "",
        label: text(event, "label"),
      };
    });
  return issueApproval(events, approvers());
}
