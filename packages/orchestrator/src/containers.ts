// Removes the test containers, networks and volumes a run left behind.
// @tx-factory/services names its compose project after FACTORY_RUN_ID, and Docker
// labels everything in a project with that name.
import type { Exec, ExecOptions } from "./exec.ts";

const LABEL = '{{.Label "com.docker.compose.project"}}';

/** The compose projects of the runs whose ID starts with `runPrefix`. */
async function projects(
  exec: Exec,
  options: ExecOptions,
  runPrefix: string,
): Promise<string[]> {
  const found = new Set<string>();
  for (const list of [
    ["ps", "--all"],
    ["network", "ls"],
    ["volume", "ls"],
  ]) {
    const listed = await exec("docker", [...list, "--format", LABEL], options);
    if (listed.code !== 0) {
      throw new Error(`docker ${list.join(" ")} failed: ${listed.output}`);
    }
    for (const name of listed.stdout.split("\n")) {
      if (name.startsWith(`factory-${runPrefix}`)) found.add(name);
    }
  }
  return [...found];
}

export async function removeContainers(
  exec: Exec,
  options: ExecOptions,
  runPrefix = "",
): Promise<void> {
  // Testcontainers' own cleanup may be removing the same things, which makes
  // one of the two fail, so look again before giving up.
  for (let round = 0; round < 3; round++) {
    const found = await projects(exec, options, runPrefix);
    if (found.length === 0) return;
    for (const project of found) {
      await exec(
        "docker",
        ["compose", "-p", project, "down", "-v", "--remove-orphans", "-t", "0"],
        options,
      );
    }
  }
  const left = await projects(exec, options, runPrefix);
  if (left.length > 0) {
    throw new Error(`could not remove containers: ${left.join(", ")}`);
  }
}
