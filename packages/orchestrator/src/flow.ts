// The whole life of a task, on one page:
//
//   plan -> critique -> revise -> (owner's OK) -> implement -> gates -> review -> ship
//
// Each `step` is stored when it ends. After a crash this runs again from the
// top and takes the stored results, so the loops, counts and limits come out
// the same and the work goes on where it stopped.
import { z } from "zod";
import type { Autonomy } from "./config.ts";
import { Blocked } from "./errors.ts";
import {
  asText,
  isGap,
  LedgerSchema,
  openItems,
  ruleOut,
  type Ledger,
  type Past,
} from "./ledger.ts";
import {
  failure,
  GateResultSchema,
  StallRule,
  type GateResult,
} from "./gates.ts";
import type { Input } from "./prompts.ts";
import {
  CritiqueSchema,
  PlanSchema,
  ReviewSchema,
  WorkSchema,
  type Critique,
  type Plan,
  type Review,
  type Work,
} from "./schemas.ts";
import type { Sync } from "./worktree.ts";

/** Review rejections before the task goes back to the planner, once. */
export const MAX_REJECTIONS = 3;
/** Times the planner answers a change request before the owner is asked. */
export const MAX_CHANGE_REQUESTS = 3;

export interface Shipped {
  reason: string;
  url?: string | undefined;
}

export interface StepContext {
  /** The worktree's commit when the step first began. */
  startSha: string;
  /** Whether an earlier run of this step was cut off. */
  interrupted: boolean;
}

/** Everything a finished task's PR is written from. */
export interface Built {
  plan: Plan;
  work: Work;
  review: Review;
  /** Every finding of the attempt; open ones are gaps the owner must judge. */
  ledger: Ledger;
}

/** A review, the commit it read, and the findings as they stand after it. */
const ReviewedSchema = ReviewSchema.extend({
  head: z.string(),
  /** Missing in a review stored before there was a ledger. */
  ledger: LedgerSchema.optional(),
});

/** What the flow stands on. task.ts makes the real one; tests fake it. */
export interface Helpers {
  autonomy: Autonomy;
  /** The owner's comments on a resumed task, or empty. */
  ownerNotes: string;
  step<T extends z.ZodType>(
    key: string,
    schema: T,
    work: (context: StepContext) => Promise<z.infer<T>>,
  ): Promise<z.infer<T>>;
  /** Throws Failed if main itself does not install and check green. */
  baseline(): Promise<void>;
  /** The planner writes the plan and lands its specs, contracts and stubs. */
  plan(extra: readonly Input[], context: StepContext): Promise<Plan>;
  /** A second model family reads the landed plan once; it changes nothing. */
  critique(plan: Plan): Promise<Critique>;
  planGates(startSha: string): Promise<GateResult>;
  /** Waits for the owner's OK on the nth plan of this attempt. */
  ownerApproval(plan: Plan, version: number): void;
  /** Marks the plan's specs approved; returns the commit they are locked at. */
  lockSpecs(plan: Plan): Promise<string>;
  implement(
    plan: Plan,
    feedback: readonly Input[],
    context: StepContext,
  ): Promise<Work>;
  gates(lockedAt: string): Promise<GateResult>;
  /** `past` is what the last review of this attempt saw and found. */
  review(
    plan: Plan,
    work: Work,
    past: Past | undefined,
  ): Promise<Review & { ledger: Ledger }>;
  sync(context: StepContext): Promise<Sync>;
  ship(built: Built): Promise<Shipped>;
}

const SyncSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("current") }),
  z.object({ status: z.literal("rebased"), head: z.string() }),
  z.object({ status: z.literal("conflict"), files: z.array(z.string()) }),
]);
const ShippedSchema = z.object({
  reason: z.string(),
  url: z.string().optional(),
});

export async function runFlow(f: Helpers): Promise<Shipped> {
  await f.step("baseline", z.null(), async () => {
    await f.baseline();
    return null;
  });
  let extra: Input[] =
    f.ownerNotes === ""
      ? []
      : [{ label: "the owner's comments", text: f.ownerNotes }];
  let rejected = false;
  let changeRequests = 0;
  let past: Past | undefined;
  for (let version = 1; ; version++) {
    const plan = await makePlan(f, `v${String(version)}`, extra);
    if (f.autonomy === "ask") f.ownerApproval(plan, version);
    if (past !== undefined) {
      past = { ...past, ledger: ruleOut(past.ledger, plan.declined) };
    }
    const built = await build(f, `v${String(version)}`, plan, past);
    if (built.status === "approved") {
      return f.step("ship", ShippedSchema, () => f.ship({ plan, ...built }));
    }
    past = built.past;
    // Back to the planner: once after the last rejection, and a few times
    // for lines of the plan that turned out wrong.
    if (built.status === "rejected") {
      if (rejected) {
        throw new Blocked(
          "the reviewer still rejects the work after a new plan",
        );
      }
      rejected = true;
    } else if (++changeRequests > MAX_CHANGE_REQUESTS) {
      throw new Blocked(
        `${String(changeRequests)} change requests: the plan does not settle`,
      );
    }
    extra = [
      { label: "the plan so far", text: plan.plan },
      { label: built.status.replace("_", " "), text: built.why },
    ];
    // A change request of the implementer's does not name them.
    const open = past === undefined ? [] : openItems(past.ledger);
    if (open.length > 0 && asText(open) !== built.why) {
      extra.push({ label: "the reviewer's open findings", text: asText(open) });
    }
  }
}

async function makePlan(
  f: Helpers,
  version: string,
  extra: readonly Input[],
): Promise<Plan> {
  const draft = await landPlan(f, `${version} plan`, extra, 0);
  // One read by the critic, one revision, no loop: the planner has the last
  // word on each finding, and says why in its answers.
  const critique = await f.step(`${version} critique`, CritiqueSchema, () =>
    f.critique(draft),
  );
  if (critique.findings.length === 0) return draft;
  return landPlan(
    f,
    `${version} revise`,
    [
      ...extra,
      { label: "your plan before the critique", text: draft.plan },
      {
        label: "the plan critic's findings",
        text: JSON.stringify(critique.findings, null, 2),
      },
    ],
    critique.findings.length,
  );
}

/** Planner turns until the plan is landed and its gates are green. */
async function landPlan(
  f: Helpers,
  name: string,
  extra: readonly Input[],
  findings: number,
): Promise<Plan> {
  const stall = new StallRule();
  let problems: Input[] = [];
  // The gates check everything since the first turn began.
  let from: string | undefined;
  for (let turn = 1; ; turn++) {
    const key = `${name} ${String(turn)}`;
    const plan = await f.step(
      key,
      PlanSchema.extend({ startSha: z.string() }),
      async (context) => ({
        ...(await f.plan([...extra, ...problems], context)),
        startSha: context.startSha,
      }),
    );
    const since = (from ??= plan.startSha);
    if (plan.status === "blocked") {
      throw new Blocked(
        `planning: ${plan.blocked?.reason ?? "no reason given"}`,
      );
    }
    const gates = await f.step(`${key} gates`, GateResultSchema, () =>
      f.planGates(since),
    );
    const failures = [...gates.failures, ...shape(plan, findings)];
    if (failures.length === 0) return plan;
    stall.record({ failures });
    problems = failed({ failures });
  }
}

/** What the plan's JSON must hold, beyond its schema. */
export function shape(plan: Plan, findings: number): GateResult["failures"] {
  const failures: GateResult["failures"] = [];
  const bare = plan.requirements
    .filter((requirement) => requirement.kills.length === 0)
    .map((requirement) => requirement.id);
  if (bare.length > 0) {
    failures.push(
      failure(
        "kills",
        `Every requirement names at least one wrong implementation its tests must fail. None for: ${bare.join(", ")}`,
      ),
    );
  }
  if (plan.criticAnswers.length < findings) {
    failures.push(
      failure(
        "critic answers",
        `The critic made ${String(findings)} findings; criticAnswers has ${String(plan.criticAnswers.length)}. Answer each one, in order, as fixed or rejected with why.`,
      ),
    );
  }
  return failures;
}

type BuildEnd =
  | { status: "approved"; work: Work; review: Review; ledger: Ledger }
  | {
      status: "rejected" | "change_request";
      why: string;
      /** For the first review of the next plan's work. */
      past: Past | undefined;
    };

async function build(
  f: Helpers,
  version: string,
  plan: Plan,
  earlier: Past | undefined,
): Promise<BuildEnd> {
  let lockedAt = await f.step(`${version} lock specs`, z.string(), () =>
    f.lockSpecs(plan),
  );
  const stall = new StallRule();
  let feedback: Input[] | undefined = [];
  let work: Work | undefined;
  let review: Review | undefined;
  let past = earlier;
  let rejections = 0;
  let conflicts = 0;
  for (let turn = 1; ; turn++) {
    const key = `${version} turn ${String(turn)}`;

    // No feedback means the code did not change except by a clean rebase.
    if (work === undefined || feedback !== undefined) {
      const given: Input[] = feedback ?? [];
      // A turn that only fixed a gate does not repeat what no review has read.
      const unread = review === undefined ? (work?.disputes ?? []) : [];
      work = await f.step(`${key} implement`, WorkSchema, (context) =>
        f.implement(plan, given, context),
      );
      work = { ...work, disputes: [...unread, ...work.disputes] };
      review = undefined;
      if (work.status === "change_request") {
        return {
          status: "change_request",
          why: JSON.stringify(work.changeRequests, null, 2),
          past,
        };
      }
      if (work.status === "stuck") {
        throw new Blocked(
          `the implementer is stuck: ${work.failures.map((x) => `${x.check} (${x.tried})`).join("; ")}`,
        );
      }
    }

    // A failing gate goes straight back and is not a rejection.
    const gates = await f.step(`${key} gates`, GateResultSchema, () =>
      f.gates(lockedAt),
    );
    if (gates.failures.length > 0) {
      stall.record(gates);
      feedback = failed(gates);
      continue;
    }

    if (review === undefined) {
      const done = work;
      const last = past;
      const reviewed = await f.step(
        `${key} review`,
        ReviewedSchema,
        async (context) => ({
          ...(await f.review(plan, done, last)),
          head: context.startSha,
        }),
      );
      review = reviewed;
      past = {
        head: reviewed.head,
        requirements: plan.requirements,
        ledger: reviewed.ledger ?? firstLedger(reviewed),
      };
      const open = openItems(past.ledger);
      if (open.length > 0) {
        const why = asText(open);
        if (open.some(({ finding }) => finding.changeRequest)) {
          return { status: "change_request", why, past };
        }
        if (++rejections < MAX_REJECTIONS) {
          feedback = [{ label: "the reviewer's findings", text: why }];
          continue;
        }
        if (!open.every(isGap)) return { status: "rejected", why, past };
        // No code is known to be wrong: the owner judges the gaps in the PR.
      }
    }

    const sync = await f.step(`${key} sync`, SyncSchema, (context) =>
      f.sync(context),
    );
    const ledger = past?.ledger ?? { round: 0, items: [] };
    if (sync.status === "current") {
      return { status: "approved", work, review, ledger };
    }
    if (sync.status === "rebased") {
      lockedAt = sync.head;
      feedback = undefined;
    } else if (++conflicts > 1 || openItems(ledger).length > 0) {
      throw new Blocked(
        conflicts > 1
          ? `main conflicts with this task again: ${sync.files.join(", ")}`
          : `main conflicts with this task, and it has no reviews left: ${sync.files.join(", ")}`,
      );
    } else {
      feedback = [
        {
          label: "merge conflict",
          text: `Main moved, and \`git rebase origin/main\` stops on a conflict in:\n${sync.files.join("\n")}\nRun that rebase, resolve each conflict so both changes hold, and finish it.`,
        },
      ];
    }
  }
}

/** For a stored review without a ledger: every blocker in it is open. */
function firstLedger(review: Review): Ledger {
  const items = review.findings.map((finding, index) => ({
    id: `R1-${String(index + 1)}`,
    state:
      finding.severity === "blocker" ? ("open" as const) : ("note" as const),
    why: "",
    finding,
  }));
  return { round: 1, items };
}

function failed(gates: GateResult): Input[] {
  return gates.failures.map(({ check, output }) => ({
    label: `failing check: ${check}`,
    text: output,
  }));
}
