// A stand-in for the Agent SDK's `query()`: one function per role does the
// agent's work in the worktree and returns its structured output.
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import type { Query } from "../agent.ts";
import type { Role } from "../config.ts";
import type { Critique, Finding, Plan, Review, Work } from "../schemas.ts";

const ROLES: Record<string, Role> = {
  Planner: "planner",
  Critic: "critic",
  Implementer: "implementer",
  Reviewer: "reviewer",
};

export interface Session {
  role: Role;
  prompt: string;
  options: Options;
}

const usage = {
  input_tokens: 10,
  output_tokens: 5,
  cache_read_input_tokens: 80,
  cache_creation_input_tokens: null,
};

export const assistant = (id: string) => ({
  type: "assistant",
  message: { id, usage },
});

export const result = (output: unknown, more: object = {}) => ({
  type: "result",
  subtype: "success",
  total_cost_usd: 0.25,
  modelUsage: {
    m: {
      inputTokens: 10,
      outputTokens: 10,
      cacheReadInputTokens: 180,
      cacheCreationInputTokens: 0,
    },
  },
  result: "done",
  structured_output: output,
  ...more,
});

/** Each session runs `work` for its role; what it returns is the output. */
export function fakeQuery(work: (session: Session) => unknown): Query {
  return async function* ({ prompt, options }) {
    const name = /You are the \*\*(.+?)\*\*/.exec(prompt)?.[1] ?? "";
    const role = ROLES[name];
    if (role === undefined) throw new Error(`no role in the prompt: ${name}`);
    yield { type: "system", subtype: "init" };
    yield assistant("m1");
    yield result(await work({ role, prompt, options }));
  };
}

export const plan = (more: Partial<Plan> = {}): Plan => ({
  status: "planned",
  plan: "do it",
  requirements: [
    {
      id: "ACC-1",
      level: "module",
      behaviour: "works",
      task: 1,
      kills: ["returns the default"],
    },
  ],
  safeguards: [],
  reviewFocus: [],
  rulings: [],
  criticAnswers: [],
  declined: [],
  blocked: null,
  planPath: "plans/issue-7.md",
  files: ["plans/issue-7.md"],
  commit: "abc",
  ...more,
});

export const critique = (more: Partial<Critique> = {}): Critique => ({
  summary: "fine",
  findings: [],
  ...more,
});

export const finding = (
  more: Partial<Critique["findings"][number]> = {},
): Critique["findings"][number] => ({
  target: "ACC-1",
  category: "weak-proof",
  problem: "passes with the default",
  mutant: "returns the default",
  suggestion: "check the value",
  ...more,
});

export const work = (more: Partial<Work> = {}): Work => ({
  status: "done",
  summary: "did it",
  requirements: [{ id: "ACC-1", status: "green", tests: ["works"] }],
  safeguards: [],
  commits: [],
  changeRequests: [],
  failures: [],
  disputes: [],
  ...more,
});

export const review = (more: Partial<Review> = {}): Review => ({
  verdict: "approve",
  summary: "good",
  requirements: [{ id: "ACC-1", status: "ok", note: "" }],
  earlier: [],
  findings: [],
  ownerReview: { needed: false, reason: "" },
  ...more,
});

/** Shown wrong by the fake `pnpm` while the code's value is 1 (factory.ts). */
export const proof: Finding["proof"] = {
  input: "two orders at once",
  trace: ["factory.json:1"],
  actual: "stock is -1",
  expected: "one order is refused",
  source: { kind: "crash", path: "", quote: "" },
  test: {
    path: "src/thing.test.ts",
    code: "expect(thing).toBe(RESULT);",
    actual: "1",
    expected: "2",
  },
};

export const blocker = (more: Partial<Review["findings"][number]> = {}) => ({
  severity: "blocker" as const,
  category: "correctness" as const,
  confidence: 0.95,
  path: "src/a.ts",
  line: 3,
  body: "wrong",
  changeRequest: false,
  requirement: "",
  proof,
  ...more,
});
