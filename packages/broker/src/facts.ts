// Reads the facts the policy needs from GitHub (label events, PRs, check
// runs) and parses them at the edge, so policy.ts only sees plain values.
import { z } from "zod";
import type { GitHub } from "./github.ts";
import type { CheckRun, LabelEvent, PullFacts } from "./policy.ts";

const PAGE = 100;

const IssueEventSchema = z.object({
  id: z.number(),
  event: z.string(),
  actor: z.object({ login: z.string() }).nullable(),
  label: z.object({ name: z.string() }).optional(),
});

const IssueSchema = z.object({
  number: z.number(),
  pull_request: z.object({}).loose().optional(),
});

const PullSchema = z.object({
  number: z.number(),
  state: z.string(),
  draft: z.boolean().optional(),
  base: z.object({ ref: z.string() }),
  head: z.object({
    ref: z.string(),
    sha: z.string(),
    repo: z.object({ full_name: z.string() }).nullable(),
  }),
});

const CheckRunsSchema = z.object({
  check_runs: z.array(
    z.object({
      id: z.number(),
      name: z.string(),
      status: z.string(),
      conclusion: z.string().nullable(),
    }),
  ),
});

const LabelledSchema = z.array(
  z.object({
    number: z.number(),
    pull_request: z.object({}).loose().optional(),
  }),
);

const IssueTextSchema = z.object({
  title: z.string(),
  body: z.string().nullable(),
  comments: z.number(),
});

const CommentsSchema = z.array(
  z.object({
    user: z.object({ login: z.string() }).nullable(),
    created_at: z.string(),
    body: z.string().nullable().optional(),
  }),
);

const OpenPullsSchema = z.array(
  z.object({ number: z.number(), html_url: z.string() }),
);

/** What the planners read: the issue, and the owners' comments on it. */
export interface IssueText {
  title: string;
  body: string;
  /** Oldest first. Comments by anyone else are left out. */
  ownerComments: { at: string; body: string }[];
}

export interface RepoFacts {
  /** Open issues (no pull requests) with this label, whoever added it. */
  openIssues(label: string): Promise<number[]>;
  issueText(issue: number, owners: readonly string[]): Promise<IssueText>;
  /** The open pull request from this repo's `branch`, if there is one. */
  openPull(
    branch: string,
  ): Promise<{ number: number; html_url: string } | undefined>;
  labelEvents(issue: number): Promise<LabelEvent[]>;
  /** Whether the number is a pull request (GitHub numbers both alike). */
  isPull(issue: number): Promise<boolean>;
  pull(number: number): Promise<PullFacts>;
  checkRuns(sha: string): Promise<CheckRun[]>;
}

export function createRepoFacts(github: GitHub, repo: string): RepoFacts {
  async function pages<T>(
    path: (page: number) => string,
    read: (body: unknown) => T[],
  ): Promise<T[]> {
    const all: T[] = [];
    for (let page = 1; ; page++) {
      const items = read(await github.rest("GET", path(page)));
      all.push(...items);
      if (items.length < PAGE) return all;
    }
  }

  return {
    openIssues: async (label) =>
      (
        await pages(
          (page) =>
            `/repos/${repo}/issues?state=open&labels=${encodeURIComponent(label)}&per_page=${String(PAGE)}&page=${String(page)}`,
          (body) => LabelledSchema.parse(body),
        )
      )
        .filter((issue) => issue.pull_request === undefined)
        .map((issue) => issue.number),
    issueText: async (issue, owners) => {
      const path = `/repos/${repo}/issues/${String(issue)}`;
      const { title, body, comments } = IssueTextSchema.parse(
        await github.rest("GET", path),
      );
      const all =
        comments === 0
          ? []
          : await pages(
              (page) =>
                `${path}/comments?per_page=${String(PAGE)}&page=${String(page)}`,
              (reply) => CommentsSchema.parse(reply),
            );
      return {
        title,
        body: body ?? "",
        ownerComments: all
          .filter((c) => c.user !== null && owners.includes(c.user.login))
          .map((c) => ({ at: c.created_at, body: c.body ?? "" })),
      };
    },
    openPull: async (branch) => {
      const owner = repo.split("/")[0] ?? "";
      const [pull] = OpenPullsSchema.parse(
        await github.rest(
          "GET",
          `/repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`,
        ),
      );
      return pull;
    },
    labelEvents: (issue) =>
      pages(
        (page) =>
          `/repos/${repo}/issues/${String(issue)}/events?per_page=${String(PAGE)}&page=${String(page)}`,
        (body) =>
          z
            .array(IssueEventSchema)
            .parse(body)
            .map((event) => ({
              id: event.id,
              event: event.event,
              actor: event.actor?.login ?? "",
              label: event.label?.name,
            })),
      ),
    isPull: async (issue) =>
      IssueSchema.parse(
        await github.rest("GET", `/repos/${repo}/issues/${String(issue)}`),
      ).pull_request !== undefined,
    pull: async (number) => {
      const pr = PullSchema.parse(
        await github.rest("GET", `/repos/${repo}/pulls/${String(number)}`),
      );
      return {
        state: pr.state,
        draft: pr.draft ?? false,
        base: pr.base.ref,
        head: pr.head.ref,
        headRepo: pr.head.repo?.full_name,
        headSha: pr.head.sha,
      };
    },
    checkRuns: (sha) =>
      pages(
        (page) =>
          `/repos/${repo}/commits/${sha}/check-runs?per_page=${String(PAGE)}&page=${String(page)}`,
        (body) => CheckRunsSchema.parse(body).check_runs,
      ),
  };
}
