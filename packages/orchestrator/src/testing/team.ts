// Agents that do a small task properly: the planner commits a plan and a spec,
// the implementer commits code, the others read.
import { execFileSync } from "node:child_process";
import type { Session } from "./agents.ts";
import { critique, plan, review, work } from "./agents.ts";
import { SPEC } from "./factory.ts";
import { write } from "./repo.ts";

/** Commits as an agent's shell would: with the session's environment. */
export function commit(
  { options }: Session,
  file: string,
  text: string,
): string {
  const cwd = options.cwd ?? "";
  write(cwd, file, text);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, env: options.env, encoding: "utf8" });
  git("add", "--all");
  git("commit", "--quiet", "-m", `Add ${file}`);
  return git("rev-parse", "HEAD").trim();
}

export function team(session: Session): unknown {
  switch (session.role) {
    case "critic":
      return critique();
    case "planner":
      commit(session, "specs/product/accounts.md", SPEC);
      commit(session, "plans/issue-7.md", "# The plan\n");
      return plan({
        files: ["plans/issue-7.md", "specs/product/accounts.md"],
      });
    case "implementer":
      commit(
        session,
        "src/thing.ts",
        `export const thing = ${String(Date.now())};\n`,
      );
      return work();
    case "reviewer":
      return review();
  }
}
