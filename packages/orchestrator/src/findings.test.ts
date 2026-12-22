import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findingsPath, logFindings } from "./findings.ts";

const env = () => ({ stateDir: mkdtempSync(join(tmpdir(), "findings-")) });
const at = () => new Date("2026-12-21T06:00:00Z");

describe("the findings log", () => {
  it("adds one line per finding, after the ones already there", () => {
    const where = env();
    logFindings(
      where,
      { issue: 7, attempt: 1, source: "critic", findings: [{ a: 1 }] },
      at,
    );
    logFindings(
      where,
      {
        issue: 7,
        attempt: 1,
        source: "reviewer",
        findings: [{ b: 2 }, { c: 3 }],
      },
      at,
    );
    const lines = readFileSync(findingsPath(where), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as unknown);
    expect(lines).toEqual([
      {
        at: "2026-12-21T06:00:00.000Z",
        issue: 7,
        attempt: 1,
        source: "critic",
        finding: { a: 1 },
      },
      expect.objectContaining({ source: "reviewer", finding: { b: 2 } }),
      expect.objectContaining({ source: "reviewer", finding: { c: 3 } }),
    ]);
  });

  it("writes nothing when there is nothing to log", () => {
    const where = env();
    logFindings(where, {
      issue: 7,
      attempt: 1,
      source: "critic",
      findings: [],
    });
    expect(existsSync(findingsPath(where))).toBe(false);
  });
});
