// What each agent role may use and change. Hooks check every tool call
// while the agent works; the flow checks the result again from git, because
// a shell command can change a file without an edit tool.
import { matchesGlob, relative, resolve } from "node:path";
import type { Role } from "./config.ts";

/** Plans live here: plans/issue-<n>.md. Only the planner writes them. */
const PLANS = "plans/**";
export const planPathOf = (issue: number) => `plans/issue-${String(issue)}.md`;

const READ = ["Read", "Grep", "Glob"];

export const TOOLS: Record<Role, string[]> = {
  planner: [...READ, "Bash", "Edit", "Write"],
  critic: [...READ, "Bash"],
  implementer: [...READ, "Bash", "Edit", "Write"],
  reviewer: [...READ, "Bash"],
};

const PLANNER_OWNS = ["specs/**", "packages/contracts/**", PLANS];
/** The implementer owns every test, also beside a locked contract. */
const CONTRACT_TESTS = ["packages/contracts/**/*.test.ts"];

/** Whether `role` may change `file` (a path in the repo). */
export function mayChange(
  role: Role,
  file: string,
  locked: readonly string[],
): boolean {
  const matches = (globs: readonly string[]) =>
    globs.some((glob) => matchesGlob(file, glob));
  switch (role) {
    case "planner":
      return matches(PLANNER_OWNS) || !matches(locked);
    case "implementer":
      return matches(CONTRACT_TESTS) || !matches([PLANS, ...locked]);
    case "critic":
    case "reviewer":
      return false;
  }
}

/** Commands that start containers, browsers or Stryker: they need a slot. */
const HEAVY =
  /\b(?:test:(?:integration|e2e|mutation)|stryker|playwright\s+test)\b/;

export function isHeavy(tool: string, input: Record<string, unknown>): boolean {
  return tool === "Bash" && HEAVY.test(text(input["command"]));
}

/**
 * A command that starts a server and so never ends by itself, where a shell
 * would run it: not inside the text of a grep or a pkill.
 */
const SERVER = new RegExp(
  [
    /(?:^|[;&|(\n]|\bsh -c ['"])\s*/, // where a command starts
    /(?:env\s+)?(?:\w+=\S*\s+)*/, // its variables
    /(?:(?:pnpm|npm|npx)(?:\s+(?:--filter|-F|-C)[\s=]\S+)*\s+(?:run\s+|exec\s+)?(?:dev|start|preview)|(?:(?:pnpm|npm)(?:\s+(?:--filter|-F|-C)[\s=]\S+)*\s+exec\s+|npx\s+)?(?:astro|vite|next)\s+(?:dev|start|preview))/,
    /(?![\w:-])/, // not `pnpm start:check`
  ]
    .map((part) => part.source)
    .join(""),
);

/** `git diff main...HEAD -- src` and the like, with nothing a shell expands. */
const READ_ONLY_GIT =
  /^git (?:diff|log|show|status|blame|ls-files|rev-parse|merge-base)(?: [\w./:@^~=,*+-]+)*$/;
/** Options that make those commands write a file or run a program. */
const GIT_ESCAPES = /\s--(?:output|ext-diff|textconv)\b/;

/** Why `role` may not make this tool call in `cwd`, or undefined if it may. */
export function refuseTool(
  role: Role,
  tool: string,
  input: Record<string, unknown>,
  { cwd, locked }: { cwd: string; locked: readonly string[] },
): string | undefined {
  if (tool === "Bash") {
    const command = text(input["command"]).trim();
    if (role === "reviewer" || role === "critic") {
      return READ_ONLY_GIT.test(command) && !GIT_ESCAPES.test(command)
        ? undefined
        : `The ${role} may only run one plain read-only git command at a time (git diff, log, show, status, blame).`;
    }
    if (/\bgit\b[^;&|\n]*\bpush\b/.test(command)) {
      return "The orchestrator does every push.";
    }
    const background = input["run_in_background"] === true;
    if (HEAVY.test(command) && background) {
      return "Run the heavy test commands in the foreground: they wait for a slot.";
    }
    // In the foreground it holds the task, and its slot, until the time limit.
    return SERVER.test(command) && !background
      ? "This starts a server, which never ends. The E2E tests start their own servers (playwright.config.ts). To look at the app yourself, start it in a call of its own with run_in_background."
      : undefined;
  }
  const path = text(input["file_path"]) || text(input["path"]);
  if (path === "") return undefined;
  const file = relative(cwd, resolve(cwd, path)).replaceAll("\\", "/");
  if (file === ".." || file.startsWith("../")) {
    return `${path} is outside this task's worktree.`;
  }
  if (READ.includes(tool) || mayChange(role, file, locked)) return undefined;
  return role === "implementer"
    ? `${file} is locked. Return a change request instead.`
    : `The ${role} may not change ${file}.`;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}
