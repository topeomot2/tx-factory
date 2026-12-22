import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  HookCallback,
  HookInput,
  Options,
} from "@anthropic-ai/claude-agent-sdk";
import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { parseOutput, runAgent, type AgentRun, type Query } from "./agent.ts";
import { Blocked, sleep, Transient } from "./errors.ts";
import { treeProcesses } from "./processes.ts";
import { createRedactor } from "./redact.ts";
import { assistant, result } from "./testing/agents.ts";

const SECRET = "agent-token-value";
let transcript: string;
let given: Options | undefined;
let used: [number, number][];
let queue: string[];

beforeEach(() => {
  transcript = join(mkdtempSync(join(tmpdir(), "agent-")), "a/b.jsonl");
  given = undefined;
  used = [];
  queue = [];
});

const run = (more: Partial<AgentRun> = {}): AgentRun => ({
  role: "implementer",
  model: "model-x",
  effort: "medium",
  prompt: { text: "the prompt", schema: { type: "object" } },
  cwd: "/work",
  env: { ANTHROPIC_AUTH_TOKEN: SECRET },
  locked: ["docs/**"],
  maxBudgetUsd: 4,
  signal: new AbortController().signal,
  group: treeProcesses().group("x"),
  enterHeavy: () => {
    queue.push("enter");
    return Promise.resolve(() => {
      queue.push("leave");
    });
  },
  transcript,
  redact: createRedactor([SECRET]),
  onTokens: (...args) => used.push(args),
  ...more,
});

/** A session that sends these messages, doing `during` before the last. */
const session = (
  messages: unknown[],
  during: (options: Options) => unknown = () => null,
): Query =>
  async function* ({ options }) {
    given = options;
    for (const [at, message] of messages.entries()) {
      if (at === messages.length - 1) await during(options);
      yield message;
    }
  };

describe("an agent session", () => {
  it("returns its structured output, real cost and tokens", async () => {
    const end = await runAgent(
      session([
        assistant("a"),
        assistant("a"),
        assistant("b"),
        result({ ok: 1 }),
      ]),
      run(),
    );
    expect(end).toEqual({
      output: { ok: 1 },
      error: undefined,
      costUsd: 0.25,
      tokens: 200,
    });
    // Two messages of one reply count once.
    expect(used.map(([tokens]) => tokens)).toEqual([95, 95, 190]);
  });

  it("gets only its role's tools, its budget and no settings from disk", async () => {
    await runAgent(session([result({})]), run({ role: "critic" }));
    expect(given).toMatchObject({
      cwd: "/work",
      model: "model-x",
      effort: "medium",
      maxBudgetUsd: 4,
      tools: ["Read", "Grep", "Glob", "Bash"],
      allowedTools: ["Read", "Grep", "Glob", "Bash"],
      permissionMode: "dontAsk",
      settingSources: [],
      verbatimPrompts: true,
      env: { ANTHROPIC_AUTH_TOKEN: SECRET },
      outputFormat: { type: "json_schema", schema: { type: "object" } },
    });
  });

  it("writes every message down, without secrets", async () => {
    await runAgent(
      session([{ type: "user", text: `env: ${SECRET}` }, result({})]),
      run(),
    );
    const text = readFileSync(transcript, "utf8");
    expect(text.trim().split("\n")).toHaveLength(2);
    expect(text).toContain("env: [redacted]");
    expect(text).not.toContain(SECRET);
  });

  it("blocks the task when its budget runs out", async () => {
    const end = await runAgent(
      session([result(undefined, { subtype: "error_max_budget_usd" })]),
      run(),
    );
    expect(end.error).toBeInstanceOf(Blocked);
    expect(end.costUsd).toBe(0.25);
  });

  it("does not take a spent budget for a broken session", async () => {
    const spent = result(undefined, { subtype: "error_max_budget_usd" });
    const end = await runAgent(async function* () {
      yield await Promise.resolve(spent);
      throw new Error("Reached maximum budget");
    }, run());
    expect(end.error).toEqual(new Blocked("the spend budget ran out"));
  });

  it.each([
    [[result(undefined)], "no structured output"],
    [
      [result(undefined, { subtype: "error_during_execution", errors: ["x"] })],
      "error_during_execution): x",
    ],
    [[], "without a result"],
    [[assistant("a")], "without a result"],
  ])("may be tried again after %j", async (messages, why) => {
    const end = await runAgent(session(messages), run());
    expect(end.error).toBeInstanceOf(Transient);
    expect(end.error?.message).toContain(why);
  });

  it("may be tried again after it broke, with an estimate of its cost", async () => {
    const end = await runAgent(
      session([assistant("a"), null], () => {
        throw new Error("pipe closed");
      }),
      run(),
    );
    expect(end.error).toBeInstanceOf(Transient);
    expect(end.error?.message).toContain("pipe closed");
    expect(end.tokens).toBe(95);
    expect(end.costUsd).toBeGreaterThan(0);
  });

  it("ends with the reason it was stopped", async () => {
    const stop = new AbortController();
    const end = await runAgent(
      session([null], async (options) => {
        stop.abort(new Blocked("out of time"));
        await sleep(60_000, options.abortController?.signal);
      }),
      run({ signal: stop.signal }),
    );
    expect(end.error).toEqual(new Blocked("out of time"));
    const late = await runAgent(
      session([result({})]),
      run({ signal: stop.signal }),
    );
    expect(late.error).toEqual(new Blocked("out of time"));
  });

  it("says what the program printed when it broke", async () => {
    const end = await runAgent(
      session([null], async (options) => {
        const child = options.spawnClaudeCodeProcess?.({
          command: "sh",
          args: ["-c", "echo bad option >&2; exit 1"],
          env: { PATH: process.env["PATH"] },
          signal: new AbortController().signal,
          cwd: "/",
        });
        await new Promise<void>((resolve) => {
          child?.once("exit", () => {
            resolve();
          });
        });
        await sleep(50);
        throw new Error("exit 1");
      }),
      run(),
    );
    expect(end.error?.message).toBe(
      "the agent session broke: exit 1\nbad option",
    );
  });
});

describe("the hooks", () => {
  const base = { session_id: "s", transcript_path: "t", cwd: "/work" };
  const before = (tool_name: string, tool_input: unknown): HookInput => ({
    ...base,
    hook_event_name: "PreToolUse",
    tool_name,
    tool_input,
    tool_use_id: "u",
  });
  const hook = (
    options: Options,
    event: "PreToolUse" | "PostToolUse" | "PostToolUseFailure",
  ): HookCallback => {
    const found = options.hooks?.[event]?.[0]?.hooks[0];
    if (found === undefined) throw new Error(`no ${event} hook`);
    return found;
  };
  const call = (
    options: Options,
    event: "PreToolUse" | "PostToolUse" | "PostToolUseFailure",
    input: HookInput,
    id: string,
  ) =>
    hook(options, event)(input, id, { signal: new AbortController().signal });

  it("refuse what the role may not change", async () => {
    let answer: unknown;
    let fine: unknown;
    await runAgent(
      session([result({})], async (options) => {
        const edit = (file_path: string) =>
          call(options, "PreToolUse", before("Edit", { file_path }), "1");
        answer = await edit("docs/a.md");
        fine = await edit("src/a.ts");
      }),
      run(),
    );
    expect(answer).toMatchObject({
      hookSpecificOutput: {
        permissionDecision: "deny",
        permissionDecisionReason:
          "docs/a.md is locked. Return a change request instead.",
      },
    });
    expect(fine).toEqual({});
    expect(given?.hooks?.PreToolUse?.[0]?.onFailure).toBe("block");
  });

  it("hold one heavy slot while any heavy command runs", async () => {
    const heavy = before("Bash", { command: "pnpm test:e2e" });
    await runAgent(
      session([result({})], async (options) => {
        await Promise.all([
          call(options, "PreToolUse", heavy, "1"),
          call(options, "PreToolUse", heavy, "2"),
        ]);
        await call(
          options,
          "PreToolUse",
          before("Bash", { command: "ls" }),
          "3",
        );
        await call(options, "PostToolUse", heavy, "3");
        await call(options, "PostToolUse", heavy, "1");
        expect(queue).toEqual(["enter"]);
        await call(options, "PostToolUseFailure", heavy, "2");
        await sleep(0);
        expect(queue).toEqual(["enter", "leave"]);
        await call(options, "PreToolUse", heavy, "4");
      }),
      run(),
    );
    // The session ended with a command still in its slot.
    await sleep(0);
    expect(queue).toEqual(["enter", "leave", "enter", "leave"]);
  });

  it("stop the session when its slot is taken away", async () => {
    const end = await runAgent(
      session([result({})], async (options) => {
        const heavy = before("Bash", { command: "pnpm test:e2e" });
        await call(options, "PreToolUse", heavy, "1");
      }),
      run({
        enterHeavy: (_signal, onLost) => {
          onLost(new Transient("slot lost"));
          return Promise.resolve(() => undefined);
        },
      }),
    );
    expect(end.error).toEqual(new Transient("slot lost"));
  });
});

describe("an agent's output", () => {
  it("is checked, and may be right the next time", () => {
    const schema = z.object({ a: z.number() });
    expect(parseOutput(schema, { a: 1 })).toEqual({ a: 1 });
    expect(() => parseOutput(schema, { a: "1" })).toThrow(Transient);
  });
});
