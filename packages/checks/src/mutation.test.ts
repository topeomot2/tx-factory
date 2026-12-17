import { describe, expect, it } from "vitest";
import {
  mutationFloorProblems,
  mutationScore,
  mutationTargets,
} from "./mutation.ts";

describe("mutation on changed files", () => {
  it("CHK-56: mutation runs only on changed files the package mutates", () => {
    const packages = [
      {
        path: "packages/checks",
        mutate: ["src/**/*.ts", "!src/**/*.test.ts", "!src/cli/**"],
      },
      { path: "apps/web", mutate: ["src/client.ts"] },
    ];

    expect(
      mutationTargets(packages, [
        "packages/checks/src/owner-review.ts",
        "packages/checks/src/owner-review.test.ts",
        "packages/checks/src/cli/owner-review.ts",
        "apps/api/src/app.ts",
      ]),
    ).toEqual([{ path: "packages/checks", files: ["src/owner-review.ts"] }]);
  });

  it("CHK-73: the mutation score counts only covered mutants, against a floor", () => {
    const report = (counts: Record<string, number>) => ({
      files: {
        "src/a.ts": {
          mutants: Object.entries(counts).flatMap(([status, n]) =>
            Array.from({ length: n }, () => ({ status })),
          ),
        },
      },
    });

    const low = mutationScore(
      report({
        Killed: 6,
        Timeout: 1,
        Survived: 4,
        NoCoverage: 5,
        CompileError: 1,
      }),
    );
    expect(low.score).toBeCloseTo(63.64, 2);
    expect(
      mutationFloorProblems(
        [{ path: "packages/checks", score: low.score }],
        70,
      ),
    ).toEqual([
      "packages/checks killed 63.6% of covered mutants, below the 70% floor",
    ]);

    const even = mutationScore(report({ Killed: 7, Survived: 3 }));
    expect(even.score).toBe(70);
    expect(
      mutationFloorProblems(
        [{ path: "packages/checks", score: even.score }],
        70,
      ),
    ).toEqual([]);

    const none = mutationScore(report({ NoCoverage: 4 }));
    expect(none.score).toBeUndefined();
    expect(
      mutationFloorProblems(
        [{ path: "packages/checks", score: none.score }],
        70,
      ),
    ).toEqual([]);
  });
});
