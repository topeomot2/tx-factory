// Starts processes in groups that can be killed whole. One process group is
// not enough: `pnpm test:e2e` starts a script in a group of its own, which
// outlives its parent. On the box each group is a cgroup, so nothing
// a command starts can leave it, and the kernel kills them all at once.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { sleep } from "./errors.ts";

export interface SpawnSettings {
  cwd: string;
  env: Record<string, string | undefined>;
  stdio: ["pipe" | "ignore", "pipe", "pipe"];
}

export interface ProcessGroup {
  spawn(
    command: string,
    args: readonly string[],
    settings: SpawnSettings,
  ): ChildProcess;
  /** Kills every process of the group and waits until none is left. */
  kill(): Promise<void>;
  /** The most memory the group used at once, where the system counts it. */
  peakBytes(): number | undefined;
}

export interface Processes {
  group(id: string): ProcessGroup;
  /** Kills groups whose id starts with `prefix`, whoever started them. */
  killLeftovers(prefix: string): Promise<void>;
}

/**
 * The service's own cgroup, when systemd gave it to us (`Delegate=yes`,
 * `DelegateSubgroup=main`), or undefined.
 */
export function delegatedCgroup(
  self = "/proc/self/cgroup",
  mount = "/sys/fs/cgroup",
): string | undefined {
  if (!existsSync(self)) return undefined;
  const path = /^0::(\/.*)$/m.exec(readFileSync(self, "utf8"))?.[1];
  if (path === undefined || basename(path) !== "main") return undefined;
  return join(mount, dirname(path));
}

/**
 * `work`, where a call for a key whose last call has not ended joins that
 * one. An aborted session is killed by its signal and by its own end at the
 * same time, and the second must not trip over what the first removed.
 */
export function joined(
  work: (key: string) => Promise<void>,
): (key: string) => Promise<void> {
  const running = new Map<string, Promise<void>>();
  return (key) => {
    const current = running.get(key);
    if (current !== undefined) return current;
    const run = work(key).finally(() => running.delete(key));
    running.set(key, run);
    return run;
  };
}

export function cgroupProcesses(root: string): Processes {
  try {
    writeFileSync(join(root, "cgroup.subtree_control"), "+memory");
  } catch {
    // Only the memory peaks need it.
  }
  const killDirectory = joined(async (directory) => {
    if (!existsSync(directory)) return;
    writeFileSync(join(directory, "cgroup.kill"), "1");
    const events = join(directory, "cgroup.events");
    while (/^populated 1$/m.test(readFileSync(events, "utf8"))) await sleep(20);
    rmdirSync(directory);
  });

  return {
    group: (id) => {
      const directory = join(root, `run-${id}`);
      let peak: number | undefined;
      const readPeak = () => {
        try {
          peak = Number(readFileSync(join(directory, "memory.peak"), "utf8"));
        } catch {
          // Already removed, or not counted: keep the last reading.
        }
        return peak;
      };
      return {
        spawn: (command, args, settings) => {
          mkdirSync(directory, { recursive: true });
          // The shell moves itself in, then becomes the command, so no child
          // is ever outside the group.
          const enter = 'echo 0 > "$0/cgroup.procs" && exec "$@"';
          return spawn(
            "/bin/sh",
            ["-c", enter, directory, command, ...args],
            settings,
          );
        },
        kill: async () => {
          readPeak();
          await killDirectory(directory);
        },
        peakBytes: readPeak,
      };
    },
    killLeftovers: async (prefix) => {
      for (const name of readdirSync(root)) {
        if (name.startsWith(`run-${prefix}`)) {
          await killDirectory(join(root, name));
        }
      }
    },
  };
}

interface ProcessRow {
  pid: number;
  parent: number;
  group: number;
}

async function processTable(): Promise<ProcessRow[]> {
  const { stdout } = await promisify(execFile)("ps", [
    "-A",
    "-o",
    "pid=,ppid=,pgid=",
  ]);
  return stdout
    .trim()
    .split("\n")
    .map((line) => {
      const [pid = 0, parent = 0, group = 0] = line
        .trim()
        .split(/\s+/)
        .map(Number);
      return { pid, parent, group };
    });
}

/** Everything in `groups`, and every descendant of those processes. */
function family(
  table: readonly ProcessRow[],
  groups: ReadonlySet<number>,
): ProcessRow[] {
  const found = new Set(table.filter((row) => groups.has(row.group)));
  // A Set also visits what is added during the walk, so this reaches them all.
  for (const parent of found) {
    for (const row of table) if (row.parent === parent.pid) found.add(row);
  }
  return [...found];
}

/**
 * For a developer's machine, where there is no cgroup to use. It walks the
 * process tree while it is whole, so a process that left its group and whose
 * parent already died is missed, and so are a dead orchestrator's processes.
 */
export function treeProcesses(): Processes {
  return {
    group: () => {
      const groups = new Set<number>();
      return {
        spawn: (command, args, settings) => {
          const child = spawn(command, args, { ...settings, detached: true });
          if (child.pid !== undefined) groups.add(child.pid);
          return child;
        },
        kill: async () => {
          if (groups.size === 0) return;
          for (let round = 0; round < 100; round++) {
            const alive = family(await processTable(), groups);
            if (alive.length === 0) return;
            for (const row of alive) {
              groups.add(row.group);
              try {
                process.kill(row.pid, "SIGKILL");
              } catch {
                // It ended first.
              }
            }
            await sleep(20);
          }
          throw new Error("some processes did not end");
        },
        peakBytes: () => undefined,
      };
    },
    killLeftovers: () => Promise.resolve(),
  };
}

/** Cgroups on Linux, where the factory runs; the process tree elsewhere. */
export function createProcesses(platform = process.platform): Processes {
  const root = delegatedCgroup();
  if (root !== undefined) return cgroupProcesses(root);
  if (platform === "linux") {
    throw new Error(
      "No cgroup of our own: run this as the systemd service (sprite/factory.service)",
    );
  }
  return treeProcesses();
}
