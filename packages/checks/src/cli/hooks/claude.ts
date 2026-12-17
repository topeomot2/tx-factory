// Claude Code hooks (.claude/settings.json). A thin adapter: it reads the
// hook's JSON from stdin and calls the same rules as the git hooks and the
// pnpm hooks:* scripts, so every agent and CI agree.
//   pre-tool   PreToolUse: refuse edits, shell commands and GitHub calls
//              that break the rules
//   post-tool  PostToolUse: format the file that was just written
//   stop       Stop: keep working until "done means" holds; after
//              factory.json "hooks.doneTries" tries (default 3), stop and
//              hand over to a human
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { closesProblems } from "../../closes.ts";
import {
  APPROVED,
  commandProblems,
  prProblems,
  shellWriteTargets,
} from "../../hooks.ts";
import { branchIssuesToClose } from "../closing.ts";
import { factoryNumber } from "../github.ts";
import { git, root } from "../shared.ts";
import { branch, checkEdit, repoPath } from "./context.ts";
import { runDone } from "./run-done.ts";

type Json = Record<string, unknown>;

function asObject(value: unknown): Json {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Json)
    : {};
}
function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

const input = asObject(JSON.parse(readFileSync(0, "utf8") || "{}"));
const toolName = text(input["tool_name"]);
const toolInput = asObject(input["tool_input"]);
const cwd = text(input["cwd"]) || root;

function onDisk(file: string): string {
  try {
    return readFileSync(join(root, file), "utf8");
  } catch {
    return "";
  }
}

/** One Edit: the first match (or every match) of old_string replaced. */
function applyEdit(content: string, edit: Json): string {
  const from = text(edit["old_string"]);
  const to = text(edit["new_string"]);
  if (from === "") {
    return to + content;
  }
  return edit["replace_all"] === true
    ? content.split(from).join(to)
    : content.replace(from, () => to);
}

/** The file's content once the tool has run, when the tool says it. */
function contentAfter(file: string): string | undefined {
  switch (toolName) {
    case "Write":
      return text(toolInput["content"]);
    case "Edit":
      return applyEdit(onDisk(file), toolInput);
    case "MultiEdit": {
      const edits = toolInput["edits"];
      return (Array.isArray(edits) ? edits : []).reduce<string>(
        (content: string, edit: unknown) => applyEdit(content, asObject(edit)),
        onDisk(file),
      );
    }
    default:
      return undefined;
  }
}

function editedFile(): string | undefined {
  const path = text(toolInput["file_path"]) || text(toolInput["notebook_path"]);
  return path === "" ? undefined : repoPath(path, cwd);
}

/** `gh pr create` options: --base/-B, --head/-H, --draft/-d. */
function ghPrCreateProblems(command: string): string[] {
  if (!/\bgh\s+pr\s+create\b/.test(command)) {
    return [];
  }
  const option = (names: string) =>
    new RegExp(String.raw`(?:${names})[=\s]+["']?([^\s"']+)`).exec(
      command,
    )?.[1];
  const head = option("--head|-H") ?? branch;
  const base = option("--base|-B") ?? "main";
  const bodyFile = option("--body-file|-F");
  const body =
    bodyFile === undefined
      ? (/(?:--body|-b)[=\s]+(["'])([\s\S]*?)\1/.exec(command)?.[2] ?? "")
      : readOr(bodyFile);
  return [
    ...prProblems({ head, base, draft: /(?:--draft|\s-d)\b/.test(command) }),
    ...closingProblems(head, base, body),
  ];
}

function readOr(path: string): string {
  try {
    return readFileSync(resolve(cwd, path), "utf8");
  } catch {
    return "";
  }
}

/**
 * A spec PR into main must close the spec issues its specs newly name.
 * Checked only when the PR is for the branch checked out here.
 */
function closingProblems(head: string, base: string, body: string): string[] {
  if (base !== "main" || !head.startsWith("spec/") || head !== branch) {
    return [];
  }
  return closesProblems(branchIssuesToClose("origin/main"), body);
}

/** `gh api .../pulls` creating a PR: its -f/-F fields. */
function ghApiPrProblems(command: string): string[] {
  if (!/\bgh\s+api\b/.test(command) || !/\/pulls\b(?!\/)/.test(command)) {
    return [];
  }
  const field = (name: string) =>
    new RegExp(String.raw`-[fF]\s+(["']?)${name}=([\s\S]*?)\1(?:\s|$)`).exec(
      command,
    )?.[2];
  const head = field("head");
  if (head === undefined) {
    return [];
  }
  const rawBody = field("body") ?? "";
  const body = rawBody.startsWith("@") ? readOr(rawBody.slice(1)) : rawBody;
  const base = field("base") ?? "main";
  return [
    ...prProblems({ head, base, draft: field("draft") === "true" }),
    ...closingProblems(head, base, body),
  ];
}

function preToolProblems(): string[] {
  if (["Edit", "MultiEdit", "Write", "NotebookEdit"].includes(toolName)) {
    const file = editedFile();
    if (file === undefined) {
      return [];
    }
    const after = contentAfter(file);
    return checkEdit(file, after ?? onDisk(file), {
      checkApproval: true,
      linesKnown: after !== undefined,
    });
  }
  if (toolName === "Bash") {
    const command = text(toolInput["command"]);
    const targets = shellWriteTargets(command).flatMap((target) => {
      const file = repoPath(target, cwd);
      return file === undefined ? [] : [file];
    });
    return [
      ...commandProblems(command),
      ...ghPrCreateProblems(command),
      ...ghApiPrProblems(command),
      ...targets.flatMap((file) =>
        checkEdit(file, undefined, { checkApproval: false, linesKnown: false }),
      ),
    ];
  }
  const github = /^mcp__github__(\w+)$/.exec(toolName)?.[1];
  if (github === "merge_pull_request" || github === "enable_pr_auto_merge") {
    return ["only the owner merges a pull request"];
  }
  if (
    github === "pull_request_review_write" &&
    text(toolInput["event"]).toUpperCase() === "APPROVE"
  ) {
    return ["only the owner approves a pull request"];
  }
  const labels = toolInput["labels"];
  if (
    github !== undefined &&
    (Array.isArray(labels) ? labels.includes(APPROVED) : labels === APPROVED)
  ) {
    return [`only the owner adds or removes the "${APPROVED}" label`];
  }
  if (github === "create_pull_request") {
    const head = text(toolInput["head"]) || branch;
    const base = text(toolInput["base"]) || "main";
    return [
      ...prProblems({ head, base, draft: toolInput["draft"] === true }),
      ...closingProblems(head, base, text(toolInput["body"])),
    ];
  }
  return [];
}

function preTool(): void {
  const problems = preToolProblems();
  if (problems.length === 0) {
    return;
  }
  console.log(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason:
          `Factory rules (AGENTS.md) on branch "${branch}":\n- ` +
          problems.join("\n- "),
      },
    }),
  );
}

function postTool(): void {
  const file = editedFile();
  if (file === undefined || !existsSync(join(root, file))) {
    return;
  }
  const local = join(root, "node_modules", ".bin", "prettier");
  const [command, args] = existsSync(local)
    ? [local, [] as string[]]
    : ["pnpm", ["exec", "prettier"]];
  // Prettier skips files in .prettierignore and files it cannot parse.
  spawnSync(command, [...args, "--write", "--ignore-unknown", file], {
    cwd: root,
    stdio: "ignore",
  });
}

function stop(): void {
  const limit = factoryNumber(3, "hooks", "doneTries");
  const state = join(root, git("rev-parse", "--git-path", "factory-hooks"));
  mkdirSync(state, { recursive: true });
  const okFile = join(state, "done-ok");
  const triesFile = join(state, "done-tries");
  const fingerprint = createHash("sha256")
    .update(git("rev-parse", "HEAD"))
    .update(git("status", "--porcelain"))
    .update(git("diff", "HEAD"))
    .digest("hex");
  if (existsSync(okFile) && readFileSync(okFile, "utf8") === fingerprint) {
    return;
  }
  const failures = runDone({ quiet: true });
  if (failures.length === 0) {
    writeFileSync(okFile, fingerprint);
    writeFileSync(triesFile, "0");
    return;
  }
  const before =
    input["stop_hook_active"] === true && existsSync(triesFile)
      ? Number(readFileSync(triesFile, "utf8")) || 0
      : 0;
  const tries = before + 1;
  const names = failures.map((failure) => `pnpm ${failure.script}`).join(", ");
  if (tries >= limit) {
    writeFileSync(triesFile, "0");
    console.log(
      JSON.stringify({
        systemMessage:
          `Not done: ${names} still fail after ${String(limit)} tries. ` +
          "Report the failures to a human (AGENTS.md: failed " +
          "attempts, then escalate).",
      }),
    );
    return;
  }
  writeFileSync(triesFile, String(tries));
  const details = failures
    .map(
      (failure) =>
        `$ pnpm ${failure.script}\n` +
        failure.output.trim().split("\n").slice(-30).join("\n"),
    )
    .join("\n\n");
  console.log(
    JSON.stringify({
      decision: "block",
      reason:
        `"Done means" (AGENTS.md) does not hold yet: ${names} fail ` +
        `(try ${String(tries)} of ${String(limit)}). Fix them, or if this ` +
        "work is not meant to be finished yet, say so and stop.\n\n" +
        details,
    }),
  );
}

const event = process.argv[2];
if (event === "pre-tool") {
  preTool();
} else if (event === "post-tool") {
  postTool();
} else if (event === "stop") {
  stop();
} else {
  console.error("usage: claude.ts pre-tool | post-tool | stop");
  process.exitCode = 1;
}
