import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sleep } from "./errors.ts";
import { childEnv, createExec } from "./exec.ts";
import {
  createProcesses,
  delegatedCgroup,
  joined,
  treeProcesses,
} from "./processes.ts";

const directory = mkdtempSync(join(tmpdir(), "processes-"));
const env = childEnv(process.env, "t1", "b[bot]");
const never = new AbortController().signal;
const options = { cwd: directory, env, signal: never };

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Waits for a process to write its ID to `file`. */
async function pidIn(file: string): Promise<number> {
  for (;;) {
    try {
      const pid = Number(readFileSync(join(directory, file), "utf8"));
      if (pid > 0) return pid;
    } catch {
      // Not there yet.
    }
    await sleep(5);
  }
}

describe("running a command", () => {
  const exec = createExec(treeProcesses(), "t1");

  it("returns its exit code and output, whatever the code", async () => {
    const result = await exec(
      "sh",
      ["-c", "echo out; echo err >&2; exit 3"],
      options,
    );
    expect(result.code).toBe(3);
    expect(result.stdout).toBe("out\n");
    expect(result.output).toContain("err\n");
  });

  it("kills what the command left running, even in a group of its own", async () => {
    // As `pnpm test:e2e` does: its child leads another process group.
    const script = `
      const { spawn } = require("node:child_process");
      const child = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
      require("node:fs").writeFileSync("detached.pid", String(child.pid));
      setTimeout(() => {}, 60000);`;
    const stop = new AbortController();
    const running = exec(process.execPath, ["-e", script], {
      ...options,
      signal: stop.signal,
    });
    const pid = await pidIn("detached.pid");
    expect(alive(pid)).toBe(true);
    stop.abort(new Error("stopped"));
    await expect(running).rejects.toThrow("stopped");
    expect(alive(pid)).toBe(false);
  });

  it("kills background processes after a normal end", async () => {
    const result = await exec(
      "sh",
      ["-c", "sleep 60 & echo $! > back.pid"],
      options,
    );
    expect(result.code).toBe(0);
    expect(alive(await pidIn("back.pid"))).toBe(false);
  });

  it("reports a command that takes too long as a failure", async () => {
    const result = await exec("sleep", ["60"], { ...options, timeoutMs: 30 });
    expect(result.code).toBe(124);
    expect(result.output).toContain("was stopped after");
  });

  it("starts nothing for a stopped task, and reports a missing program", async () => {
    const signal = AbortSignal.abort(new Error("stopped"));
    await expect(
      exec("sh", ["-c", "echo > started"], { ...options, signal }),
    ).rejects.toThrow("stopped");
    await expect(exec("no-such-program", [], options)).rejects.toThrow(
      "ENOENT",
    );
  });
});

describe("killing a group twice at once", () => {
  it("does the work once, and again only after it ended", async () => {
    const done: string[] = [];
    const kill = joined(async (key) => {
      await sleep(5);
      done.push(key);
    });
    await Promise.all([kill("a"), kill("a"), kill("b")]);
    expect(done).toEqual(["a", "b"]);
    await kill("a");
    expect(done).toEqual(["a", "b", "a"]);
  });
});

describe("a command's environment", () => {
  it("holds no variable that is not on the list", () => {
    const given = childEnv(
      { PATH: "/bin", HOME: "/h", BROKER_AGENT_TOKEN: "t", NODE_OPTIONS: "x" },
      "t7",
      "acme-builder[bot]",
    );
    expect(given["GIT_AUTHOR_NAME"]).toBe("acme-builder[bot]");
    expect(given["GIT_COMMITTER_EMAIL"]).toBe(
      "acme-builder[bot]@users.noreply.github.com",
    );
    expect(given["PATH"]).toBe("/bin");
    expect(given["FACTORY_RUN_ID"]).toBe("t7");
    expect(Object.keys(given)).not.toContain("BROKER_AGENT_TOKEN");
    expect(Object.keys(given)).not.toContain("NODE_OPTIONS");
    expect(Object.keys(given)).not.toContain("USER");
  });
});

describe("the service's cgroup", () => {
  const file = (text: string) => {
    const path = join(directory, "cgroup");
    writeFileSync(path, text);
    return path;
  };

  it("is the parent of the group systemd put us in", () => {
    const path = file("0::/system.slice/factory.service/main\n");
    expect(delegatedCgroup(path, "/cg")).toBe(
      "/cg/system.slice/factory.service",
    );
  });

  it("is absent outside the service", () => {
    const path = file("0::/user.slice/session-1.scope\n");
    expect(delegatedCgroup(path, "/cg")).toBeUndefined();
    expect(delegatedCgroup(join(directory, "none"))).toBeUndefined();
  });

  it("is needed on Linux, where the factory runs", () => {
    if (delegatedCgroup() !== undefined) return;
    expect(() => createProcesses("linux")).toThrow("systemd service");
    expect(createProcesses("darwin").group("x").peakBytes()).toBeUndefined();
  });
});
