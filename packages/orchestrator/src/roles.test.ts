import { describe, expect, it } from "vitest";
import { isHeavy, mayChange, planPathOf, refuseTool } from "./roles.ts";

const locked = ["docs/**", "specs/**", "packages/contracts/**"];
const where = { cwd: "/work/tree", locked };
const bash = (command: string, more = {}) => ({ command, ...more });

describe("what each role may change", () => {
  it.each([
    ["planner", "specs/product/accounts.md", true],
    ["planner", "packages/contracts/src/a.ts", true],
    ["planner", planPathOf(7), true],
    ["planner", "apps/api/src/a.ts", true],
    ["planner", "docs/rules/testing.md", false],
    ["implementer", "apps/api/src/a.ts", true],
    ["implementer", planPathOf(7), false],
    ["implementer", "specs/product/accounts.md", false],
    ["implementer", "packages/contracts/src/a.ts", false],
    ["implementer", "packages/contracts/src/a.test.ts", true],
    ["implementer", "docs/rules/testing.md", false],
    ["critic", "apps/api/src/a.ts", false],
    ["critic", planPathOf(7), false],
    ["reviewer", "apps/api/src/a.ts", false],
  ] as const)("%s and %s: %s", (role, file, allowed) => {
    expect(mayChange(role, file, locked)).toBe(allowed);
    const reason = refuseTool(role, "Edit", { file_path: file }, where);
    expect(reason === undefined).toBe(allowed);
  });
});

describe("tool calls", () => {
  it("points the implementer to a change request", () => {
    expect(
      refuseTool(
        "implementer",
        "Write",
        { file_path: "/work/tree/docs/a.md" },
        where,
      ),
    ).toBe("docs/a.md is locked. Return a change request instead.");
  });

  it.each(["/etc/passwd", "../other/a.ts", "/work/tree/../../x", ".."])(
    "keeps every role inside its worktree: %s",
    (path) => {
      for (const role of ["planner", "critic", "reviewer"] as const) {
        expect(refuseTool(role, "Read", { file_path: path }, where)).toContain(
          "outside",
        );
        expect(refuseTool(role, "Grep", { path }, where)).toContain("outside");
      }
    },
  );

  it("lets every role read inside it, and search with no path", () => {
    expect(
      refuseTool("critic", "Read", { file_path: "docs/a.md" }, where),
    ).toBeUndefined();
    expect(refuseTool("reviewer", "Grep", { pattern: "x" }, where)).toBe(
      undefined,
    );
  });

  it.each([
    "git diff origin/main...HEAD -- apps/api/src",
    "git log --oneline -5",
    "git status",
  ])("lets the reviewer run %s", (command) => {
    expect(refuseTool("reviewer", "Bash", bash(command), where)).toBe(
      undefined,
    );
  });

  it.each([
    "git diff; rm -rf .",
    "git log | sh",
    "git diff $(id)",
    "git diff --output=x",
    "git log --ext-diff",
    "git checkout main",
    "git diff\nid",
    "pnpm test",
    "cat a",
    "",
  ])("stops the reviewer from running %j", (command) => {
    expect(refuseTool("reviewer", "Bash", bash(command), where)).toContain(
      "read-only git",
    );
  });

  it("leaves pushing to the orchestrator", () => {
    for (const command of [
      "git push",
      "git -C . push origin x",
      "a && git push",
    ]) {
      expect(refuseTool("implementer", "Bash", bash(command), where)).toContain(
        "push",
      );
    }
    expect(
      refuseTool("implementer", "Bash", bash("git status && push-it"), where),
    ).toBeUndefined();
  });

  it("keeps heavy commands in the foreground, where they can queue", () => {
    const background = { run_in_background: true };
    expect(
      refuseTool(
        "implementer",
        "Bash",
        bash("pnpm test:e2e", background),
        where,
      ),
    ).toContain("foreground");
    expect(
      refuseTool("implementer", "Bash", bash("pnpm dev", background), where),
    ).toBeUndefined();
  });
});

describe("servers", () => {
  // The first held a real task for 20 minutes: nothing after it could run.
  it.each([
    "cd apps/web; F=$PWD/x\n(CONTENT_DIR=$F/content SITE_URL=https://x.y pnpm start >/dev/null 2>&1)\npnpm exec playwright test",
    "sh -c 'pnpm exec astro preview --port 4322'",
    "pnpm --filter @repo/web run dev",
    "npx vite preview & sleep 2; curl localhost:4173",
    "npm start",
    "cd apps/web && astro dev",
  ])("refuses %j in the foreground", (command) => {
    expect(refuseTool("implementer", "Bash", bash(command), where)).toContain(
      "run_in_background",
    );
  });

  it.each([
    'pkill -f "astro preview"; pnpm test:e2e',
    'grep -rn "pnpm start" docs',
    "pnpm start:check",
    "pnpm exec astro build",
    "git commit -m 'start the preview'",
    "pnpm test:e2e",
  ])("allows %j", (command) => {
    expect(
      refuseTool("implementer", "Bash", bash(command), where),
    ).toBeUndefined();
  });
});

describe("heavy commands", () => {
  it.each([
    ["pnpm test:integration", true],
    ["pnpm --filter x test:e2e", true],
    ["pnpm exec stryker run", true],
    ["npx playwright test", true],
    ["pnpm test", false],
    ["pnpm check", false],
  ])("%s: %s", (command, heavy) => {
    expect(isHeavy("Bash", { command })).toBe(heavy);
  });

  it("are shell commands only", () => {
    expect(isHeavy("Read", { command: "pnpm test:e2e" })).toBe(false);
    expect(isHeavy("Bash", {})).toBe(false);
  });
});
