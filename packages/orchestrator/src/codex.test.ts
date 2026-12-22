import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { codexArgs, runCodex, runsOnCodex, type CodexRun } from "./codex.ts";
import { Blocked, Transient } from "./errors.ts";
import { treeProcesses } from "./processes.ts";
import { createRedactor } from "./redact.ts";

const SECRET = "agent-token-value-that-is-long-enough";

/**
 * A fake `codex`: it saves its arguments, environment and stdin beside
 * itself, prints the JSONL lines in `events` and exits with `code`.
 */
function fakeCodex(dir: string, events: unknown[], code = 0): string {
  const path = join(dir, "codex");
  writeFileSync(
    join(dir, "events.jsonl"),
    events.map((e) => JSON.stringify(e)).join("\n"),
  );
  writeFileSync(
    path,
    `#!/bin/sh
printf '%s\\n' "$@" >"${dir}/args"
env >"${dir}/env"
cat >"${dir}/stdin"
pwd >"${dir}/cwd"
cat "${dir}/events.jsonl"
echo "a complaint" >&2
exit ${String(code)}
`,
  );
  chmodSync(path, 0o755);
  return path;
}

let dir: string;
let used: [number, number][];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codex-"));
  used = [];
});

const run = (command: string, more: Partial<CodexRun> = {}): CodexRun => ({
  role: "reviewer",
  model: "gpt-6.2-sol",
  effort: "medium",
  prompt: { text: "the prompt", schema: { type: "object" } },
  cwd: dir,
  env: { PATH: process.env["PATH"] ?? "", ANTHROPIC_AUTH_TOKEN: SECRET },
  locked: [],
  maxBudgetUsd: 4,
  signal: new AbortController().signal,
  group: treeProcesses().group("x"),
  enterHeavy: () => Promise.resolve(() => undefined),
  transcript: join(dir, "t/transcript.jsonl"),
  redact: createRedactor([SECRET]),
  onTokens: (...args) => used.push(args),
  command,
  brokerUrl: "https://broker.test",
  agentToken: SECRET,
  home: join(dir, "home"),
  ...more,
});

const turn = (input: number, output: number) => ({
  type: "turn.completed",
  usage: { input_tokens: input, cached_input_tokens: 0, output_tokens: output },
});
const reply = (text: string) => ({
  type: "item.completed",
  item: { id: "i1", type: "agent_message", text },
});

describe("which models run on Codex", () => {
  it("is OpenAI's, by name", () => {
    expect(runsOnCodex("gpt-6.2-sol")).toBe(true);
    expect(runsOnCodex("o5")).toBe(true);
    expect(runsOnCodex("claude-opus-5-5")).toBe(false);
    expect(runsOnCodex("model-gpt-x")).toBe(false);
  });
});

describe("a Codex session", () => {
  it("sends the prompt on stdin and returns the last reply as the output", async () => {
    const command = fakeCodex(dir, [
      { type: "thread.started", thread_id: "t1" },
      reply("thinking aloud"),
      reply('{"verdict":"approve"}'),
      turn(1000, 200),
    ]);

    const end = await runCodex(run(command));

    expect(end.error).toBeUndefined();
    expect(end.output).toEqual({ verdict: "approve" });
    expect(end.tokens).toBe(1200);
    expect(end.costUsd).toBeCloseTo(1200 * 3e-6);
    expect(used).toEqual([[1200, end.costUsd]]);
    expect(readFileSync(join(dir, "stdin"), "utf8")).toBe("the prompt");
    expect(readFileSync(join(dir, "cwd"), "utf8").trim()).toContain("codex-");
  });

  it("reaches the model only through the broker, with the agent token as its key", async () => {
    const command = fakeCodex(dir, [reply("{}"), turn(1, 1)]);

    await runCodex(run(command));

    const args = readFileSync(join(dir, "args"), "utf8").split("\n");
    expect(args.slice(0, 5)).toEqual([
      "exec",
      "--json",
      "--skip-git-repo-check",
      "--model",
      "gpt-6.2-sol",
    ]);
    expect(args).toContain(
      'model_providers.broker={name="Factory broker", base_url="https://broker.test/openai/v1", wire_api="responses", env_key="FACTORY_MODEL_TOKEN", supports_websockets=false}',
    );
    expect(args).toContain('model_provider="broker"');
    const env = readFileSync(join(dir, "env"), "utf8");
    expect(env).toContain(`FACTORY_MODEL_TOKEN=${SECRET}`);
    expect(env).toContain(`CODEX_HOME=${join(dir, "home")}`);
    expect(env).not.toContain("OPENAI_API_KEY");
  });

  it("only reads, never asks, and leaves the worktree's AGENTS.md alone", () => {
    const args = codexArgs(run("codex"), "/s.json");
    expect(args.join(" ")).toContain("--sandbox read-only");
    expect(args.join(" ")).toContain("--output-schema /s.json");
    expect(args).toContain('approval_policy="never"');
    expect(args).toContain("project_doc_max_bytes=0");
    expect(args.at(-1)).toBe("-");
  });

  it("maps the effort, with max as Codex's highest", () => {
    expect(codexArgs(run("codex"), "/s")).toContain(
      'model_reasoning_effort="medium"',
    );
    expect(codexArgs(run("codex", { effort: "max" }), "/s")).toContain(
      'model_reasoning_effort="xhigh"',
    );
  });

  it("writes the reply schema for Codex", async () => {
    const command = fakeCodex(dir, [reply("{}"), turn(1, 1)]);

    await runCodex(
      run(command, { prompt: { text: "p", schema: { type: "object", x: 1 } } }),
    );

    expect(
      JSON.parse(readFileSync(join(dir, "home/output.schema.json"), "utf8")),
    ).toEqual({ type: "object", x: 1 });
  });

  it("writes every event to the transcript, without the token", async () => {
    const command = fakeCodex(dir, [reply(`{"note":"${SECRET}"}`), turn(1, 1)]);

    await runCodex(run(command));

    const transcript = readFileSync(join(dir, "t/transcript.jsonl"), "utf8");
    expect(transcript.trim().split("\n")).toHaveLength(2);
    expect(transcript).not.toContain(SECRET);
  });

  it("fails, so it is tried again, when the model's turn fails", async () => {
    const command = fakeCodex(dir, [
      { type: "turn.failed", error: { message: "rate limited" } },
    ]);

    const end = await runCodex(run(command));

    expect(end.error).toBeInstanceOf(Transient);
    expect(end.error?.message).toContain("rate limited");
  });

  it("fails with what Codex said when it exits badly", async () => {
    const command = fakeCodex(dir, [reply("{}")], 2);

    const end = await runCodex(run(command));

    expect(end.error).toBeInstanceOf(Transient);
    expect(end.error?.message).toContain("exited with 2");
    expect(end.error?.message).toContain("a complaint");
  });

  it("fails when the reply is missing or not JSON", async () => {
    const none = await runCodex(run(fakeCodex(dir, [turn(1, 1)])));
    expect(none.error?.message).toContain("without a reply");

    const prose = await runCodex(run(fakeCodex(dir, [reply("looks good")])));
    expect(prose.error?.message).toContain("not JSON");
  });

  it("stops when the tokens pass the budget", async () => {
    const command = fakeCodex(dir, [turn(2_000_000, 0), reply("{}")]);

    const end = await runCodex(run(command, { maxBudgetUsd: 1 }));

    expect(end.error).toBeInstanceOf(Blocked);
    expect(end.output).toBeUndefined();
  });

  it("gives the stop's reason when it is stopped", async () => {
    const stop = new AbortController();
    stop.abort(new Blocked("time is up"));

    const end = await runCodex(
      run(fakeCodex(dir, []), { signal: stop.signal }),
    );

    expect(end.error?.message).toBe("time is up");
  });

  it("fails when the program cannot start", async () => {
    const end = await runCodex(run(join(dir, "missing")));

    expect(end.error).toBeInstanceOf(Transient);
  });
});
