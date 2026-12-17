import { describe, expect, it } from "vitest";
import { digestBody, type MergedPr } from "./digest.ts";

describe("weekly digest", () => {
  it("CHK-74: the weekly digest lists PRs merged without an approver", () => {
    const pr = (
      number: number,
      mergedBy: string,
      approvedBy: string[] = [],
    ): MergedPr => ({
      number,
      title: `PR ${String(number)}`,
      url: `https://github.com/o/r/pull/${String(number)}`,
      mergedBy,
      approvedBy,
    });
    const week = { from: "2026-11-27", to: "2026-12-04" };
    const approvers = ["topeomot2"];

    const body = digestBody(
      [
        pr(60, "tp-tx-builder[bot]"),
        pr(61, "topeomot2"),
        pr(62, "tp-tx-builder[bot]", ["topeomot2"]),
      ],
      approvers,
      week,
    );
    expect(body).toBe(
      [
        "PRs merged from 2026-11-27 to 2026-12-04: 1 of 3 merged PRs had no approver (`topeomot2`) approve or merge them.",
        "",
        "- [#60](https://github.com/o/r/pull/60) PR 60 (merged by `tp-tx-builder[bot]`)",
        "",
        "Take a quick look after the fact. Close this issue once you have.",
        "",
      ].join("\n"),
    );

    expect(digestBody([pr(61, "topeomot2")], approvers, week)).toBeUndefined();
  });
});
