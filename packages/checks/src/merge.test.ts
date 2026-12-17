import { describe, expect, it } from "vitest";
import {
  agentReviewOnMain,
  type CheckRun,
  factoryPr,
  mergeAction,
  ownerApproved,
  ownerReviewVerdict,
  type PullRequest,
} from "./merge.ts";

const builder = "tp-tx-builder[bot]";
const approvers = ["topeomot2"];

const impl: PullRequest = {
  author: builder,
  head: "impl/orders",
  base: "spec/orders",
  sha: "abc",
  draft: false,
  labels: [],
};

function passed(name: string, sha = "abc"): CheckRun {
  return { name, sha, status: "completed", conclusion: "success" };
}

describe("merge", () => {
  it("CHK-66: tells a factory PR from any other", () => {
    const pr = (author: string, head: string, base: string) =>
      factoryPr({ author, head, base }, builder);

    expect(pr(builder, "impl/orders", "spec/orders")).toEqual({
      kind: "impl",
    });
    expect(pr(builder, "spec/orders", "main")).toEqual({ kind: "spec" });

    const wrongBase = pr(builder, "impl/orders", "spec/cart");
    expect(wrongBase.kind).toBeUndefined();
    expect(wrongBase.kind === undefined && wrongBase.reason).toContain(
      "impl/orders must go into spec/orders",
    );

    const owners = pr("topeomot2", "spec/orders", "main");
    expect(owners.kind).toBeUndefined();
    expect(owners.kind === undefined && owners.reason).toContain(
      `${builder} did not open it`,
    );

    const other = pr(builder, "claude/fix", "main");
    expect(other.kind).toBeUndefined();
    expect(other.kind === undefined && other.reason).toContain(
      "claude/fix is not a factory branch",
    );
  });

  it("CHK-67: a factory PR merges when every required check passed on its head commit", () => {
    expect(
      mergeAction(
        impl,
        [passed("Check"), passed("Agent review")],
        ["Check", "Agent review"],
        builder,
      ),
    ).toEqual({
      action: "merge",
      sha: "abc",
      base: "spec/orders",
      kind: "impl",
    });
  });

  it("CHK-68: a factory PR waits while a required check has not passed", () => {
    const required = ["Check", "Agent review"];
    const wait = (agentReview: CheckRun[]) =>
      mergeAction(impl, [passed("Check"), ...agentReview], required, builder);

    expect(wait([])).toEqual({
      action: "wait",
      reasons: ["Agent review has not reported"],
    });
    expect(
      wait([
        {
          name: "Agent review",
          sha: "abc",
          status: "in_progress",
          conclusion: null,
        },
      ]),
    ).toEqual({ action: "wait", reasons: ["Agent review is still running"] });
    expect(
      wait([
        {
          name: "Agent review",
          sha: "abc",
          status: "completed",
          conclusion: "failure",
        },
      ]),
    ).toEqual({ action: "wait", reasons: ["Agent review failed (failure)"] });
    expect(wait([passed("Agent review", "old")])).toEqual({
      action: "wait",
      reasons: ["Agent review has not reported"],
    });

    // The later of two runs on the same commit counts.
    expect(
      wait([
        { ...passed("Agent review"), startedAt: "2026-12-04T10:00:00Z" },
        {
          name: "Agent review",
          sha: "abc",
          status: "completed",
          conclusion: "failure",
          startedAt: "2026-12-04T11:00:00Z",
        },
      ]),
    ).toEqual({ action: "wait", reasons: ["Agent review failed (failure)"] });
  });

  it("CHK-69: a draft or needs-human factory PR does not merge", () => {
    const all = [passed("Check")];
    const draft = mergeAction(
      { ...impl, head: "spec/orders", base: "main", draft: true },
      all,
      ["Check"],
      builder,
    );
    expect(draft).toEqual({ action: "skip", reason: "it is a draft" });

    const stuck = mergeAction(
      { ...impl, labels: ["needs-human"] },
      all,
      ["Check"],
      builder,
    );
    expect(stuck).toEqual({
      action: "skip",
      reason: "it is labelled needs-human",
    });
  });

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

  it("CHK-72: Agent review on a PR into main carries over, or comes from the owner", () => {
    const review = (
      author: string,
      tree: string,
      approved = false,
      reviewed: { pr: number; tree: string }[] = [],
    ) => agentReviewOnMain({ author, approvers, approved, tree, reviewed });
    const fromImpl = [{ pr: 50, tree: "t1" }];

    expect(review(builder, "t1", false, fromImpl)?.summary).toContain(
      "Carried over from impl PR #50",
    );
    expect(review(builder, "t2", false, fromImpl)).toBeUndefined();
    expect(review("topeomot2", "t3")?.summary).toContain("Opened by the owner");
    expect(review("someone", "t4", true)?.summary).toContain(
      "Approved by the owner",
    );
    expect(review("someone", "t5")).toBeUndefined();
  });
});
