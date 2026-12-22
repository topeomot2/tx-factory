import { describe, expect, it } from "vitest";
import {
  approvalProblems,
  commandProblems,
  commitProblems,
  doneSteps,
  editProblems,
  issueApproval,
  prProblems,
  shellWriteTargets,
} from "./hooks.ts";

const locks = {
  planner: ["AGENTS.md", "packages/checks/**"],
  implementer: ["specs/**", "packages/contracts/**"],
};

describe("hooks", () => {
  it("CHK-79: an edit on a task branch may not touch the rules; elsewhere not specs or contracts either", () => {
    const files = [
      "apps/api/src/orders.ts",
      "apps/api/src/orders.test.ts",
      "specs/modules/orders.md",
      "packages/contracts/src/order.ts",
      "packages/contracts/src/order.test.ts",
      "AGENTS.md",
    ];
    const problems = (branch: string) =>
      files.map((file) => editProblems({ branch, file, locks }).length);

    expect(problems("task/113")).toEqual([0, 0, 0, 0, 0, 1]);
    expect(problems("claude/x")).toEqual([0, 0, 1, 1, 0, 1]);
    expect(problems("spec/orders")).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it("CHK-29: only the owner approves a spec", () => {
    const spec = (status: string, body: string) =>
      `---\nid: ORD\nstatus: ${status}\n---\n\n${body}`;
    const draftReq = "### ORD-2: Adds tax [draft]\n";

    expect([
      approvalProblems(spec("draft", ""), spec("approved", "")).length,
      approvalProblems(
        spec("approved", draftReq),
        spec("approved", "### ORD-2: Adds tax\n"),
      ).length,
      approvalProblems(spec("approved", ""), spec("approved", draftReq)).length,
    ]).toEqual([1, 1, 0]);
  });

  it.each([
    ["sed -i 's/a b/c/' specs/x.md", ["specs/x.md"]],
    ["echo hi > a.txt 2>&1", ["a.txt"]],
    ["cat a | tee b.txt", ["b.txt"]],
    ["mv a.ts b.ts && rm -f c.ts", ["a.ts", "b.ts", "c.ts"]],
    ["git rm d.ts", ["d.ts"]],
    ["cp a.ts dir/", ["dir/"]],
    ["perl -pi -e 's/x/y/' e.ts", ["e.ts"]],
    ["ls > /dev/null", []],
    ["sed 's/x/y/' f.ts", []],
  ])("CHK-30: %s writes %j", (command, targets) => {
    expect(shellWriteTargets(command)).toEqual(targets);
  });

  it.each([
    ["git commit --no-verify -m x", 1],
    ["git commit -nm x", 1],
    ["git push --no-verify", 1],
    ["LEFTHOOK=0 git commit -m x", 1],
    ["gh pr merge 3 --squash", 1],
    ["gh pr review 3 --approve", 1],
    ["gh api -X PUT repos/o/r/pulls/3/merge", 1],
    ['git commit -m "no verify"', 0],
    ["gh pr review 3 --comment -b ok", 0],
    ["git push -n origin spec/x", 0],
  ])("CHK-31: %s has %i problem(s)", (command, count) => {
    expect(commandProblems(command)).toHaveLength(count);
  });

  it.each([
    ["main", 0],
    ["spec/orders", 1],
  ] as const)("CHK-80: a PR into %s has %i problem(s)", (base, count) => {
    expect(prProblems({ base })).toHaveLength(count);
  });

  it.each([
    ["main", 1],
    ["task/113", 0],
    ["spec/orders", 0],
    ["claude/x", 0],
  ] as const)("CHK-81: a commit on %s has %i problem(s)", (branch, count) => {
    expect(commitProblems({ branch })).toHaveLength(count);
  });

  it("CHK-82: done runs the checks CI runs on the branch", () => {
    const run = (branch: string) =>
      doneSteps(branch).map(({ script, env }) =>
        env["PR_DRAFT"] === undefined
          ? script
          : `${script} PR_DRAFT=${env["PR_DRAFT"]}`,
      );
    const always = [
      "check",
      "format:check",
      "check:spec-ids",
      "check:todos PR_DRAFT=false",
    ];

    expect([run("task/113"), run("spec/orders"), run("main")]).toEqual([
      [...always, "check:locks"],
      [...always, "check:locks"],
      always,
    ]);
  });

  it.each([
    ["no events", [], false],
    ["labeled by the owner", [["labeled", "owner"]], true],
    ["labeled by someone else", [["labeled", "bot"]], false],
    [
      "labeled by the owner, then removed",
      [
        ["labeled", "owner"],
        ["unlabeled", "owner"],
      ],
      false,
    ],
    [
      "labeled by someone else, then by the owner",
      [
        ["labeled", "bot"],
        ["unlabeled", "bot"],
        ["labeled", "owner"],
      ],
      true,
    ],
  ] as const)(
    "CHK-36: a spec issue %s is approved: %s",
    (_, events, approved) => {
      const list = [
        { event: "labeled", actor: "owner", label: "spec" },
        ...events.map(([event, actor]) => ({
          event,
          actor,
          label: "approved",
        })),
      ];

      expect(issueApproval(list, ["owner"]).approved).toBe(approved);
    },
  );

  it.each([
    ["gh issue edit 4 --add-label approved", 1],
    ["gh issue edit 4 --add-label spec,approved", 1],
    ["gh pr edit 4 --remove-label approved", 1],
    ["gh api -X POST repos/o/r/issues/4/labels -f labels[]=approved", 1],
    ["gh api -X DELETE repos/o/r/issues/4/labels/approved", 1],
    ["gh issue edit 4 --add-label spec", 0],
    ["gh api repos/o/r/issues/4/labels", 0],
  ])("CHK-37: %s has %i problem(s)", (command, count) => {
    expect(commandProblems(command)).toHaveLength(count);
  });

  it("CHK-38: a spec may be approved in a PR when it names an approved spec issue", () => {
    const spec = (status: string, issue: string) =>
      `---\nid: ORD\nstatus: ${status}\n${issue}---\n\n### ORD-1: Totals\n`;
    const approvedIssues = (issue: number) => issue === 12;

    expect([
      approvalProblems(
        spec("draft", ""),
        spec("approved", "issue: 12\n"),
        approvedIssues,
      ).length,
      approvalProblems(
        spec("draft", ""),
        spec("approved", "issue: 13\n"),
        approvedIssues,
      ).length,
      approvalProblems(spec("draft", ""), spec("approved", ""), approvedIssues)
        .length,
    ]).toEqual([0, 1, 1]);
  });
});
