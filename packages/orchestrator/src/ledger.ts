// The findings of every review in an attempt, and which of them still block.
// The first review is the full one. Later ones close its findings and check
// what changed, so a task ends. Code decides what counts as new, and a claim
// that code is wrong counts only when its own test shows it. No git or model
// calls here; `Facts` answers for the worktree.
import { z } from "zod";
import type { Prover } from "./proof.ts";
import {
  FindingSchema,
  type Finding,
  type Plan,
  type Review,
} from "./schemas.ts";

const ItemSchema = z.object({
  /** From its review and its place in it: "R1-2". */
  id: z.string(),
  /**
   * `open` sends the work back. A `question` does not, but the PR waits for
   * the owner. A `note` is only listed.
   */
  state: z.enum(["open", "question", "fixed", "declined", "note"]),
  /** Why it is closed, or why a blocker does not block; "" otherwise. */
  why: z.string(),
  finding: FindingSchema,
});
export type Item = z.infer<typeof ItemSchema>;

export const LedgerSchema = z.object({
  /** How many reviews it holds. */
  round: z.number().int(),
  items: z.array(ItemSchema),
});
export type Ledger = z.infer<typeof LedgerSchema>;

export type Requirements = Plan["requirements"];

/** What the last review saw: the one before the review being settled. */
export interface Past {
  /** The commit it read. */
  head: string;
  requirements: Requirements;
  ledger: Ledger;
}

/** First and last line, both included. */
export type Range = readonly [first: number, last: number];

export interface Facts {
  /** Where this task changed a file since the last review. */
  changed(path: string): Promise<readonly Range[]>;
  prove: Prover["prove"];
  isFixed: Prover["isFixed"];
  /** Whether the issue, a spec or a fixed rule says what should happen. */
  isWritten(source: Finding["proof"]["source"]): Promise<boolean>;
}

/** How far from a change a finding's line may be and still be about it. */
const NEAR = 3;

/** A gap in the tests or the rules: the code itself may well be right. */
export const isGap = ({ finding }: Pick<Item, "finding">): boolean =>
  finding.category === "test" || finding.category === "rules";

export const openItems = (ledger: Ledger): Item[] =>
  ledger.items.filter((item) => item.state === "open");

/** Claims of wrong code nobody has shown to be right or wrong. */
export const questions = (ledger: Ledger): Item[] =>
  ledger.items.filter((item) => item.state === "question");

/** The ledger after `review`, which read the work for `requirements`. */
export async function settle(
  review: Review,
  {
    past,
    requirements,
    minConfidence,
    facts,
  }: {
    past: Past | undefined;
    requirements: Requirements;
    minConfidence: number;
    facts: Facts;
  },
): Promise<Ledger> {
  const round = (past?.ledger.round ?? 0) + 1;
  const items: Item[] = [];
  for (const item of past?.ledger.items ?? []) {
    items.push(await recheck(item, review, facts));
  }
  const replanned = newRequirements(past?.requirements ?? [], requirements);
  for (const [index, finding] of review.findings.entries()) {
    const id = `R${String(round)}-${String(index + 1)}`;
    if (finding.severity === "note" || finding.category === "declined") {
      items.push({ id, state: "note", why: "", finding });
      continue;
    }
    if (finding.confidence < minConfidence) {
      const why = "the reviewer is not sure enough";
      items.push({ id, state: "note", why, finding });
      continue;
    }
    const verdict = !isGap({ finding })
      ? await judgeClaim(id, finding, facts)
      : past === undefined
        ? BLOCKS
        : await judgeLateGap(finding, replanned, facts);
    items.push({ id, ...verdict, finding });
  }
  return { round, items };
}

/**
 * An open item with a test is fixed when its test says so, whatever the
 * reviewer answers; only declining it is the reviewer's to do.
 */
async function recheck(
  item: Item,
  review: Review,
  facts: Facts,
): Promise<Item> {
  const after = answered(item, review);
  const { test } = item.finding.proof;
  const isTested = !isGap(item) && test.code !== "";
  if (item.state !== "open" || after.state === "declined" || !isTested) {
    return after;
  }
  const isFixed = await facts.isFixed(item.id, test);
  // Its test no longer runs, such as after a rename: the reviewer's word.
  if (isFixed === undefined) return after;
  return isFixed ? { ...item, state: "fixed", why: "its test passes" } : item;
}

/** An open item or a question without an answer stays as it is. */
function answered(item: Item, review: Review): Item {
  if (item.state !== "open" && item.state !== "question") return item;
  const answer = review.earlier.find(({ id }) => id === item.id);
  return answer === undefined || answer.state === "open"
    ? item
    : { ...item, state: answer.state, why: answer.why };
}

type Verdict = Pick<Item, "state" | "why">;
const BLOCKS: Verdict = { state: "open", why: "" };

/** What a later review's new gap in the tests or rules counts as. */
async function judgeLateGap(
  finding: Finding,
  replanned: ReadonlySet<string>,
  facts: Facts,
): Promise<Verdict> {
  if (replanned.has(finding.requirement)) return BLOCKS;
  const changes = await facts.changed(finding.path);
  const { line } = finding;
  const isNew =
    line === 0
      ? changes.length > 0
      : changes.some(
          ([first, last]) => line >= first - NEAR && line <= last + NEAR,
        );
  return isNew
    ? BLOCKS
    : { state: "note", why: "an earlier review could have reported it" };
}

/** What a claim that code is wrong counts as: does it happen, and is it wrong? */
async function judgeClaim(
  id: string,
  { proof }: Finding,
  facts: Facts,
): Promise<Verdict> {
  const ask = (why: string): Verdict => ({ state: "question", why });
  if (proof.test.code.trim() === "") return ask("it has no test");
  switch (await facts.prove(id, proof.test)) {
    case "refuted":
      return { state: "note", why: "its own test shows the right result" };
    case "unclear":
      return ask("its test does not show it");
    case "shown":
      return (await facts.isWritten(proof.source))
        ? BLOCKS
        : ask("its test shows it, but nothing written says it is wrong");
  }
}

/** The IDs a new plan added, or asks more of than the one before. */
export function newRequirements(
  before: Requirements,
  now: Requirements,
): Set<string> {
  const changed = now.filter(({ id, behaviour, kills }) => {
    const old = before.find((requirement) => requirement.id === id);
    return (
      old?.behaviour !== behaviour ||
      kills.some((kill) => !old.kills.includes(kill))
    );
  });
  return new Set(changed.map(({ id }) => id));
}

/** A new plan may rule out a gap, never code that is wrong. */
export function ruleOut(ledger: Ledger, declined: Plan["declined"]): Ledger {
  return {
    ...ledger,
    items: ledger.items.map((item) => {
      const ruling = declined.find(({ id }) => id === item.id);
      return ruling !== undefined && item.state === "open" && isGap(item)
        ? { ...item, state: "declined", why: ruling.why }
        : item;
    }),
  };
}

/** The items as an agent reads them. */
export function asText(items: readonly Item[]): string {
  return JSON.stringify(
    items.map(({ id, state, why, finding }) => ({
      id,
      state,
      why,
      ...finding,
    })),
    null,
    2,
  );
}
