// The flow's order, loops and limits, with every helper faked.
import { describe, expect, it } from "vitest";
import { runFlow, shape, type Built, type Helpers } from "./flow.ts";
import { failure, type GateResult } from "./gates.ts";
import { openItems, settle, type Past, type Range } from "./ledger.ts";
import {
  blocker,
  critique,
  finding,
  plan,
  proof,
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
  /** Where each file changed since the last review. */
  changed?: Range[];
}

function scripted(script: Script) {
  const calls: string[] = [];
  const inputs: Record<string, Input[][]> = {
    plan: [],
    implement: [],
  };
  const gatedAt: string[] = [];
  /** What each review was given of the ones before. */
  const pasts: (Past | undefined)[] = [];
  const shipped: Built[] = [];
  /** The disputes each review was given. */
  const disputes: string[][] = [];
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
    review: async ({ requirements }, done, past) => {
      calls.push("review");
      disputes.push(done.disputes.map(({ id }) => id));
      pasts.push(past);
      const given = next(script.reviews, review());
      const ledger = await settle(given, {
        past,
        requirements,
        minConfidence: 0.8,
        facts: {
          changed: () => Promise.resolve(script.changed ?? []),
          prove: () => Promise.resolve("shown"),
          // Never runs again: the reviewer's answers decide here.
          isFixed: () => Promise.resolve(undefined),
          isWritten: () => Promise.resolve(true),
        },
      });
      return { ...given, ledger };
    },
    sync: () => {
      calls.push("sync");
      return Promise.resolve(next(script.syncs, { status: "current" }));
    },
    ship: (built) => {
      calls.push("ship");
      shipped.push(built);
      return Promise.resolve({ reason: "shipped" });
    },
  };
  const count = (name: string) => calls.filter((each) => each === name).length;
  return { f, calls, inputs, gatedAt, stored, count, pasts, shipped, disputes };
}

const FIXED = [{ id: "R1-1", state: "fixed" as const, why: "" }];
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
      reviews: [review({ findings: [blocker()] }), review({ earlier: FIXED })],
    });
    await runFlow(f);
    expect(count("review")).toBe(2);
    expect(inputs["implement"]?.[1]?.[0]?.label).toBe(
      "the reviewer's findings",
    );
  });

  it("gives each review the commit and the findings of the ones before, also after a new plan", async () => {
    const first = review({ findings: [blocker({ body: "first" })] });
    const fixed = [{ id: "R1-1", state: "fixed" as const, why: "tested" }];
    const { f, pasts } = scripted({
      reviews: [
        first,
        review(),
        review(),
        review({ earlier: fixed, findings: [blocker({ body: "b", proof })] }),
        review({ earlier: [{ id: "R4-1", state: "fixed", why: "" }] }),
      ],
    });
    await runFlow(f);
    expect(pasts[0]).toBeUndefined();
    expect(pasts[1]).toMatchObject({ head: "s0", ledger: { round: 1 } });
    expect(
      pasts.slice(1).map((past) => past?.ledger.items.map((x) => x.id)),
    ).toEqual([["R1-1"], ["R1-1"], ["R1-1"], ["R1-1", "R4-1"]]);
    expect(pasts[4]?.ledger.items.map((x) => x.state)).toEqual([
      "fixed",
      "open",
    ]);
  });

  it("keeps an earlier blocker open until a review answers it", async () => {
    const { f, inputs, count } = scripted({
      reviews: [
        review({ findings: [blocker({ body: "the first" })] }),
        review(),
        review({ earlier: [{ id: "R1-1", state: "fixed", why: "yes" }] }),
      ],
    });
    await runFlow(f);
    expect(count("review")).toBe(3);
    expect(inputs["implement"]?.[2]?.[0]?.text).toContain("the first");
  });

  it("gives a review the disputes of every turn since the last one, once", async () => {
    const dispute = (id: string) => work({ disputes: [{ id, tried: "x" }] });
    const { f, disputes } = scripted({
      works: [work(), dispute("R1-1"), work(), dispute("R1-2"), work()],
      gates: [green, red("x"), green],
      reviews: [review({ findings: [blocker()] }), review(), review()],
    });
    await expect(runFlow(f)).rejects.toThrow();
    expect(disputes.slice(0, 3)).toEqual([[], ["R1-1"], ["R1-2"]]);
  });

  const gap = (more: Parameters<typeof blocker>[0] = {}) =>
    blocker({ category: "test", ...more });

  it("ships with the gaps open after three rejections, without a new plan", async () => {
    const { f, shipped, count } = scripted({
      reviews: [review({ findings: [gap(), gap({ category: "rules" })] })],
    });
    expect(await runFlow(f)).toEqual({ reason: "shipped" });
    expect(count("review")).toBe(3);
    expect(count("planner")).toBe(1);
    const [built] = shipped;
    expect(built && openItems(built.ledger).map((x) => x.id)).toEqual([
      "R1-1",
      "R1-2",
    ]);
  });

  it("goes back to the planner when wrong code is open beside a gap", async () => {
    const { f, count } = scripted({
      reviews: [review({ findings: [gap(), blocker()] })],
    });
    await expect(runFlow(f)).rejects.toThrow("after a new plan");
    expect(count("planner")).toBe(2);
    expect(count("ship")).toBe(0);
  });

  it("runs the gates again before it ships open gaps on a new base", async () => {
    const { f, gatedAt, count } = scripted({
      reviews: [review({ findings: [gap()] })],
      syncs: [{ status: "rebased", head: "new" }, { status: "current" }],
    });
    await runFlow(f);
    expect(gatedAt.at(-1)).toBe("new");
    expect(count("review")).toBe(3);
    expect(count("ship")).toBe(1);
  });

  it("blocks on a conflict when gaps are open and no review is left", async () => {
    const { f, count } = scripted({
      reviews: [review({ findings: [gap()] })],
      syncs: [{ status: "conflict", files: ["a.ts"] }],
    });
    await expect(runFlow(f)).rejects.toThrow("no reviews left: a.ts");
    expect(count("implement")).toBe(3);
  });

  it("lets a new plan rule out a gap, but not wrong code", async () => {
    const both = [
      { id: "R1-1", why: "out of scope" },
      { id: "R1-2", why: "unlikely" },
    ];
    const { f, pasts } = scripted({
      plans: [plan(), plan({ declined: both })],
      reviews: [
        review({ findings: [gap(), blocker({ changeRequest: true })] }),
        review({ earlier: [{ id: "R1-2", state: "fixed", why: "" }] }),
      ],
    });
    await runFlow(f);
    expect(pasts[1]?.ledger.items).toMatchObject([
      { id: "R1-1", state: "declined", why: "out of scope" },
      { id: "R1-2", state: "open", why: "" },
    ]);
  });

  it("shows the planner what is still open beside the implementer's change request", async () => {
    const { f, inputs } = scripted({
      works: [work(), work({ status: "change_request" }), work()],
      reviews: [
        review({ findings: [blocker({ body: "still wrong" })] }),
        review({ earlier: [{ id: "R1-1", state: "fixed", why: "" }] }),
      ],
    });
    await runFlow(f);
    expect(inputs["plan"]?.[1]?.map((each) => each.label)).toEqual([
      "the plan so far",
      "change request",
      "the reviewer's open findings",
    ]);
    expect(inputs["plan"]?.[1]?.[2]?.text).toContain("still wrong");
  });

  it("takes every blocker of a review stored without a ledger as open", async () => {
    const { f, stored, inputs } = scripted({});
    stored.set("v1 turn 1 review", {
      ...review({ findings: [blocker({ body: "old" })] }),
      earlier: undefined,
      head: "s0",
    });
    await expect(runFlow(f)).rejects.toThrow();
    expect(inputs["implement"]?.[1]?.[0]?.text).toContain("old");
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
        review({ earlier: FIXED }),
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
