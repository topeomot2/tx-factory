import { describe, expect, it } from "vitest";
import {
  type FileChange,
  labelMatch,
  linkedIssues,
  ownerReviewComment,
  ownerReviewRules,
  parseDiff,
  ruleMatches,
  sizeMatch,
} from "./owner-review.ts";

function change(path: string, added: string[] = [], removed = 0): FileChange {
  return {
    path,
    added: added.map((text, i) => ({ line: i + 1, text })),
    addedCount: added.length,
    removedCount: removed,
  };
}

describe("owner review", () => {
  it("CHK-48: reads the owner review rules from factory.json", () => {
    const good = ownerReviewRules({
      ownerReview: {
        rules: [
          {
            name: "database",
            paths: ["apps/*/migrations/**"],
            patterns: ["\\bcreate\\s+table\\b"],
          },
        ],
        size: { files: 40, lines: 1500 },
      },
    });
    expect(good.ok).toBe(true);
    if (!good.ok) return;
    expect(good.value.size).toEqual({ files: 40, lines: 1500 });
    expect(good.value.rules).toHaveLength(1);
    const [rule] = good.value.rules;
    expect(rule?.name).toBe("database");
    expect(rule?.paths).toEqual(["apps/*/migrations/**"]);
    expect(rule?.patterns[0]?.test("CREATE TABLE users")).toBe(true);

    const bad = ownerReviewRules({
      ownerReview: {
        rules: [{ name: "data", paths: [], patterns: ["delete (from"] }],
        size: { files: 40, lines: 1500 },
      },
    });
    expect(bad.ok ? [] : bad.problems).toEqual([
      'rule "data": "delete (from" is not a valid pattern',
    ]);

    const missing = ownerReviewRules({ approvers: [] });
    expect(missing.ok ? [] : missing.problems).toEqual([
      'factory.json has no "ownerReview"',
    ]);
  });

  it("CHK-49: reads the files and added lines of a diff", () => {
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "index 1111111..2222222 100644",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -10,3 +10,4 @@ export function a() {",
      " const keep = 1;",
      "-const old = 2;",
      "+const one = 2;",
      "+const two = 3;",
      "diff --git a/src/new.ts b/src/new.ts",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/src/new.ts",
      "@@ -0,0 +1 @@",
      "+export const x = 1;",
      "diff --git a/src/gone.ts b/src/gone.ts",
      "deleted file mode 100644",
      "--- a/src/gone.ts",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-a",
      "-b",
      "diff --git a/src/old-name.ts b/src/new-name.ts",
      "similarity index 100%",
      "rename from src/old-name.ts",
      "rename to src/new-name.ts",
      "",
    ].join("\n");

    expect(parseDiff(diff)).toEqual([
      {
        path: "src/a.ts",
        added: [
          { line: 11, text: "const one = 2;" },
          { line: 12, text: "const two = 3;" },
        ],
        addedCount: 2,
        removedCount: 1,
      },
      {
        path: "src/new.ts",
        added: [{ line: 1, text: "export const x = 1;" }],
        addedCount: 1,
        removedCount: 0,
      },
      { path: "src/gone.ts", added: [], addedCount: 0, removedCount: 2 },
      { path: "src/new-name.ts", added: [], addedCount: 0, removedCount: 0 },
    ]);
  });

  it("CHK-50: a rule matches a changed file by path", () => {
    const rules = [
      { name: "database", paths: ["apps/*/migrations/**"], patterns: [] },
    ];

    expect(
      ruleMatches(rules, [
        change("apps/api/migrations/0001_users.sql"),
        change("apps/api/src/app.ts", ["const a = 1;"]),
      ]),
    ).toEqual([
      { rule: "database", file: "apps/api/migrations/0001_users.sql" },
    ]);
  });

  it("CHK-51: a rule matches an added line by pattern, never a removed one", () => {
    const rules = [
      { name: "data", paths: [], patterns: [/\bdelete\s+from\b/i] },
    ];
    const first: FileChange = {
      path: "apps/api/src/store.ts",
      added: [
        { line: 11, text: "const a = 1;" },
        { line: 12, text: "  DELETE FROM users;" },
      ],
      addedCount: 2,
      removedCount: 0,
    };
    const second = change("apps/api/src/other.ts", [], 1);

    expect(ruleMatches(rules, [first, second])).toEqual([
      {
        rule: "data",
        file: "apps/api/src/store.ts",
        line: 12,
        text: "DELETE FROM users;",
      },
    ]);
  });

  it("CHK-52: large changes match the size rule", () => {
    const size = { files: 40, lines: 1500 };
    const files = (count: number, linesEach: number) =>
      Array.from({ length: count }, (_, i) => ({
        ...change(`f${String(i)}.ts`),
        addedCount: linesEach,
      }));
    const fifteenHundred = files(40, 0).map((file, i) =>
      i === 0 ? { ...file, addedCount: 1000, removedCount: 500 } : file,
    );
    const fifteenOhOne = files(10, 0).map((file, i) =>
      i === 0 ? { ...file, addedCount: 1501 } : file,
    );

    expect(sizeMatch(size, files(41, 0))).toEqual([
      { rule: "size", detail: "41 files (more than 40)" },
    ]);
    expect(sizeMatch(size, fifteenHundred)).toEqual([]);
    expect(sizeMatch(size, fifteenOhOne)).toEqual([
      { rule: "size", detail: "1501 lines (more than 1500)" },
    ]);
  });

  it("CHK-53: reads the issues a PR description names", () => {
    expect(linkedIssues("Closes #12\n\nPart of #15, see #20")).toEqual([
      12, 15,
    ]);
    expect(linkedIssues("No issue here")).toEqual([]);
  });

  it("CHK-54: the owner-review label on the PR or its issue always matches", () => {
    expect(labelMatch(["spec"], new Map([[12, ["owner-review"]]]))).toEqual([
      { rule: "label", detail: "`owner-review` on #12" },
    ]);
    expect(labelMatch(["owner-review"], new Map())).toEqual([
      { rule: "label", detail: "`owner-review` on this PR" },
    ]);
    expect(labelMatch(["spec"], new Map([[12, ["approved"]]]))).toEqual([]);
  });

  it("CHK-55: the owner review comment lists each match", () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      rule: "infra",
      file: `.github/workflows/w${String(i)}.yml`,
    }));
    const comment = ownerReviewComment([
      { rule: "database", file: "apps/api/migrations/0001_users.sql" },
      {
        rule: "data",
        file: "apps/api/src/store.ts",
        line: 12,
        text: "DELETE FROM users;",
      },
      { rule: "size", detail: "41 files (more than 40)" },
      ...many,
    ]);

    expect(comment.startsWith("<!-- owner-review -->\n")).toBe(true);
    expect(comment).toContain("4 rule(s) matched");
    expect(comment).toContain(
      "- **database**\n  - `apps/api/migrations/0001_users.sql`",
    );
    expect(comment).toContain(
      "- **data**\n  - `apps/api/src/store.ts:12`: `DELETE FROM users;`",
    );
    expect(comment).toContain("- **size**\n  - 41 files (more than 40)");
    expect(comment).toContain("`.github/workflows/w9.yml`");
    expect(comment).not.toContain("`.github/workflows/w10.yml`");
    expect(comment).toContain("  - and 2 more");
    expect(comment).toContain(
      "fails until an approver approves the PR's latest commit",
    );
    expect(comment).not.toContain("Shadow mode");
    expect(ownerReviewComment([])).toBe(
      "<!-- owner-review -->\n**Owner review:** No owner review rule matched.\n",
    );
  });
});
