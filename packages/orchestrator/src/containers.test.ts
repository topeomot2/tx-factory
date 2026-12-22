import { describe, expect, it } from "vitest";
import { removeContainers } from "./containers.ts";
import type { Exec } from "./exec.ts";

/** Docker with these compose projects; `stuck` ones survive a removal. */
function docker(projects: string[], stuck: string[] = []) {
  const removed: string[] = [];
  const exec: Exec = (command, args) => {
    expect(command).toBe("docker");
    let stdout = "";
    if (args[0] === "compose") {
      const project = args[2] ?? "";
      removed.push(project);
      if (!stuck.includes(project)) {
        projects = projects.filter((name) => name !== project);
      }
    } else if (args[0] === "volume") {
      stdout = projects.join("\n");
    }
    return Promise.resolve({ code: 0, stdout, output: stdout });
  };
  return { exec, removed };
}

const options = {
  cwd: "/",
  env: {},
  signal: new AbortController().signal,
};

describe("removing a run's containers", () => {
  it("removes only the projects of that run", async () => {
    const { exec, removed } = docker([
      "factory-t1-a1-x-1",
      "factory-t2-a1-x-1",
      "postgres-dev",
      "",
    ]);
    await removeContainers(exec, options, "t1");
    expect(removed).toEqual(["factory-t1-a1-x-1"]);
    await removeContainers(exec, options);
    expect(removed).toEqual(["factory-t1-a1-x-1", "factory-t2-a1-x-1"]);
  });

  it("says so when something cannot be removed", async () => {
    const { exec, removed } = docker(["factory-t1"], ["factory-t1"]);
    await expect(removeContainers(exec, options)).rejects.toThrow("factory-t1");
    expect(removed).toHaveLength(3);
  });

  it("does not take a broken Docker for a clean one", async () => {
    const exec: Exec = () =>
      Promise.resolve({ code: 1, stdout: "", output: "no daemon" });
    await expect(removeContainers(exec, options)).rejects.toThrow("no daemon");
  });
});
