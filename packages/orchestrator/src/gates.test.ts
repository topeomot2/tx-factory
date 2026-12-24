import { describe, expect, it } from "vitest";
import { Blocked } from "./errors.ts";
import {
  failure,
  planGates,
  StallRule,
  workGates,
  type GateTools,
} from "./gates.ts";
import { MAIN } from "./worktree.ts";

interface Scene {
  dirty?: string[];
  changed?: string[];
  /** Content IDs by "<commit>:<file>". */
  blobs?: Record<string, string>;
  /** Exit code and output by script; everything else passes. */
  fails?: Record<string, string>;
  targets?: { path: string; files: string[] }[];
}

function scene({
  dirty = [],
  changed = [],
  blobs = {},
  fails = {},
  targets = [],
}: Scene) {
  const ran: string[] = [];
  const run = (kind: string) => (args: string[], cwd?: string) => {
    const script = args.join(" ");
    ran.push(`${kind}${script}${cwd === undefined ? "" : ` in ${cwd}`}`);
    const output = fails[script];
    const stdout = script.endsWith("mutation:targets")
      ? JSON.stringify(targets)
      : script.startsWith("mutation:floor")
        ? "| apps/a | 90% |"
        : "";
    return Promise.resolve(
      output === undefined
        ? { code: 0, stdout, output: stdout }
        : { code: 1, stdout: "", output },
    );
  };
  const no = () => Promise.reject(new Error("not expected"));
  const tools: GateTools = {
    locked: ["docs/**", "specs/**"],
    pnpm: run(""),
    heavy: run("heavy "),
    worktree: {
      path: "/w",
      main: MAIN,
      dirty: () => Promise.resolve(dirty),
      changed: () => Promise.resolve(changed),
      blob: (commit, file) => Promise.resolve(blobs[`${commit}:${file}`]),
      head: no,
      changedLines: no,
      lineCount: no,
      reset: no,
      commitAll: no,
      ahead: no,
      mergeBase: no,
      sync: no,
      push: no,
    },
  };
  return { tools, ran };
}

const checks = (result: { failures: { check: string }[] }) =>
  result.failures.map((each) => each.check);

describe("the gates on a plan", () => {
  const plan = { startSha: "s", planPath: "plans/issue-7.md" };
  const committed = { "HEAD:plans/issue-7.md": "1" };

  it("pass when the planner kept to its own files", async () => {
    const { tools, ran } = scene({
      changed: ["plans/issue-7.md", "specs/product/a.md"],
      blobs: committed,
    });
    expect(await planGates(tools, plan)).toEqual({ failures: [] });
    expect(ran).toEqual(["format:check", "check"]);
  });

  it("name everything that is wrong at once", async () => {
    const { tools } = scene({
      dirty: ["x.ts"],
      changed: ["docs/rules.md"],
      fails: { check: "type error" },
    });
    const result = await planGates(tools, plan);
    expect(checks(result)).toEqual([
      "committed",
      "locks",
      "plan file",
      "check",
    ]);
    expect(result.failures[1]?.output).toContain("docs/rules.md");
  });
});

describe("the gates on the work", () => {
  it("run the quick checks, then the heavy ones in the test queue", async () => {
    const { tools, ran } = scene({ changed: ["apps/a.ts"] });
    expect(await workGates(tools, { lockedAt: "j" })).toEqual({ failures: [] });
    expect(ran).toEqual([
      "format:check",
      "check",
      "check:spec-ids",
      "check:todos",
      "heavy test:integration",
      "heavy test:e2e",
      "--silent mutation:targets",
    ]);
  });

  it("do not start the heavy checks while a quick one fails", async () => {
    const { tools, ran } = scene({ fails: { "check:todos": "a todo" } });
    expect(checks(await workGates(tools, { lockedAt: "j" }))).toEqual([
      "check:todos",
    ]);
    expect(ran.filter((line) => line.startsWith("heavy"))).toEqual([]);
  });

  it("run both suites even if the first fails, and skip mutation", async () => {
    const { tools, ran } = scene({ fails: { "test:integration": "red" } });
    expect(checks(await workGates(tools, { lockedAt: "j" }))).toEqual([
      "test:integration",
    ]);
    expect(ran.at(-1)).toBe("heavy test:e2e");
  });

  it("find a changed locked file, unless it is as main has it", async () => {
    const changed = ["specs/a.md", "docs/b.md", "apps/c.ts"];
    const { tools } = scene({
      changed,
      blobs: {
        "HEAD:specs/a.md": "weaker",
        [`${MAIN}:specs/a.md`]: "strict",
        "HEAD:docs/b.md": "same",
        [`${MAIN}:docs/b.md`]: "same",
      },
    });
    const result = await workGates(tools, { lockedAt: "j" });
    expect(checks(result)).toEqual(["locks"]);
    expect(result.failures[0]?.output).toContain("specs/a.md");
    expect(result.failures[0]?.output).not.toContain("docs/b.md");
  });
});

describe("the mutation floor", () => {
  const targets = [
    { path: "apps/a", files: ["src/x.ts", "src/y.ts"] },
    { path: "apps/b", files: ["src/z.ts"] },
  ];
  const strykerA = "exec stryker run --mutate src/x.ts,src/y.ts";
  const strykerB = "exec stryker run --mutate src/z.ts";

  it("scores the changed files of each package, and keeps the scores", async () => {
    const { tools, ran } = scene({ targets });
    expect(await workGates(tools, { lockedAt: "j" })).toEqual({
      failures: [],
      mutation: "| apps/a | 90% |",
    });
    expect(ran.slice(-3)).toEqual([
      `heavy ${strykerA} in apps/a`,
      `heavy ${strykerB} in apps/b`,
      "mutation:floor apps/a apps/b",
    ]);
  });

  it("skips a package whose files no unit test reaches", async () => {
    const { tools, ran } = scene({
      targets,
      fails: { [strykerA]: "ERROR No tests were executed" },
    });
    expect(checks(await workGates(tools, { lockedAt: "j" }))).toEqual([]);
    expect(ran.at(-1)).toBe("mutation:floor apps/b");
  });

  it.each([
    ["--silent mutation:targets", "mutation:targets"],
    [strykerA, "stryker apps/a"],
    ["mutation:floor apps/a apps/b", "mutation:floor"],
  ])("fails when `%s` does", async (script, check) => {
    const { tools } = scene({ targets, fails: { [script]: "broke" } });
    expect(checks(await workGates(tools, { lockedAt: "j" }))).toEqual([check]);
  });
});

describe("the stall rule", () => {
  const same = (n: number) => ({
    failures: [
      failure(
        "test",
        `\u001b[31m✗ signs in\u001b[0m 1${String(n)} ms\nok ${String(n)}`,
      ),
    ],
  });
  const other = { failures: [failure("test", "✗ signs out")] };

  it("blocks when one check fails the same way three times running", () => {
    const rule = new StallRule();
    rule.record(same(1));
    rule.record(same(2));
    expect(() => {
      rule.record(same(3));
    }).toThrow(Blocked);
  });

  it("starts over when that failure goes away", () => {
    const rule = new StallRule();
    for (const result of [same(1), same(2), other, same(3), same(4)]) {
      rule.record(result);
    }
    expect(() => {
      rule.record(same(5));
    }).toThrow("test failed the same way 3 times");
  });

  it("keeps the end of a long output", () => {
    expect(failure("x", "a".repeat(9000) + "end").output).toHaveLength(8000);
    expect(failure("x", "a".repeat(9000) + "end").output).toMatch(/end$/);
  });
});
