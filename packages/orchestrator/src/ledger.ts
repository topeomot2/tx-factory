// The findings of every review in an attempt, and which of them still block.
// The first review is the full one. Later ones close its findings and check
// what changed, so a task ends: code decides what counts as new, not the
// reviewer. No git or model calls here; `Facts` answers for the worktree.
import { z } from "zod";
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
  /** A file's length, or undefined if it is not there. */
  lineCount(path: string): Promise<number | undefined>;
}

/** How far from a change a finding's line may be and still be about it. */
const NEAR = 3;

/** A gap in the tests or the rules: the code itself may well be right. */
export const isGap = ({ finding }: Item): boolean =>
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
  const items = (past?.ledger.items ?? []).map((item) =>
    answered(item, review),
  );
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
    const verdict =
      past === undefined ? BLOCKS : await judgeLater(finding, replanned, facts);
    items.push({ id, ...verdict, finding });
  }
  return { round, items };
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

/** What a later review's new blocker counts as. */
async function judgeLater(
  finding: Finding,
  replanned: ReadonlySet<string>,
  facts: Facts,
): Promise<Verdict> {
  if (finding.category === "test" || finding.category === "rules") {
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
  return (await isProven(finding, facts))
    ? BLOCKS
    : { state: "question", why: "it has no complete proof" };
}

async function isProven(
  { proof: { input, trace, actual, expected } }: Finding,
  facts: Facts,
): Promise<boolean> {
  if ([input, actual, expected].some((text) => text.trim() === "")) {
    return false;
  }
  for (const step of trace) {
    const [, path = "", line = ""] = /^(.+):(\d+)$/.exec(step.trim()) ?? [];
    const length = path === "" ? 0 : ((await facts.lineCount(path)) ?? 0);
    if (Number(line) < 1 || Number(line) > length) return false;
  }
  return trace.length > 0;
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
