import { describe, expect, it } from "vitest";
import { ownerApproved, ownerReviewVerdict } from "./merge.ts";

const builder = "tp-tx-builder[bot]";
const approvers = ["topeomot2"];

describe("owner review", () => {
  it("CHK-70: an approver's approval counts only on the PR's head commit", () => {
    const review = (author: string, state: string, commit = "abc") => ({
      author,
      state,
      commit,
    });
    const approved = (...reviews: ReturnType<typeof review>[]) =>
      ownerApproved(reviews, approvers, "abc");

    expect(approved(review("topeomot2", "APPROVED"))).toBe(true);
    expect(approved(review("topeomot2", "APPROVED", "old"))).toBe(false);
    expect(approved(review("someone", "APPROVED"))).toBe(false);
    expect(
      approved(
        review("topeomot2", "APPROVED"),
        review("topeomot2", "CHANGES_REQUESTED"),
      ),
    ).toBe(false);
    expect(
      approved(
        review("topeomot2", "APPROVED"),
        review("topeomot2", "COMMENTED"),
      ),
    ).toBe(true);
  });

  it("CHK-71: Owner review passes only when nothing matched, an approver approved, or the owner opened the PR", () => {
    const verdict = (matched: boolean, author: string, approved: boolean) =>
      ownerReviewVerdict({ matched, author, approvers, approved });

    expect(verdict(false, builder, false).pass).toBe(true);
    expect(verdict(true, builder, true).pass).toBe(true);
    expect(verdict(true, "topeomot2", false).pass).toBe(true);

    const waiting = verdict(true, builder, false);
    expect(waiting.pass).toBe(false);
    expect(waiting.reason).toContain(
      "Waiting for an approver (`topeomot2`) to approve the latest commit",
    );
  });
});
