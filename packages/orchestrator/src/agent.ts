// runAgent: one Claude session for one role. It gets the role's skill as its
// prompt, only the tools the role needs, hooks that enforce what it may
// change, and a budget; it returns checked structured output.
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { HookCallback, Options } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { Effort, Role } from "./config.ts";
import { abortReason, Blocked, messageOf, Transient } from "./errors.ts";
import type { ProcessGroup } from "./processes.ts";
import type { Prompt } from "./prompts.ts";
import type { Redact } from "./redact.ts";
import { isHeavy, refuseTool, TOOLS } from "./roles.ts";

/** The part of the Agent SDK's `query()` used here, so tests can fake it. */
export type Query = (call: {
  prompt: string;
  options: Options;
}) => AsyncIterable<unknown>;

const count = z.number().nullish();
/** The messages that matter here; every other kind is only written down. */
const MessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("assistant"),
    message: z.object({
      id: z.string(),
      usage: z.object({
        input_tokens: z.number(),
        output_tokens: z.number(),
        cache_read_input_tokens: count,
        cache_creation_input_tokens: count,
      }),
    }),
  }),
  z.object({
    type: z.literal("result"),
    subtype: z.string(),
    total_cost_usd: z.number(),
    modelUsage: z.record(
      z.string(),
      z.object({
        inputTokens: z.number(),
        outputTokens: z.number(),
        cacheReadInputTokens: z.number(),
        cacheCreationInputTokens: z.number(),
      }),
    ),
    result: z.string().default(""),
    errors: z.array(z.string()).default([]),
    structured_output: z.unknown(),
  }),
]);
type Message = z.infer<typeof MessageSchema>;

export interface AgentRun {
  role: Role;
  model: string;
  prompt: Prompt;
  effort: Effort;
  cwd: string;
  /** The session's whole environment, with the broker's agent token in it. */
  env: Record<string, string>;
  locked: readonly string[];
  maxBudgetUsd: number;
  signal: AbortSignal;
  group: ProcessGroup;
  /** Waits for a heavy slot; the returned function gives it back. */
  enterHeavy: (
    signal: AbortSignal,
    onLost: (error: Error) => void,
  ) => Promise<() => void>;
  /** Every message goes here, redacted, one JSON object per line. */
  transcript: string;
  redact: Redact;
  /** Tokens so far, and an estimate of what they cost. */
  onTokens: (tokens: number, costUsd: number) => void;
}

export interface AgentEnd {
  /** Set unless the session failed. */
  output: unknown;
  error: Error | undefined;
  costUsd: number;
  tokens: number;
}

/**
 * The real cost comes with a session's last message. One that is killed has
 * none, so it counts at this rate: high for a session that mostly rereads
 * its cache, so a budget is never passed unseen.
 */
const USD_PER_TOKEN = 3 / 1_000_000;

/** Runs the session to its end. Never rejects: a failure is in `error`. */
export async function runAgent(query: Query, run: AgentRun): Promise<AgentEnd> {
  const end: AgentEnd = {
    output: undefined,
    error: undefined,
    costUsd: 0,
    tokens: 0,
  };
  const session = new AbortController();
  const stop = () => {
    session.abort(abortReason(run.signal));
  };
  run.signal.addEventListener("abort", stop, { once: true });
  if (run.signal.aborted) stop();
  const slot = heavySlot(run, session);
  // What the program itself says when it cannot start or crashes.
  let complaint = "";
  const onStderr = (text: string) => {
    complaint = (complaint + text).slice(-2000);
  };
  mkdirSync(dirname(run.transcript), { recursive: true });
  const perMessage = new Map<string, number>();
  try {
    const messages = query({
      prompt: run.prompt.text,
      options: optionsFor(run, session, slot, onStderr),
    });
    for await (const raw of messages) {
      appendFileSync(run.transcript, `${run.redact(JSON.stringify(raw))}\n`);
      const message = MessageSchema.safeParse(raw).data;
      if (message === undefined) continue;
      if (message.type === "assistant") {
        // One reply can arrive as several messages with the same usage.
        perMessage.set(message.message.id, tokensOf(message.message.usage));
        end.tokens = sum(perMessage.values());
        end.costUsd = end.tokens * USD_PER_TOKEN;
        run.onTokens(end.tokens, end.costUsd);
      }
      if (message.type === "result") readResult(message, end);
    }
    if (end.output === undefined && end.error === undefined) {
      end.error = new Transient("the agent ended without a result");
    }
  } catch (error) {
    // The SDK also throws after a result that is an error: that result says
    // why, and whether another try can help.
    end.error ??= new Transient(
      `the agent session broke: ${messageOf(error)}\n${complaint}`.trim(),
    );
  } finally {
    run.signal.removeEventListener("abort", stop);
    slot.leave();
    await run.group.kill();
  }
  // Why the session was stopped says more than how it broke.
  if (session.signal.aborted) end.error = abortReason(session.signal);
  return end;
}

function readResult(
  message: Extract<Message, { type: "result" }>,
  end: AgentEnd,
): void {
  end.costUsd = message.total_cost_usd;
  end.tokens = Math.max(
    end.tokens,
    sum(
      Object.values(message.modelUsage).map(
        (usage) =>
          usage.inputTokens +
          usage.outputTokens +
          usage.cacheReadInputTokens +
          usage.cacheCreationInputTokens,
      ),
    ),
  );
  if (message.subtype === "error_max_budget_usd") {
    end.error = new Blocked("the spend budget ran out");
  } else if (message.subtype !== "success") {
    end.error = new Transient(
      `the agent failed (${message.subtype}): ${message.errors.join("; ")}`,
    );
  } else if (message.structured_output === undefined) {
    end.error = new Transient(
      `the agent returned no structured output: ${message.result.slice(0, 500)}`,
    );
  } else {
    end.output = message.structured_output;
  }
}

/**
 * The session's heavy slot. Its first heavy command waits for one; commands
 * running at the same time share it, so a session never waits for itself.
 */
function heavySlot(run: AgentRun, session: AbortController) {
  const using = new Set<string>();
  let slot: Promise<() => void> | undefined;
  const leave = () => {
    using.clear();
    void slot?.then(
      (give) => {
        give();
      },
      () => undefined,
    );
    slot = undefined;
  };
  return {
    enter: async (id: string) => {
      using.add(id);
      slot ??= run.enterHeavy(session.signal, (error) => {
        session.abort(error);
      });
      await slot;
    },
    exit: (id: string) => {
      if (using.delete(id) && using.size === 0) leave();
    },
    leave,
  };
}

function optionsFor(
  run: AgentRun,
  session: AbortController,
  slot: ReturnType<typeof heavySlot>,
  onStderr: (text: string) => void,
): Options {
  const before: HookCallback = async (input, id = "") => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const tool = input.tool_name;
    const args = asRecord(input.tool_input);
    const reason = refuseTool(run.role, tool, args, run);
    if (reason !== undefined) {
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: reason,
        },
      };
    }
    if (isHeavy(tool, args)) await slot.enter(id);
    return {};
  };
  const after: HookCallback = (_input, id = "") => {
    slot.exit(id);
    return Promise.resolve({});
  };
  return {
    abortController: session,
    cwd: run.cwd,
    env: run.env,
    model: run.model,
    effort: run.effort,
    maxBudgetUsd: run.maxBudgetUsd,
    tools: TOOLS[run.role],
    // Nobody can answer a prompt: what is not allowed here is refused.
    permissionMode: "dontAsk",
    allowedTools: TOOLS[run.role],
    // Nothing from the worktree's or the box's own Claude settings.
    settingSources: [],
    strictMcpConfig: true,
    // No "@file" or "/command" in an issue's text is expanded.
    verbatimPrompts: true,
    persistSession: false,
    outputFormat: { type: "json_schema", schema: run.prompt.schema },
    hooks: {
      // Waiting for a heavy slot can take as long as another task's tests.
      PreToolUse: [{ hooks: [before], timeout: 3 * 3600, onFailure: "block" }],
      PostToolUse: [{ matcher: "Bash", hooks: [after] }],
      PostToolUseFailure: [{ matcher: "Bash", hooks: [after] }],
    },
    spawnClaudeCodeProcess: ({ command, args, cwd, env, signal }) => {
      const child = run.group.spawn(command, args, {
        cwd: cwd ?? run.cwd,
        env,
        stdio: ["pipe", "pipe", "pipe"],
      });
      signal.addEventListener("abort", () => void run.group.kill(), {
        once: true,
      });
      const { stdin, stdout } = child;
      if (stdin === null || stdout === null) throw new Error("no pipes");
      child.stderr?.setEncoding("utf8").on("data", onStderr);
      return Object.assign(child, { stdin, stdout });
    },
  };
}

/** Parses an agent's reply; one that does not fit may come right next time. */
export function parseOutput<T extends z.ZodType>(
  schema: T,
  output: unknown,
): z.infer<T> {
  const parsed = schema.safeParse(output);
  if (parsed.success) return parsed.data;
  throw new Transient(
    `the agent's output does not match its schema: ${parsed.error.message}`,
  );
}

function tokensOf(
  usage: Extract<Message, { type: "assistant" }>["message"]["usage"],
): number {
  return (
    usage.input_tokens +
    usage.output_tokens +
    (usage.cache_read_input_tokens ?? 0) +
    (usage.cache_creation_input_tokens ?? 0)
  );
}

function sum(numbers: Iterable<number>): number {
  let total = 0;
  for (const number of numbers) total += number;
  return total;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? { ...value } : {};
}
