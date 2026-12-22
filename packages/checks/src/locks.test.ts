import { describe, expect, it } from "vitest";
import { APPROVAL_COMMIT, lockViolations, workKind } from "./locks.ts";

const locks = {
  planner: ["AGENTS.md", "packages/checks/**"],
  implementer: ["specs/**", "packages/contracts/**"],
};

const files = {
  code: "apps/api/src/app.ts",
  test: "apps/api/src/app.test.ts",
  rule: "AGENTS.md",
  spec: "specs/product/health.md",
  contract: "packages/contracts/src/error.ts",
  contractTest: "packages/contracts/src/error.test.ts",
};

describe("locks", () => {
  it.each([
    ["spec/orders", "rules"],
    ["task/113", "task"],
    ["task/orders", "other"],
    ["impl/orders", "other"],
    ["main", "other"],
    ["feature/spec/x", "other"],
  ] as const)("CHK-75: branch %s is %s work", (branch, kind) => {
    expect(workKind(branch)).toBe(kind);
  });

  it("CHK-76: a task may not change the rules, nor specs or contracts after its approval commit", () => {
    const changedFiles = Object.values(files);
    expect(
      lockViolations({
        kind: "task",
        changedFiles,
        sinceApproval: [files.code, files.contractTest, files.contract],
        locks,
      }),
    ).toEqual([files.rule, files.contract]);
    expect(
      lockViolations({
        kind: "task",
        changedFiles: [files.spec, files.code],
        sinceApproval: [files.code],
        locks,
      }),
    ).toEqual([]);
    expect(
      APPROVAL_COMMIT.test("Record the owner's approval of #113 in its specs"),
    ).toBe(true);
    expect(APPROVAL_COMMIT.test("Record the owner's approval")).toBe(false);
  });

  it("CHK-77: other work may not change the rules, specs or contracts, except contract tests", () => {
    expect(
      lockViolations({
        kind: "other",
        changedFiles: Object.values(files),
        sinceApproval: [],
        locks,
      }),
    ).toEqual([files.rule, files.spec, files.contract]);
  });

  it("CHK-78: rule work may change anything", () => {
    expect(
      lockViolations({
        kind: "rules",
        changedFiles: Object.values(files),
        sinceApproval: Object.values(files),
        locks,
      }),
    ).toEqual([]);
  });
});
