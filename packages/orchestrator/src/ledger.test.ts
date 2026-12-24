import { describe, expect, it } from "vitest";
import {
  newRequirements,
  settle,
  type Facts,
  type Past,
  type Range,
} from "./ledger.ts";
import type { Finding } from "./schemas.ts";
import { blocker, plan, proof, review } from "./testing/agents.ts";

const { requirements } = plan();
const facts = (changes: Range[] = []): Facts => ({
  changed: (path) => Promise.resolve(path === "src/a.ts" ? changes : []),
  prove: () => Promise.resolve("shown"),
  isFixed: () => Promise.resolve(undefined),
  isWritten: () => Promise.resolve(true),
});
const settled = (
  given: ReturnType<typeof review>,
  {
    past,
    changes = [],
    now = requirements,
  }: {
    past?: Past;
    changes?: Range[];
    now?: typeof requirements;
  } = {},
) =>
  settle(given, {
    past,
    requirements: now,
    minConfidence: 0.8,
    facts: facts(changes),
  });

/** An attempt whose first review found one blocker. */
async function reviewed(finding = blocker()): Promise<Past> {
  const ledger = await settled(review({ findings: [finding] }));
  return { head: "sha", requirements, ledger };
}

/** The state of one new finding in a second review. */
async function second(
  finding: Finding,
  more: { changes?: Range[]; now?: typeof requirements } = {},
) {
  const ledger = await settled(review({ findings: [finding] }), {
    past: await reviewed(),
    ...more,
  });
  const item = ledger.items.at(-1);
  return { id: item?.id, state: item?.state, why: item?.why };
}

describe("the first review", () => {
  it("numbers its findings, and opens every sure blocker", async () => {
    const ledger = await settled(
      review({
        findings: [
          blocker({ severity: "note" }),
          blocker(),
          blocker({ category: "test" }),
          blocker({ confidence: 0.79 }),
          blocker({ confidence: 0.8 }),
          blocker({ category: "declined" }),
        ],
      }),
    );
    expect(ledger.round).toBe(1);
    expect(ledger.items.map((x) => [x.id, x.state, x.why])).toEqual([
      ["R1-1", "note", ""],
      ["R1-2", "open", ""],
      ["R1-3", "open", ""],
      ["R1-4", "note", "the reviewer is not sure enough"],
      ["R1-5", "open", ""],
      ["R1-6", "note", ""],
    ]);
  });
});

describe("an earlier blocker", () => {
  const answered = async (earlier: Parameters<typeof review>[0]) => {
    const ledger = await settled(review(earlier), { past: await reviewed() });
    expect(ledger.round).toBe(2);
    return ledger.items.map((x) => [x.state, x.why]);
  };

  it("stays open without an answer, or with one that says so", async () => {
    expect(await answered({})).toEqual([["open", ""]]);
    const other = { id: "R9-9", state: "fixed" as const, why: "x" };
    expect(await answered({ earlier: [other] })).toEqual([["open", ""]]);
    const open = { id: "R1-1", state: "open" as const, why: "x" };
    expect(await answered({ earlier: [open] })).toEqual([["open", ""]]);
  });

  it.each(["fixed", "declined"] as const)("is closed as %s", async (state) => {
    const answer = { id: "R1-1", state, why: "because" };
    expect(await answered({ earlier: [answer] })).toEqual([[state, "because"]]);
  });

  it("does not come back once it is closed", async () => {
    const past = await reviewed();
    const fixed = { id: "R1-1", state: "fixed" as const, why: "a" };
    const ledger = await settled(review({ earlier: [fixed] }), { past });
    const again = await settled(
      review({ earlier: [{ ...fixed, state: "declined", why: "b" }] }),
      { past: { ...past, ledger } },
    );
    expect(again.items).toMatchObject([{ state: "fixed", why: "a" }]);
  });
});

describe("a new gap in a later review", () => {
  const late = {
    id: "R2-1",
    state: "note",
    why: "an earlier review could have reported it",
  };
  const open = { id: "R2-1", state: "open", why: "" };

  it.each(["test", "rules"] as const)(
    "of category %s is a note unless it is new",
    async (category) => {
      expect(await second(blocker({ category }))).toEqual(late);
    },
  );

  it.each([
    [6, late],
    [7, open],
    [12, open],
    [15, open],
    [16, late],
    [0, open],
  ])("at line %i, with lines 10 to 12 changed", async (line, expected) => {
    const gap = blocker({ category: "test", line });
    expect(await second(gap, { changes: [[10, 12]] })).toEqual(expected);
  });

  it("is a note when it has no line and its file did not change", async () => {
    const gap = blocker({ category: "test", line: 0 });
    expect(await second(gap)).toEqual(late);
  });

  it("blocks once for a requirement that a new plan adds", async () => {
    const [first] = requirements;
    if (first === undefined) throw new Error("no requirement");
    const now = [first, { ...first, id: "ACC-2" }];
    const gap = blocker({ category: "test", requirement: "ACC-2" });
    expect(await second(gap, { now })).toEqual(open);
    expect(
      await second(blocker({ ...gap, requirement: "ACC-1" }), { now }),
    ).toEqual(late);
    const past = { ...(await reviewed()), requirements: now };
    const next = await settled(review({ findings: [gap] }), { past, now });
    expect(next.items.at(-1)?.state).toBe("note");
  });
});

describe("a claim that code is wrong", () => {
  const none = { ...proof, test: { ...proof.test, code: " " } };
  const claim = async (
    finding: Finding,
    instead: Partial<Facts>,
    past?: Past,
  ) => {
    const ledger = await settle(review({ findings: [finding] }), {
      past,
      requirements,
      minConfidence: 0.8,
      facts: { ...facts(), ...instead },
    });
    const item = ledger.items.at(-1);
    return [item?.state, item?.why];
  };
  const proves = (result: Awaited<ReturnType<Facts["prove"]>>) => ({
    prove: () => Promise.resolve(result),
  });

  it.each(["correctness", "spec", "security"] as const)(
    "of category %s blocks when its test shows it, in any review",
    async (category) => {
      const finding = blocker({ category });
      expect(await claim(finding, {})).toEqual(["open", ""]);
      expect(await claim(finding, {}, await reviewed())).toEqual(["open", ""]);
    },
  );

  it("is a note when its own test shows the right result", async () => {
    expect(await claim(blocker(), proves("refuted"))).toEqual([
      "note",
      "its own test shows the right result",
    ]);
  });

  it("is a question when nothing shows it, or nothing says it is wrong", async () => {
    expect(await claim(blocker(), proves("unclear"))).toEqual([
      "question",
      "its test does not show it",
    ]);
    expect(await claim(blocker({ proof: none }), {})).toEqual([
      "question",
      "it has no test",
    ]);
    const unwritten = { isWritten: () => Promise.resolve(false) };
    expect(await claim(blocker(), unwritten)).toEqual([
      "question",
      "its test shows it, but nothing written says it is wrong",
    ]);
  });

  it("runs the test it was given, under the finding's ID", async () => {
    const ran: unknown[] = [];
    const prove: Facts["prove"] = (id, test) => {
      ran.push([id, test]);
      return Promise.resolve("shown");
    };
    await claim(blocker(), { prove });
    await claim(blocker({ category: "test" }), { prove });
    await claim(blocker({ confidence: 0.1 }), { prove });
    expect(ran).toEqual([["R1-1", proof.test]]);
  });
});

describe("an earlier blocker with a test", () => {
  const after = async (
    isFixed: boolean | undefined,
    state?: "fixed" | "open" | "declined",
    category: Finding["category"] = "correctness",
  ) => {
    const earlier =
      state === undefined ? [] : [{ id: "R1-1", state, why: "said so" }];
    const ledger = await settle(review({ earlier }), {
      past: await reviewed(blocker({ category })),
      requirements,
      minConfidence: 0.8,
      facts: { ...facts(), isFixed: () => Promise.resolve(isFixed) },
    });
    return [ledger.items[0]?.state, ledger.items[0]?.why];
  };

  it("is fixed when its test passes, and open when it does not, whatever the reviewer says", async () => {
    expect(await after(true)).toEqual(["fixed", "its test passes"]);
    expect(await after(true, "open")).toEqual(["fixed", "its test passes"]);
    expect(await after(false, "fixed")).toEqual(["open", ""]);
  });

  it("is the reviewer's to decline, or to answer when the test no longer runs", async () => {
    expect(await after(false, "declined")).toEqual(["declined", "said so"]);
    expect(await after(undefined, "fixed")).toEqual(["fixed", "said so"]);
    expect(await after(undefined)).toEqual(["open", ""]);
  });

  it("does not run for a gap in the tests", async () => {
    expect(await after(true, "open", "test")).toEqual(["open", ""]);
  });
});

describe("a question", () => {
  it.each([
    [[], "question"],
    [[{ id: "R2-1", state: "open" as const, why: "" }], "question"],
    [[{ id: "R2-1", state: "declined" as const, why: "" }], "declined"],
  ])("after the answers %j is %s", async (earlier, state) => {
    const past = await reviewed();
    const untested = { ...proof, test: { ...proof.test, code: "" } };
    const ledger = await settled(
      review({ findings: [blocker({ proof: untested })] }),
      { past },
    );
    expect(ledger.items.at(-1)?.state).toBe("question");
    const next = await settled(review({ earlier }), {
      past: { ...past, ledger },
    });
    expect(next.items.at(-1)).toMatchObject({ id: "R2-1", state });
  });
});

describe("what a new plan asks more of", () => {
  it("is a requirement that is new, behaves differently or has a new Kills line", () => {
    const base = { level: "module", behaviour: "x", task: 1 } as const;
    const before = ["A", "B", "C", "D"].map((id) => ({
      ...base,
      id,
      kills: ["k", "l"],
    }));
    const now = [
      { ...base, id: "A", task: 2, kills: ["l"] },
      { ...base, id: "B", behaviour: "y", kills: ["k", "l"] },
      { ...base, id: "C", kills: ["k", "m"] },
      { ...base, id: "E", kills: ["k"] },
    ];
    expect([...newRequirements(before, now)]).toEqual(["B", "C", "E"]);
  });
});
