// What each agent role returns. These mirror the JSON schemas beside the
// skills (skills/*/*.schema.json), which the model is held to;
// here the reply is parsed again, so the flow only sees checked values.
import { z } from "zod";

export const PlanSchema = z.object({
  status: z.enum(["planned", "blocked"]),
  plan: z.string(),
  requirements: z.array(
    z.object({
      id: z.string(),
      level: z.enum(["product", "module", "property", "integration"]),
      behaviour: z.string(),
      task: z.number().int().min(1),
      /** Plausible wrong implementations whose tests this one must fail. */
      kills: z.array(z.string()),
    }),
  ),
  safeguards: z.array(z.object({ rule: z.string(), reason: z.string() })),
  reviewFocus: z.array(
    z.object({
      input: z.string(),
      expected: z.string(),
      coveredBy: z.string(),
    }),
  ),
  rulings: z.array(
    z.object({
      kind: z.enum(["how", "what"]),
      what: z.string(),
      why: z.string(),
      costIfWrong: z.string(),
    }),
  ),
  /** One per finding of the plan critic, in its order; empty before it. */
  criticAnswers: z.array(
    z.object({
      finding: z.string(),
      decision: z.enum(["fixed", "rejected"]),
      why: z.string(),
    }),
  ),
  /** The reviewer's open test and rule gaps this plan rules out, by ID. */
  declined: z.array(z.object({ id: z.string(), why: z.string() })).default([]),
  blocked: z.object({ reason: z.string() }).nullable(),
  planPath: z.string(),
  files: z.array(z.string()),
  commit: z.string(),
});
export type Plan = z.infer<typeof PlanSchema>;

export const CritiqueSchema = z.object({
  summary: z.string(),
  findings: z.array(
    z.object({
      /** A requirement ID, or the plan section the finding is about. */
      target: z.string(),
      category: z.enum(["weak-proof", "missing", "wrong-value", "other"]),
      problem: z.string(),
      /** For a weak proof: a wrong implementation its tests would pass. */
      mutant: z.string(),
      suggestion: z.string(),
    }),
  ),
});
export type Critique = z.infer<typeof CritiqueSchema>;

export const WorkSchema = z.object({
  status: z.enum(["done", "change_request", "stuck"]),
  summary: z.string(),
  requirements: z.array(
    z.object({
      id: z.string(),
      status: z.enum(["green", "blocked", "not_started"]),
      tests: z.array(z.string()),
    }),
  ),
  safeguards: z.array(z.object({ rule: z.string(), where: z.string() })),
  commits: z.array(z.object({ sha: z.string(), message: z.string() })),
  changeRequests: z.array(
    z.object({
      target: z.string(),
      problem: z.string(),
      proposal: z.string(),
    }),
  ),
  failures: z.array(
    z.object({ check: z.string(), output: z.string(), tried: z.string() }),
  ),
  /** Findings no test could be made to fail for, for the next review. */
  disputes: z
    .array(z.object({ id: z.string(), tried: z.string() }))
    .default([]),
});
export type Work = z.infer<typeof WorkSchema>;

// The fields with a default came later: a review stored without them still
// loads.
export const FindingSchema = z.object({
  severity: z.enum(["blocker", "note"]),
  category: z.enum([
    "test",
    "spec",
    "correctness",
    "security",
    "rules",
    "declined",
  ]),
  confidence: z.number(),
  path: z.string(),
  line: z.number().int(),
  body: z.string(),
  changeRequest: z.boolean(),
  /** The requirement it is about, or "". */
  requirement: z.string().default(""),
  /** How wrong code goes wrong; empty for other findings. */
  proof: z
    .object({
      input: z.string(),
      /** The way through the code: "src/a.ts:12". */
      trace: z.array(z.string()),
      actual: z.string(),
      expected: z.string(),
      /** Who says what should happen: a line of the issue or a spec, or a
       * rule that always holds. */
      source: z
        .object({
          kind: z.enum([
            "none",
            "issue",
            "spec",
            "crash",
            "data-loss",
            "security",
          ]),
          /** For `spec`: the file under specs/ or packages/contracts/. */
          path: z.string(),
          quote: z.string(),
        })
        .default({ kind: "none", path: "", quote: "" }),
      /** Checks against `RESULT`, which the orchestrator fills in (proof.ts). */
      test: z
        .object({
          path: z.string(),
          code: z.string(),
          actual: z.string(),
          expected: z.string(),
        })
        .default({ path: "", code: "", actual: "", expected: "" }),
    })
    .default({
      input: "",
      trace: [],
      actual: "",
      expected: "",
      source: { kind: "none", path: "", quote: "" },
      test: { path: "", code: "", actual: "", expected: "" },
    }),
});
export type Finding = z.infer<typeof FindingSchema>;

export const ReviewSchema = z.object({
  verdict: z.enum(["approve", "changes"]),
  summary: z.string(),
  requirements: z.array(
    z.object({
      id: z.string(),
      status: z.enum(["ok", "weak-test", "wrong-code", "missing"]),
      note: z.string(),
    }),
  ),
  /** In a later review: one answer for each blocker that was open. */
  earlier: z
    .array(
      z.object({
        id: z.string(),
        state: z.enum(["fixed", "open", "declined"]),
        why: z.string(),
      }),
    )
    .default([]),
  findings: z.array(FindingSchema),
  ownerReview: z.object({ needed: z.boolean(), reason: z.string() }),
});
export type Review = z.infer<typeof ReviewSchema>;
