import { describe, expect, it } from "vitest";
import {
  classifyFailure,
  filesToRestore,
  parseProof,
  proofPath,
  type RedProof,
  redProblems,
  redTestFiles,
  unprovenIds,
} from "./red.ts";

const failed = (title: string, message: string) => ({
  title,
  status: "failed",
  failureMessages: [message],
});

describe("RED check", () => {
  it.each([
    ["AssertionError: expected 404 to be 200", "assertion"],
    ["Error: NotImplemented\n    at createOrder", "not-implemented"],
    ["Error: Cannot find module './orders.ts'", "other"],
    ["TypeError: Cannot read properties of undefined", "other"],
  ] as const)("CHK-7: classifies %j as %s", (message, kind) => {
    expect(classifyFailure([message])).toBe(kind);
  });

  it("CHK-16: says when fast-check hid why a property failed", () => {
    const problems = redProblems(new Set(["ORD-4"]), [
      failed(
        "ORD-4: totals are never negative",
        "Error: Property failed after 1 tests\nCounterexample: [0]",
      ),
    ]);

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("includeErrorInReport");
  });

  it("CHK-8: accepts new tests that fail with an assertion or NotImplemented", () => {
    const problems = redProblems(new Set(["ORD-1", "ORD-2"]), [
      failed("ORD-1: creates an order", "AssertionError: expected 1 to be 2"),
      failed("ORD-2: rejects an empty cart", "Error: NotImplemented"),
    ]);

    expect(problems).toEqual([]);
  });

  it("CHK-9: reports new tests that pass, fail for the wrong reason, or never ran", () => {
    const problems = redProblems(new Set(["ORD-1", "ORD-2", "ORD-3"]), [
      {
        title: "ORD-1: creates an order",
        status: "passed",
        failureMessages: [],
      },
      failed(
        "ORD-2: rejects an empty cart",
        "Error: Cannot find module './orders.ts'",
      ),
    ]);

    expect(problems).toEqual([
      "ORD-1: creates an order: passes before any implementation exists",
      "ORD-2: rejects an empty cart: fails for the wrong reason: Error: Cannot find module './orders.ts'",
      "ORD-3: no test with this ID ran",
    ]);
  });

  it("CHK-10: ignores tests whose requirement is not new", () => {
    const problems = redProblems(new Set(["ORD-2"]), [
      {
        title: "ORD-1: creates an order",
        status: "passed",
        failureMessages: [],
      },
      failed(
        "ORD-2: rejects an empty cart",
        "AssertionError: expected true to be false",
      ),
    ]);

    expect(problems).toEqual([]);
  });

  it("CHK-12: puts unlocked files back as they were at the proof's commit", () => {
    const plan = filesToRestore({
      changes: [
        { status: "M", path: "apps/shop/src/orders.ts" },
        { status: "A", path: "apps/shop/src/orders-db.ts" },
        { status: "D", path: "apps/shop/src/old.ts" },
        { status: "M", path: "apps/shop/src/orders.test.ts" },
        { status: "M", path: "specs/modules/orders.md" },
      ],
      locked: ["**/*.test.ts", "specs/modules/**"],
    });

    expect(plan).toEqual({
      restore: ["apps/shop/src/orders.ts", "apps/shop/src/old.ts"],
      remove: ["apps/shop/src/orders-db.ts"],
    });
  });

  it("CHK-13: judges unit and property tests, and skips contract and checks tests", () => {
    const files = redTestFiles([
      "packages/contracts/src/orders.test.ts",
      "packages/checks/src/red.test.ts",
      "apps/shop/src/orders.test.ts",
      "apps/shop/src/orders.property.test.ts",
      "apps/shop/src/db.integration.test.ts",
      "apps/shop/src/orders.ts",
    ]);

    expect(files).toEqual({
      judged: [
        "apps/shop/src/orders.test.ts",
        "apps/shop/src/orders.property.test.ts",
      ],
      skipped: [
        "packages/contracts/src/orders.test.ts",
        "packages/checks/src/red.test.ts",
      ],
    });
  });

  it.each([
    ["impl/orders", "red/orders.json"],
    ["spec/orders", "red/orders.json"],
    ["claude/fix-x", "red/claude-fix-x.json"],
  ] as const)("CHK-23: branch %s keeps its red proof at %s", (branch, path) => {
    expect(proofPath(branch)).toBe(path);
  });

  it("CHK-24: reads a red proof", () => {
    const json = {
      commit: "a".repeat(40),
      recordedAt: "2026-11-30T05:00:00.000Z",
      results: [
        {
          id: "ORD-1",
          title: "ORD-1: creates an order",
          file: "apps/shop/src/orders.test.ts",
          reason: "not-implemented",
          message: "Error: NotImplemented",
        },
      ],
    };

    expect(parseProof(json)).toEqual(json);
  });

  it.each([
    ["a list", []],
    ["a short commit", { commit: "abc123", recordedAt: "x", results: [] }],
    ["no results", { commit: "a".repeat(40), recordedAt: "x" }],
    [
      "a result with no id",
      { commit: "a".repeat(40), recordedAt: "x", results: [{ title: "t" }] },
    ],
  ])("CHK-24: says what is wrong with a proof with %s", (_, json) => {
    expect(typeof parseProof(json)).toBe("string");
  });

  it("CHK-25: lists the requirements a proof does not cover", () => {
    const entry = (id: string) => ({
      id,
      title: `${id}: x`,
      file: "apps/shop/src/orders.test.ts",
      reason: "assertion" as const,
      message: "AssertionError",
    });
    const proof: RedProof = {
      commit: "a".repeat(40),
      recordedAt: "2026-11-30T05:00:00.000Z",
      results: [entry("ORD-1"), entry("ORD-2"), entry("ORD-2")],
    };

    expect(unprovenIds(proof, ["ORD-3", "ORD-1", "ORD-2", "ORD-0"])).toEqual([
      "ORD-0",
      "ORD-3",
    ]);
  });
});
