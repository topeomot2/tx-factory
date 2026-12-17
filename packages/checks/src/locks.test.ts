import { describe, expect, it } from "vitest";
import {
  fillOnlyFiles,
  fillProblems,
  lockViolations,
  workKind,
} from "./locks.ts";

const locked = ["specs/**", "packages/contracts/**", "**/*.test.ts"];

// Test calls are built from parts, so the checks do not read these
// fixtures as tests of this file.
const q = '"';
const todo = ["it", "todo"].join(".");
const fixme = ["test", "fixme"].join(".");

describe("locks", () => {
  it.each([
    ["spec/orders", "spec"],
    ["impl/orders", "impl"],
    ["main", "impl"],
    ["feature/spec/x", "impl"],
  ] as const)("CHK-4: branch %s is %s work", (branch, kind) => {
    expect(workKind(branch)).toBe(kind);
  });

  it("CHK-5: implementation work may not touch locked paths", () => {
    const changedFiles = [
      "apps/api/src/app.ts",
      "apps/api/src/app.test.ts",
      "specs/product/health.md",
      "packages/contracts/src/error.ts",
    ];

    expect(lockViolations({ kind: "impl", changedFiles, locked })).toEqual([
      "apps/api/src/app.test.ts",
      "specs/product/health.md",
      "packages/contracts/src/error.ts",
    ]);
  });

  it("CHK-6: spec work may touch locked paths", () => {
    expect(
      lockViolations({
        kind: "spec",
        changedFiles: ["specs/product/health.md"],
        locked,
      }),
    ).toEqual([]);
  });

  it("CHK-21: test files and fakes are fill-only, unless hard locked", () => {
    const files = fillOnlyFiles({
      changedFiles: [
        "apps/shop/src/orders.ts",
        "apps/shop/src/orders.test.ts",
        "apps/shop/src/testing/fake-store.ts",
        "packages/contracts/src/orders.test.ts",
        "tests/e2e/src/orders.spec.ts",
        "tests/e2e/playwright.config.ts",
      ],
      fill: ["**/*.test.ts", "**/src/testing/**", "tests/e2e/src/**"],
      hard: ["packages/contracts/**", "tests/e2e/*"],
    });

    expect(files).toEqual([
      "apps/shop/src/orders.test.ts",
      "apps/shop/src/testing/fake-store.ts",
      "tests/e2e/src/orders.spec.ts",
    ]);
  });

  it("CHK-22: filling todos and adding lines and imports is allowed", () => {
    const before = [
      'import { describe, it } from "vitest";',
      "",
      'describe("orders", () => {',
      `  it(${q}ORD-1: lists orders${q}, () => {`,
      "    expect(list()).toEqual([]);",
      "  });",
      `  ${todo}(`,
      `    ${q}ORD-2: creates an order with a long name${q},`,
      "  );",
      `  ${fixme}(${q}ORD-3: checks out${q}, () => {});`,
      "});",
    ].join("\n");
    const after = [
      'import { describe, expect, it } from "vitest";',
      'import { create } from "./orders.ts";',
      "",
      'describe("orders", () => {',
      `  it(${q}ORD-1: lists orders${q}, () => {`,
      "    expect(list()).toEqual([]);",
      "  });",
      `  it(${q}ORD-2: creates an order with a long name${q}, () => {`,
      "    expect(create().id).toBe(1);",
      "  });",
      `  test(${q}ORD-3: checks out${q}, () => {});`,
      "});",
    ].join("\n");

    expect(fillProblems(before, after)).toEqual([]);
  });

  it("CHK-22: changing or removing a line that was there is not allowed", () => {
    const before = [
      `it(${q}ORD-1: lists orders${q}, () => {`,
      "  expect(list()).toEqual([]);",
      "});",
      `it(${q}ORD-4: totals an order${q}, () => {});`,
    ].join("\n");
    const after = [
      `it(${q}ORD-1: lists orders${q}, () => {`,
      "  expect(list()).toBeDefined();",
      "});",
    ].join("\n");

    expect(fillProblems(before, after)).toEqual([
      "changed or removed: expect(list()).toEqual([]);",
      `changed or removed: it(${q}ORD-4: totals an order${q}, () => {});`,
    ]);
    expect(fillProblems(before, undefined)).toEqual(["deleted"]);
  });
});
