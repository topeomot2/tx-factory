import { describe, expect, it } from "vitest";
import {
  approvalProblems,
  baseFor,
  commandProblems,
  commitProblems,
  doneSteps,
  editProblems,
  issueApproval,
  messageProblems,
  prProblems,
  shellWriteTargets,
} from "./hooks.ts";

const paths = {
  hard: ["packages/contracts/**", "specs/product/**"],
  light: ["specs/modules/**"],
  fill: ["**/*.test.ts", "**/src/testing/**"],
};
const fill = paths.fill;

// Test calls are built from parts, so the checks do not read these
// fixtures as tests of this file.
const q = '"';
const todo = ["it", "todo"].join(".");
const real = "it";
const filledBefore = [
  `${real}(${q}ORD-1: totals an order${q}, () => {`,
  "  expect(total([])).toBe(0);",
  "});",
  `${todo}(${q}ORD-2: adds tax${q});`,
].join("\n");
const filledAfter = [
  `${real}(${q}ORD-1: totals an order${q}, () => {`,
  "  expect(total([])).toBe(0);",
  "});",
  `${real}(${q}ORD-2: adds tax${q}, () => {`,
  "  expect(tax(10)).toBe(2);",
  "});",
].join("\n");

describe("hooks", () => {
  it.each([
    ["impl/orders", "origin/spec/orders"],
    ["spec/orders", "origin/main"],
    ["claude/fix-x", "origin/main"],
    ["main", "origin/main"],
  ])("CHK-26: %s is compared with %s", (branch, base) => {
    expect(baseFor(branch)).toBe(base);
  });

  it("CHK-27: an implementation edit may not touch a locked path, a proved test or an existing test line", () => {
    const edit = (
      file: string,
      before: string | undefined,
      after: string | undefined,
    ) =>
      editProblems({
        branch: "impl/orders",
        file,
        paths,
        proved: ["apps/api/src/proved.test.ts"],
        before,
        after,
      }).length;

    expect([
      edit("apps/api/src/orders.ts", "a", "b"),
      edit("specs/modules/orders.md", "a", "b"),
      edit("apps/api/src/proved.test.ts", filledAfter, `${filledAfter}\n`),
      edit("apps/api/src/orders.test.ts", filledBefore, filledAfter),
      edit(
        "apps/api/src/orders.test.ts",
        filledBefore,
        filledAfter.replace("toBe(0)", "toBe(1)"),
      ),
      edit("apps/api/src/new.test.ts", undefined, filledAfter),
      edit("packages/contracts/src/order.test.ts", "a", "b"),
    ]).toEqual([0, 1, 1, 0, 1, 0, 1]);
  });

  it("CHK-28: spec work may edit anything", () => {
    const files = [
      "specs/modules/orders.md",
      "apps/api/src/proved.test.ts",
      "packages/contracts/src/order.ts",
    ];

    const problems = files.flatMap((file) =>
      editProblems({
        branch: "spec/orders",
        file,
        paths,
        proved: ["apps/api/src/proved.test.ts"],
        before: "a",
        after: undefined,
      }),
    );

    expect(problems).toEqual([]);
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
    ["spec/orders", "main", true, 0],
    ["spec/orders", "main", false, 1],
    ["impl/orders", "spec/orders", false, 0],
    ["impl/orders", "main", false, 1],
    ["claude/x", "main", true, 1],
    ["claude/x", "spec/orders", false, 0],
  ] as const)(
    "CHK-32: a PR from %s into %s (draft %s) has %i problem(s)",
    (head, base, draft, count) => {
      expect(prProblems({ head, base, draft })).toHaveLength(count);
    },
  );

  it.each([
    ["main", ["a.ts"], false, 1],
    ["impl/orders", ["a.test.ts", "src/testing/fake.ts"], false, 0],
    ["impl/orders", ["red/orders.json"], false, 0],
    ["impl/orders", ["red/orders.json", "a.test.ts"], false, 1],
    ["impl/orders", ["a.test.ts", "a.ts"], false, 1],
    ["impl/orders", ["a.ts"], true, 0],
    ["spec/orders", ["a.ts"], false, 0],
  ] as const)(
    "CHK-33: on %s, committing %j (proof committed: %s) has %i problem(s)",
    (branch, staged, hasProof, count) => {
      expect(commitProblems({ branch, staged, fill, hasProof })).toHaveLength(
        count,
      );
    },
  );

  it.each([
    ["impl/orders", true, false, "ACC-3, ACC-4: check the password", 0],
    ["impl/orders", true, false, "check the password", 1],
    ["impl/orders", true, false, "ACC-3 check", 1],
    ["impl/orders", true, false, "Merge branch 'spec/orders'", 0],
    ["impl/orders", true, true, "Red proof for orders", 0],
    ["impl/orders", false, false, "add tests", 0],
    ["spec/orders", true, false, "add spec", 0],
  ] as const)(
    "CHK-34: on %s (proof %s, proof only %s), %j has %i problem(s)",
    (branch, hasProof, proofOnly, message, count) => {
      expect(
        messageProblems({ branch, hasProof, proofOnly, message }),
      ).toHaveLength(count);
    },
  );

  it("CHK-35: done runs the checks CI runs on the branch", () => {
    const run = (branch: string) =>
      doneSteps(branch).map(({ script, env }) =>
        env["PR_DRAFT"] === undefined
          ? script
          : `${script} PR_DRAFT=${env["PR_DRAFT"]}`,
      );
    const always = ["check", "format:check", "check:spec-ids"];

    expect([run("spec/orders"), run("impl/orders"), run("main")]).toEqual([
      [...always, "check:todos PR_DRAFT=true", "check:locks"],
      [...always, "check:todos PR_DRAFT=false", "check:locks", "check:red"],
      [...always, "check:todos PR_DRAFT=false"],
    ]);
  });

  it("CHK-57: the tests stage of done runs typecheck and lint instead of check", () => {
    const scripts = (stage?: "tests") =>
      doneSteps("impl/orders", stage).map(({ script }) => script);

    expect(scripts("tests")).toEqual([
      "typecheck",
      "lint",
      "format:check",
      "check:spec-ids",
      "check:todos",
      "check:locks",
      "check:red",
    ]);
    expect(scripts()).toEqual([
      "check",
      "format:check",
      "check:spec-ids",
      "check:todos",
      "check:locks",
      "check:red",
    ]);
  });

  it.each([
    ["FACTORY_STAGE=tests git push", 1],
    ["export FACTORY_STAGE=tests", 1],
    ["git push", 0],
  ] as const)("CHK-58: %s has %i problem(s)", (command, count) => {
    expect(commandProblems(command)).toHaveLength(count);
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
