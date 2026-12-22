import { describe, expect, it } from "vitest";
import {
  CONFIRM_FULL,
  checkRefUpdate,
  currentLabels,
  failingChecks,
  holdsSecret,
  mergeProblems,
  ownerApproved,
  parseBudget,
  parseControls,
  parseTaskBranch,
  parseTime,
  type LabelEvent,
  type PullFacts,
} from "./policy.ts";

const OWNERS = ["owner"];
const CAPS = { maxTimeMinutes: 720, maxBudgetUsd: 200 };
const SHA = "a".repeat(40);
const ZERO = "0".repeat(40);

let nextId = 1;
const labeled = (label: string, actor = "owner"): LabelEvent => ({
  event: "labeled",
  actor,
  label,
  id: nextId++,
});
const unlabeled = (label: string, actor = "owner"): LabelEvent => ({
  event: "unlabeled",
  actor,
  label,
  id: nextId++,
});

describe("currentLabels", () => {
  it("keeps the last adder of each label still present", () => {
    const labels = currentLabels([
      labeled("a", "x"),
      labeled("b"),
      unlabeled("b"),
      labeled("a", "y"),
      { event: "commented", actor: "z", label: undefined },
    ]);
    expect([...labels.keys()]).toEqual(["a"]);
    expect(labels.get("a")?.actor).toBe("y");
  });
});

describe("ownerApproved", () => {
  it("is true when an owner added approved last", () => {
    expect(ownerApproved([labeled("approved")], OWNERS)).toBe(true);
  });
  it("is false when someone else added it", () => {
    expect(ownerApproved([labeled("approved", "bot")], OWNERS)).toBe(false);
  });
  it("is false once it was removed", () => {
    expect(
      ownerApproved([labeled("approved"), unlabeled("approved")], OWNERS),
    ).toBe(false);
  });
  it("is false when a non-owner re-added it after the owner", () => {
    expect(
      ownerApproved(
        [
          labeled("approved"),
          unlabeled("approved", "bot"),
          labeled("approved", "bot"),
        ],
        OWNERS,
      ),
    ).toBe(false);
  });
  it("is false with no label at all", () => {
    expect(ownerApproved([], OWNERS)).toBe(false);
  });
});

describe("parseTaskBranch", () => {
  const prefixes = ["task", "wip"];
  it("reads <prefix>/<issue>", () => {
    expect(parseTaskBranch("task/42", prefixes)).toEqual({
      prefix: "task",
      issue: 42,
    });
    expect(parseTaskBranch("wip/7", prefixes)).toEqual({
      prefix: "wip",
      issue: 7,
    });
  });
  it.each([
    "main",
    "spec/42",
    "task/042",
    "task/0",
    "task/42/x",
    "task/abc",
    "task/",
    "Task/42",
    "x/task/42",
    "task/1234567890",
  ])("refuses %s", (branch) => {
    expect(parseTaskBranch(branch, prefixes)).toBeUndefined();
  });
});

describe("checkRefUpdate", () => {
  const prefixes = ["task"];
  it("allows a task branch", () => {
    expect(
      checkRefUpdate(
        { oldSha: ZERO, newSha: SHA, ref: "refs/heads/task/9" },
        prefixes,
      ),
    ).toEqual({ ok: true, branch: { prefix: "task", issue: 9 } });
  });
  it("refuses another branch", () => {
    const check = checkRefUpdate(
      { oldSha: SHA, newSha: SHA, ref: "refs/heads/main" },
      prefixes,
    );
    expect(check).toEqual({
      ok: false,
      reason: "main is not a task branch (task/<issue>)",
    });
  });
  it("refuses a tag", () => {
    expect(
      checkRefUpdate(
        { oldSha: ZERO, newSha: SHA, ref: "refs/tags/task/9" },
        prefixes,
      ),
    ).toEqual({ ok: false, reason: "refs/tags/task/9 is not a branch" });
  });
  it("refuses deleting even a task branch", () => {
    expect(
      checkRefUpdate(
        { oldSha: SHA, newSha: ZERO, ref: "refs/heads/task/9" },
        prefixes,
      ),
    ).toEqual({
      ok: false,
      reason: "deleting refs/heads/task/9 is not allowed",
    });
  });
});

describe("parseTime and parseBudget", () => {
  it.each([
    ["time:90m", 90],
    ["time:4h", 240],
    ["time:1m", 1],
    ["time:9999m", 9999],
  ])("%s is %d minutes", (label, minutes) => {
    expect(parseTime(label)).toBe(minutes);
  });
  it.each([
    "time:0h",
    "time:4",
    "time:4 h",
    "time:-1h",
    "time:1.5h",
    "time:10000m",
    "xtime:4h",
    "time:4hx",
  ])("%s is not a time", (label) => {
    expect(parseTime(label)).toBeUndefined();
  });
  it.each([
    ["budget:25", 25],
    ["budget:999999", 999999],
  ])("%s is $%d", (label, dollars) => {
    expect(parseBudget(label)).toBe(dollars);
  });
  it.each([
    "budget:0",
    "budget:$25",
    "budget:2.5",
    "budget:1000000",
    "budget:",
    "budget:25x",
    "xbudget:25",
  ])("%s is not a budget", (label) => {
    expect(parseBudget(label)).toBeUndefined();
  });
});

describe("parseControls", () => {
  it("accepts the owner's controls, naming who set them", () => {
    const events = [
      labeled("approved"),
      labeled("resume"),
      labeled("stop"),
      labeled("time:3h"),
      labeled("budget:40"),
      labeled("autonomy:ask"),
    ];
    const controls = parseControls(events, OWNERS, CAPS);
    expect(controls.approved).toEqual({
      value: true,
      by: "owner",
      eventId: events[0]?.id,
    });
    expect(controls.resume?.value).toBe(true);
    expect(controls.stop?.value).toBe(true);
    expect(controls.time?.value).toBe(180);
    expect(controls.budget?.value).toBe(40);
    expect(controls.autonomy?.value).toBe("ask");
    expect(controls.ignored).toEqual([]);
  });

  it("ignores every control label a non-owner added", () => {
    const controls = parseControls(
      [
        labeled("approved", "bot"),
        labeled("stop", "bot"),
        labeled("time:2h", "bot"),
        labeled("budget:10", "bot"),
        labeled("autonomy:full", "bot"),
      ],
      OWNERS,
      CAPS,
    );
    expect(controls.approved).toBeUndefined();
    expect(controls.stop).toBeUndefined();
    expect(controls.time).toBeUndefined();
    expect(controls.budget).toBeUndefined();
    expect(controls.autonomy).toBeUndefined();
    expect(controls.ignored).toHaveLength(5);
    expect(controls.ignored[0]).toEqual({
      label: "approved",
      actor: "bot",
      reason: "added by bot, who is not an owner",
    });
  });

  it("ignores labels that are not controls", () => {
    const controls = parseControls(
      [labeled("bug", "bot"), labeled("needs-human")],
      OWNERS,
      CAPS,
    );
    expect(controls.ignored).toEqual([]);
  });

  it("refuses values over the caps", () => {
    const controls = parseControls(
      [labeled("time:13h"), labeled("budget:201")],
      OWNERS,
      CAPS,
    );
    expect(controls.time).toBeUndefined();
    expect(controls.budget).toBeUndefined();
    expect(controls.ignored.map((i) => i.reason)).toEqual([
      "over the cap of 720m",
      "over the cap of $200",
    ]);
  });

  it("accepts values at the caps", () => {
    const controls = parseControls(
      [labeled("time:12h"), labeled("budget:200")],
      OWNERS,
      CAPS,
    );
    expect(controls.time?.value).toBe(720);
    expect(controls.budget?.value).toBe(200);
  });

  it("refuses malformed values", () => {
    const controls = parseControls(
      [labeled("time:soon"), labeled("budget:lots"), labeled("autonomy:yolo")],
      OWNERS,
      CAPS,
    );
    expect(controls.ignored.map((i) => i.reason)).toEqual([
      "not time:<n>m or time:<n>h",
      "not budget:<whole dollars>",
      "not one of ask, review, full",
    ]);
  });

  it("cancels two labels of one kind instead of guessing", () => {
    const controls = parseControls(
      [labeled("time:1h"), labeled("time:2h")],
      OWNERS,
      CAPS,
    );
    expect(controls.time).toBeUndefined();
    expect(controls.ignored.map((i) => i.reason)).toEqual([
      "more than one time: label",
      "more than one time: label",
    ]);
  });

  it("raises autonomy to full only with the owner's confirmation", () => {
    expect(
      parseControls([labeled("autonomy:full")], OWNERS, CAPS).autonomy,
    ).toBeUndefined();
    expect(
      parseControls(
        [labeled("autonomy:full"), labeled(CONFIRM_FULL, "bot")],
        OWNERS,
        CAPS,
      ).autonomy,
    ).toBeUndefined();
    expect(
      parseControls(
        [labeled("autonomy:full"), labeled(CONFIRM_FULL)],
        OWNERS,
        CAPS,
      ).autonomy?.value,
    ).toBe("full");
  });

  it("explains a full without confirmation", () => {
    expect(
      parseControls([labeled("autonomy:full")], OWNERS, CAPS).ignored,
    ).toEqual([
      {
        label: "autonomy:full",
        actor: "owner",
        reason: `needs ${CONFIRM_FULL} from an owner too`,
      },
    ]);
  });

  it("forgets a control the owner removed", () => {
    const controls = parseControls(
      [labeled("stop"), unlabeled("stop")],
      OWNERS,
      CAPS,
    );
    expect(controls.stop).toBeUndefined();
  });
});

describe("failingChecks", () => {
  const run = (
    id: number,
    name: string,
    status: string,
    conclusion: string | null,
  ) => ({
    id,
    name,
    status,
    conclusion,
  });
  it("is empty when every required check succeeded", () => {
    expect(
      failingChecks(
        [
          run(1, "Check", "completed", "success"),
          run(2, "Locks", "completed", "success"),
        ],
        ["Check", "Locks"],
      ),
    ).toEqual([]);
  });
  it("names missing, running and failed checks", () => {
    expect(
      failingChecks(
        [
          run(1, "Check", "in_progress", null),
          run(2, "Locks", "completed", "failure"),
        ],
        ["Check", "Locks", "E2E tests"],
      ),
    ).toEqual([
      "Check: in_progress",
      "Locks: failure",
      "E2E tests: has not run",
    ]);
  });
  it("reads only the latest run of a check", () => {
    expect(
      failingChecks(
        [
          run(5, "Check", "completed", "failure"),
          run(3, "Check", "completed", "success"),
        ],
        ["Check"],
      ),
    ).toEqual(["Check: failure"]);
    expect(
      failingChecks(
        [
          run(3, "Check", "completed", "failure"),
          run(5, "Check", "completed", "success"),
        ],
        ["Check"],
      ),
    ).toEqual([]);
  });
  it("does not count a completed run with no conclusion", () => {
    expect(
      failingChecks([run(1, "Check", "completed", null)], ["Check"]),
    ).toEqual(["Check: no conclusion"]);
  });
});

describe("mergeProblems", () => {
  const rules = { repo: "o/r", base: "main", prefixes: ["task"] };
  const pr: PullFacts = {
    state: "open",
    draft: false,
    base: "main",
    head: "task/4",
    headRepo: "o/r",
    headSha: SHA,
  };
  it("is empty for an open task PR at the given SHA", () => {
    expect(mergeProblems(pr, SHA, rules)).toEqual([]);
  });
  it("refuses a SHA that is not the head", () => {
    expect(mergeProblems(pr, "b".repeat(40), rules)).toEqual([
      `its head is ${SHA}, not ${"b".repeat(40)}`,
    ]);
  });
  it("refuses everything else that is off", () => {
    expect(
      mergeProblems(
        {
          state: "closed",
          draft: true,
          base: "dev",
          head: "feature",
          headRepo: "fork/r",
          headSha: SHA,
        },
        SHA,
        rules,
      ),
    ).toEqual([
      "the PR is closed",
      "the PR is a draft",
      "it goes into dev, not main",
      "its branch is not in this repository",
      "feature is not a task branch",
    ]);
  });
});

describe("holdsSecret", () => {
  it.each([
    "-----BEGIN RSA PRIVATE KEY-----",
    "key sk-ant-api03-abcdefghijklmnopqrstuvwxyz",
    `ghs_${"a".repeat(36)}`,
    `github_pat_${"a".repeat(40)}`,
    "AKIAABCDEFGHIJKLMNOP",
    "xoxb-1234567890-abc",
  ])("finds %s", (text) => {
    expect(holdsSecret(`before ${text} after`, [])).toBe(true);
  });
  it("finds the broker's own secrets verbatim", () => {
    expect(
      holdsSecret("x my-own-secret-value y", ["my-own-secret-value"]),
    ).toBe(true);
  });
  it("ignores very short known values, which would match by chance", () => {
    expect(holdsSecret("abc", ["abc"])).toBe(false);
  });
  it("passes ordinary text", () => {
    expect(
      holdsSecret("All checks passed; see task/4.", ["my-own-secret-value"]),
    ).toBe(false);
  });
});
