// Runs one agent session through the Codex CLI (`codex exec`), for a role
// whose model is OpenAI's: the critic and the reviewer, so that a different
// model family checks what the Claude agents wrote. The calls go
// through the broker's /openai proxy, which holds the key.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";
import type { AgentEnd, AgentRun } from "./agent.ts";
import { abortReason, Blocked, messageOf, Transient } from "./errors.ts";

export interface CodexRun extends AgentRun {
  /** The Codex CLI. */
  command: string;
  /** The broker, without a trailing "/". */
  brokerUrl: string;
  /** The agents' broker token: Codex sends it as its API key. */
  agentToken: string;
  /** Codex's own state for this session, never the box's. */
  home: string;
}

/** A model whose name starts like this runs through Codex. */
export function runsOnCodex(model: string): boolean {
  return /^(?:gpt-|o\d)/.test(model);
}

/**
 * Codex reports tokens, not dollars. Like a killed Claude session, they
 * count at this rate, which is above what the reviewer's model costs, so a
 * budget is never passed unseen.
 */
const USD_PER_TOKEN = 3 / 1_000_000;

/** Codex has no "max"; its highest effort stands in for it. */
const EFFORT: Record<AgentRun["effort"], string> = {
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "xhigh",
};

const UsageSchema = z.object({
  input_tokens: z.number(),
  output_tokens: z.number(),
});

/** The JSONL events that matter here; the rest are only written down. */
const EventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("turn.completed"), usage: UsageSchema }),
  z.object({
    type: z.literal("turn.failed"),
    error: z.object({ message: z.string() }),
  }),
  z.object({
    type: z.literal("item.completed"),
    item: z.object({ type: z.string(), text: z.string().optional() }),
  }),
]);

/** Quotes a string for a `-c key=value` override, which Codex reads as TOML. */
const toml = (value: string): string => JSON.stringify(value);

/** The arguments of `codex exec` for this run. */
export function codexArgs(run: CodexRun, schemaFile: string): string[] {
  const provider = [
    `name=${toml("Factory broker")}`,
    `base_url=${toml(`${run.brokerUrl}/openai/v1`)}`,
    `wire_api=${toml("responses")}`,
    `env_key=${toml("FACTORY_MODEL_TOKEN")}`,
    // The broker proxies HTTP only.
    "supports_websockets=false",
  ].join(", ");
  return [
    "exec",
    "--json",
    "--skip-git-repo-check",
    "--model",
    run.model,
    // The critic and reviewer read and run read-only commands; they never write.
    "--sandbox",
    "read-only",
    "--output-schema",
    schemaFile,
    "-c",
    `model_providers.broker={${provider}}`,
    "-c",
    `model_provider=${toml("broker")}`,
    "-c",
    `model_reasoning_effort=${toml(EFFORT[run.effort])}`,
    "-c",
    `approval_policy=${toml("never")}`,
    // The skill is in the prompt; the worktree's AGENTS.md is data to read,
    // not instructions loaded on its own.
    "-c",
    "project_doc_max_bytes=0",
    "-",
  ];
}

/** Runs the session to its end. Never rejects: a failure is in `error`. */
export async function runCodex(run: CodexRun): Promise<AgentEnd> {
  const end: AgentEnd = {
    output: undefined,
    error: undefined,
    costUsd: 0,
    tokens: 0,
  };
  const stop = () => {
    void run.group.kill();
  };
  run.signal.addEventListener("abort", stop, { once: true });
  mkdirSync(dirname(run.transcript), { recursive: true });
  mkdirSync(run.home, { recursive: true });
  const schemaFile = join(run.home, "output.schema.json");
  writeFileSync(schemaFile, JSON.stringify(run.prompt.schema));
  let complaint = "";
  let lastMessage: string | undefined;
  let failure: string | undefined;
  try {
    if (run.signal.aborted) throw abortReason(run.signal);
    const child = run.group.spawn(run.command, codexArgs(run, schemaFile), {
      cwd: run.cwd,
      env: {
        ...run.env,
        CODEX_HOME: run.home,
        FACTORY_MODEL_TOKEN: run.agentToken,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const { stdin, stdout, stderr } = child;
    if (stdin === null || stdout === null || stderr === null) {
      throw new Transient("codex started without pipes");
    }
    stderr.setEncoding("utf8").on("data", (text: string) => {
      complaint = (complaint + text).slice(-2000);
    });
    // Settles either way, so an early failure is never an unhandled one.
    const exited = new Promise<number | Error | null>((resolve) => {
      child.once("error", resolve);
      child.once("close", resolve);
    });
    // A program that never started cannot read its prompt.
    stdin.on("error", () => undefined);
    stdin.end(run.prompt.text);
    for await (const line of createInterface({ input: stdout })) {
      if (line.trim() === "") continue;
      appendFileSync(run.transcript, `${run.redact(line)}\n`);
      const event = EventSchema.safeParse(parseJson(line)).data;
      if (event === undefined) continue;
      if (event.type === "turn.completed") {
        end.tokens += event.usage.input_tokens + event.usage.output_tokens;
        end.costUsd = end.tokens * USD_PER_TOKEN;
        run.onTokens(end.tokens, end.costUsd);
        if (end.costUsd > run.maxBudgetUsd) {
          end.error = new Blocked("the spend budget ran out");
          stop();
        }
      } else if (event.type === "turn.failed") {
        failure = event.error.message;
      } else if (
        event.item.type === "agent_message" &&
        event.item.text !== undefined
      ) {
        lastMessage = event.item.text;
      }
    }
    const code = await exited;
    if (code instanceof Error) throw code;
    if (end.error === undefined) {
      if (failure !== undefined) {
        end.error = new Transient(`the reviewer's model failed: ${failure}`);
      } else if (code !== 0) {
        end.error = new Transient(
          `codex exited with ${String(code)}\n${complaint}`.trim(),
        );
      } else if (lastMessage === undefined) {
        end.error = new Transient("codex ended without a reply");
      } else {
        const output = parseJson(lastMessage);
        if (output === undefined) {
          end.error = new Transient(
            `codex's reply is not JSON: ${lastMessage.slice(0, 500)}`,
          );
        } else {
          end.output = output;
        }
      }
    }
  } catch (error) {
    end.error ??= new Transient(
      `the codex session broke: ${messageOf(error)}\n${complaint}`.trim(),
    );
  } finally {
    run.signal.removeEventListener("abort", stop);
    await run.group.kill();
  }
  // Why the session was stopped says more than how it broke.
  if (run.signal.aborted) end.error = abortReason(run.signal);
  return end;
}

function parseJson(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    return undefined;
  }
}
