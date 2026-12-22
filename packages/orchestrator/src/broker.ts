// The orchestrator's only way to GitHub: the broker's narrow endpoints.
import { z } from "zod";
import { AutonomySchema } from "./config.ts";
import { Transient } from "./errors.ts";

const accepted = <T extends z.ZodType>(value: T) =>
  z.object({ value, eventId: z.number().optional() }).optional();

/** Owner labels that count; the broker checked who added each one. */
const ControlsSchema = z.object({
  approved: accepted(z.literal(true)),
  resume: accepted(z.literal(true)),
  stop: accepted(z.literal(true)),
  time: accepted(z.number()),
  budget: accepted(z.number()),
  autonomy: accepted(AutonomySchema),
});
export type Controls = z.infer<typeof ControlsSchema>;

const IssuesSchema = z.object({ issues: z.array(z.number()) });

const IssueSchema = z.object({
  title: z.string(),
  body: z.string(),
  /** Comments by an owner, oldest first. */
  ownerComments: z.array(z.object({ at: z.string(), body: z.string() })),
});
export type Issue = z.infer<typeof IssueSchema>;

const PullSchema = z.object({ number: z.number(), html_url: z.string() });
export type Pull = z.infer<typeof PullSchema>;

/** The broker's own refusal, or GitHub's, which it passes on as a 409. */
const RefusalSchema = z.union([
  z.object({ reasons: z.array(z.string()) }),
  z
    .object({ error: z.literal("github"), message: z.string() })
    .transform(({ message }) => ({ reasons: [`GitHub: ${message}`] })),
]);

/** The broker's policy or GitHub said no. Asking again changes nothing by itself. */
export class Refused extends Error {
  readonly reasons: string[];
  constructor(reasons: string[]) {
    super(`the broker refused: ${reasons.join("; ")}`);
    this.name = "Refused";
    this.reasons = reasons;
  }
}

export interface Broker {
  /** Open issues that carry the `approved` label, whoever added it. */
  approvedIssues(): Promise<number[]>;
  controls(issue: number): Promise<Controls>;
  issue(issue: number): Promise<Issue>;
  openPullFor(branch: string): Promise<Pull | undefined>;
  openPull(pull: {
    issue: number;
    branch: string;
    title: string;
    body: string;
  }): Promise<Pull>;
  comment(issue: number, body: string): Promise<void>;
  label(
    issue: number,
    labels: { add?: string[]; remove?: string[] },
  ): Promise<void>;
  /** Merges exactly `sha`, or throws Refused with the reasons. */
  merge(pull: number, sha: string): Promise<void>;
}

export function createBroker({
  url,
  token,
  event,
  fetch = globalThis.fetch,
}: {
  url: string;
  token: string;
  /** Goes into the broker's audit log with every call. */
  event: string;
  fetch?: typeof globalThis.fetch;
}): Broker {
  async function call(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(`${url}/github${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          "x-factory-event": event,
          "content-type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch {
      // The error can quote the request, so only its kind is passed on.
      throw new Transient(`could not reach the broker (${method} ${path})`);
    }
    if (response.status >= 500 || response.status === 429) {
      throw new Transient(
        `the broker answered ${String(response.status)} (${method} ${path})`,
      );
    }
    const reply: unknown = await response.json();
    if (response.ok) return reply;
    const refusal = RefusalSchema.safeParse(reply);
    throw refusal.success
      ? new Refused(refusal.data.reasons)
      : new Error(
          `the broker answered ${String(response.status)} (${method} ${path})`,
        );
  }

  return {
    approvedIssues: async () =>
      IssuesSchema.parse(await call("GET", "/issues")).issues,
    controls: async (issue) =>
      ControlsSchema.parse(
        await call("GET", `/issues/${String(issue)}/controls`),
      ),
    issue: async (issue) =>
      IssueSchema.parse(await call("GET", `/issues/${String(issue)}`)),
    openPullFor: async (branch) =>
      z
        .object({ pull: PullSchema.nullable() })
        .parse(await call("GET", `/pulls?branch=${encodeURIComponent(branch)}`))
        .pull ?? undefined,
    openPull: async (pull) =>
      PullSchema.parse(await call("POST", "/pulls", pull)),
    comment: async (issue, body) => {
      await call("POST", "/comments", { issue, body });
    },
    label: async (issue, labels) => {
      await call("POST", "/labels", { issue, ...labels });
    },
    merge: async (pull, sha) => {
      await call("POST", "/merge", { pull, sha });
    },
  };
}
