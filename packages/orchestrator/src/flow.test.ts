// The flow's order, loops and limits, with every helper faked.
import { describe, expect, it } from "vitest";
import { runFlow, shape, type Helpers } from "./flow.ts";
import { failure, type GateResult } from "./gates.ts";
import {
  blocker,
  critique,
  finding,
  plan,
  review,
  work,
} from "./testing/agents.ts";
import type { Input } from "./prompts.ts";
import type { Sync } from "./worktree.ts";
import type { Critique, Plan, Review, Work } from "./schemas.ts";

const green: GateResult = { failures: [] };
const red = (why: string): GateResult => ({
  failures: [failure("check", why)],
});

interface Script {
  autonomy?: Helpers["autonomy"];
  ownerNotes?: string;
  /** What each call returns in turn; the last one repeats. */
  planGates?: GateResult[];
  works?: Work[];
  gates?: GateResult[];
  reviews?: Review[];
  syncs?: Sync[];
  plans?: Plan[];
  critiques?: Critique[];
}

function scripted(script: Script) {
  const calls: string[] = [];
  const inputs: Record<string, Input[][]> = {
    plan: [],
    implement: [],
  };
  const gatedAt: string[] = [];
  /** The earlier review each review was given. */
  const earlier: (Review | undefined)[] = [];
  const stored = new Map<string, unknown>();
  const next = <T>(from: T[] | undefined, otherwise: T): T => {
    if (from === undefined || from.length === 0) return otherwise;
    const [first = otherwise] = from;
    if (from.length > 1) from.shift();
    return first;
  };
  const f: Helpers = {
    autonomy: script.autonomy ?? "review",
    ownerNotes: script.ownerNotes ?? "",
    step: async (key, schema, run) => {
      if (!stored.has(key)) {
        stored.set(key, await run({ startSha: "s0", interrupted: false }));
      }
      return schema.parse(stored.get(key));
    },
    baseline: () => {
      calls.push("baseline");
      return Promise.resolve();
    },
    plan: (extra) => {
      calls.push("planner");
      inputs["plan"]?.push([...extra]);
      return Promise.resolve(next(script.plans, plan()));
    },
    critique: () => {
      calls.push("critic");
      return Promise.resolve(next(script.critiques, critique()));
    },
    planGates: () => {
      calls.push("plan gates");
      return Promise.resolve(next(script.planGates, green));
    },
    ownerApproval: (_plan, version) => {
      calls.push(`approval ${String(version)}`);
    },
    lockSpecs: () => {
      calls.push("lock");
      return Promise.resolve("locked");
    },
    implement: (_plan, feedback) => {
      calls.push("implement");
      inputs["implement"]?.push([...feedback]);
      return Promise.resolve(next(script.works, work()));
    },
    gates: (lockedAt) => {
      calls.push("gates");
      gatedAt.push(lockedAt);
      return Promise.resolve(next(script.gates, green));
    },
    review: (_plan, _work, previous) => {
      calls.push("review");
      earlier.push(previous);
      return Promise.resolve(next(script.reviews, review()));
    },
    blockers: (given) => given.findings,
    sync: () => {
      calls.push("sync");
      return Promise.resolve(next(script.syncs, { status: "current" }));
    },
    ship: () => {
      calls.push("ship");
      return Promise.resolve({ reason: "shipped" });
    },
  };
  const count = (name: string) => calls.filter((each) => each === name).length;
  return { f, calls, inputs, gatedAt, stored, count, earlier };
}

const PLANNING = ["planner", "plan gates", "critic", "lock"];

describe("a task that goes well", () => {
  it("goes through every step once, in order", async () => {
    const { f, calls } = scripted({});
    expect(await runFlow(f)).toEqual({ reason: "shipped" });
    expect(calls).toEqual([
      "baseline",
      ...PLANNING,
      "implement",
      "gates",
      "review",
      "sync",
      "ship",
    ]);
  });

  it("asks for the owner's OK on the plan only at that level", async () => {
    const { f, calls } = scripted({ autonomy: "ask" });
    await runFlow(f);
    expect(calls.indexOf("approval 1")).toBe(calls.indexOf("critic") + 1);
  });

  it("gives the planner the owner's comments on a resumed task", async () => {
    const { f, inputs } = scripted({ ownerNotes: "use a table" });
    await runFlow(f);
    expect(inputs["plan"]).toEqual([
      [{ label: "the owner's comments", text: "use a table" }],
    ]);
  });

  it("does nothing again when it runs again with the same steps stored", async () => {
    const { f, calls } = scripted({ gates: [red("a"), green] });
    await runFlow(f);
    const once = calls.length;
    expect(await runFlow(f)).toEqual({ reason: "shipped" });
    expect(calls).toHaveLength(once);
  });
});

describe("planning", () => {
  it("sends failing gates back to the planner", async () => {
    const { f, inputs, count } = scripted({ planGates: [red("typo"), green] });
    await runFlow(f);
    expect(count("planner")).toBe(2);
    expect(inputs["plan"]?.[1]).toEqual([
      { label: "failing check: check", text: "typo" },
    ]);
  });

  it("blocks when the planner cannot get them green", async () => {
    const { f, count } = scripted({ planGates: [red("typo")] });
    await expect(runFlow(f)).rejects.toThrow("stalled: check");
    expect(count("planner")).toBe(3);
    expect(count("critic")).toBe(0);
  });

  it("blocks with the planner's reason", async () => {
    const { f, count } = scripted({
      plans: [plan({ status: "blocked", blocked: { reason: "two readings" } })],
    });
    await expect(runFlow(f)).rejects.toThrow("planning: two readings");
    expect(count("implement")).toBe(0);
  });

  it("sends a requirement with no Kills line back to the planner", async () => {
    const bare = plan({
      requirements: [
        { id: "ACC-1", level: "module", behaviour: "x", task: 1, kills: [] },
      ],
    });
    const { f, inputs, count } = scripted({ plans: [bare, plan()] });
    await runFlow(f);
    expect(count("planner")).toBe(2);
    expect(inputs["plan"]?.[1]?.[0]).toMatchObject({
      label: "failing check: kills",
    });
    expect(inputs["plan"]?.[1]?.[0]?.text).toContain("ACC-1");
  });

  it("critiques the landed plan once, and builds it when nothing is found", async () => {
    const { f, calls, count } = scripted({});
    await runFlow(f);
    expect(count("critic")).toBe(1);
    expect(calls.indexOf("critic")).toBe(calls.indexOf("plan gates") + 1);
  });

  it("gives the critic's findings to the planner for one revision, with no second critique", async () => {
    const found = critique({ findings: [finding(), finding({ target: "B" })] });
    const answered = plan({
      plan: "revised",
      criticAnswers: [
        { finding: "a", decision: "fixed", why: "" },
        { finding: "b", decision: "rejected", why: "out of scope" },
      ],
    });
    const { f, calls, inputs } = scripted({
      plans: [plan({ plan: "draft" }), answered],
      critiques: [found],
    });
    await runFlow(f);
    expect(calls.slice(0, 7)).toEqual([
      "baseline",
      "planner",
      "plan gates",
      "critic",
      "planner",
      "plan gates",
      "lock",
    ]);
    expect(inputs["plan"]?.[1]?.map((each) => each.label)).toEqual([
      "your plan before the critique",
      "the plan critic's findings",
    ]);
    expect(inputs["plan"]?.[1]?.[0]?.text).toBe("draft");
    expect(inputs["plan"]?.[1]?.[1]?.text).toContain('"target": "B"');
  });

  it("sends the revision back until it answers every finding", async () => {
    const found = critique({ findings: [finding(), finding()] });
    const half = plan({
      criticAnswers: [{ finding: "a", decision: "fixed", why: "" }],
    });
    const whole = plan({
      criticAnswers: [
        { finding: "a", decision: "fixed", why: "" },
        { finding: "b", decision: "fixed", why: "" },
      ],
    });
    const { f, inputs, count } = scripted({
      plans: [plan(), half, whole],
      critiques: [found],
    });
    await runFlow(f);
    expect(count("planner")).toBe(3);
    expect(count("critic")).toBe(1);
    expect(inputs["plan"]?.[2]?.at(-1)).toMatchObject({
      label: "failing check: critic answers",
    });
  });
});

describe("the plan's shape", () => {
  it("passes a plan with Kills lines before the critique", () => {
    expect(shape(plan(), 0)).toEqual([]);
  });

  it("names each requirement without a Kills line", () => {
    const bare = { level: "module", behaviour: "x", task: 1, kills: [] };
    const failures = shape(
      plan({
        requirements: [
          { ...bare, id: "ACC-1", level: "module" },
          { ...bare, id: "ACC-2", level: "module", kills: ["y"] },
          { ...bare, id: "ACC-3", level: "module" },
        ],
      }),
      0,
    );
    expect(failures.map((x) => x.check)).toEqual(["kills"]);
    expect(failures[0]?.output).toContain("ACC-1, ACC-3");
    expect(failures[0]?.output).not.toContain("ACC-2");
  });

  it("asks for an answer to every finding", () => {
    expect(shape(plan(), 1).map((x) => x.check)).toEqual(["critic answers"]);
  });
});

describe("building", () => {
  it("sends a failing gate back to the implementer, without a review", async () => {
    const { f, inputs, count } = scripted({ gates: [red("x"), green] });
    await runFlow(f);
    expect(count("review")).toBe(1);
    expect(inputs["implement"]).toEqual([
      [],
      [{ label: "failing check: check", text: "x" }],
    ]);
  });

  it("blocks after the same failure three times running", async () => {
    const { f, count } = scripted({ gates: [red("x")] });
    await expect(runFlow(f)).rejects.toThrow("stalled");
    expect(count("implement")).toBe(3);
  });

  it("keeps going while the failures change", async () => {
    const { f, count } = scripted({
      gates: [red("a"), red("b"), red("c"), red("d"), green],
    });
    await runFlow(f);
    expect(count("implement")).toBe(5);
  });

  it("sends blocking findings back, then reviews the new work", async () => {
    const { f, inputs, count } = scripted({
      reviews: [review({ findings: [blocker()] }), review()],
    });
    await runFlow(f);
    expect(count("review")).toBe(2);
    expect(inputs["implement"]?.[1]?.[0]?.label).toBe(
      "the reviewer's findings",
    );
  });

  it("gives each review after a fix the review that sent the work back", async () => {
    const first = review({ findings: [blocker({ body: "first" })] });
    const second = review({ findings: [blocker({ body: "second" })] });
    const { f, earlier } = scripted({ reviews: [first, second, review()] });
    await runFlow(f);
    expect(earlier[0]).toBeUndefined();
    expect(earlier[1]).toMatchObject(first);
    expect(earlier[2]).toMatchObject(second);
  });

  it("gives the first review of a new plan the last review of the old one", async () => {
    const last = review({ findings: [blocker({ body: "third" })] });
    const { f, earlier } = scripted({
      reviews: [last, last, last, review()],
    });
    await runFlow(f);
    expect(earlier[3]).toMatchObject(last);
  });

  it("goes back to the planner once after three rejections, then blocks", async () => {
    const { f, inputs, count } = scripted({
      reviews: [review({ findings: [blocker({ body: "still wrong" })] })],
    });
    await expect(runFlow(f)).rejects.toThrow("after a new plan");
    expect(count("review")).toBe(6);
    expect(count("planner")).toBe(2);
    expect(count("critic")).toBe(2);
    expect(inputs["plan"]?.[1]?.map((each) => each.label)).toEqual([
      "the plan so far",
      "rejected",
    ]);
    expect(inputs["plan"]?.[1]?.[1]?.text).toContain("still wrong");
  });

  it("blocks when the implementer says it is stuck", async () => {
    const { f } = scripted({
      works: [
        work({
          status: "stuck",
          failures: [{ check: "e2e", output: "", tried: "twice" }],
        }),
      ],
    });
    await expect(runFlow(f)).rejects.toThrow("stuck: e2e (twice)");
  });

  it("takes a change request to the planner, from either role", async () => {
    const asked = work({
      status: "change_request",
      changeRequests: [{ target: "ACC-1", problem: "no", proposal: "yes" }],
    });
    const { f, count } = scripted({
      works: [asked, work()],
      reviews: [
        review({ findings: [blocker({ changeRequest: true })] }),
        review(),
      ],
    });
    await runFlow(f);
    expect(count("planner")).toBe(3);
  });

  it("blocks when change requests do not end", async () => {
    const { f, count } = scripted({
      works: [work({ status: "change_request" })],
    });
    await expect(runFlow(f)).rejects.toThrow("the plan does not settle");
    expect(count("planner")).toBe(4);
  });
});

describe("when main moves", () => {
  it("runs the gates again on the new base, but not the review", async () => {
    const { f, gatedAt, count } = scripted({
      syncs: [{ status: "rebased", head: "new" }, { status: "current" }],
    });
    await runFlow(f);
    expect(gatedAt).toEqual(["locked", "new"]);
    expect(count("implement")).toBe(1);
    expect(count("review")).toBe(1);
  });

  it("reviews again if the rebase broke something that had to be fixed", async () => {
    const { f, count } = scripted({
      syncs: [{ status: "rebased", head: "new" }, { status: "current" }],
      gates: [green, red("x"), green],
    });
    await runFlow(f);
    expect(count("implement")).toBe(2);
    expect(count("review")).toBe(2);
  });

  it("gives a conflict to the implementer once, then blocks", async () => {
    const conflict: Sync = { status: "conflict", files: ["a.ts"] };
    const once = scripted({ syncs: [conflict, { status: "current" }] });
    await runFlow(once.f);
    expect(once.inputs["implement"]?.[1]?.[0]).toMatchObject({
      label: "merge conflict",
    });
    const twice = scripted({ syncs: [conflict] });
    await expect(runFlow(twice.f)).rejects.toThrow("conflicts with this task");
    expect(twice.count("implement")).toBe(2);
  });
});
