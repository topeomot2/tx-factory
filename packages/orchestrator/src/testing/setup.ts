// What every worker test starts from.
import { join } from "node:path";
import { sleep } from "../errors.ts";
import { fakeQuery, type Session } from "./agents.ts";
import { createFactory } from "./factory.ts";
import { team } from "./team.ts";

export const never = new AbortController().signal;

/** A factory of its own for each test. */
export function setup() {
  const repo = createFactory();
  const roles: string[] = [];
  const tree = join(repo.root, "state/worktrees/7");
  return {
    repo,
    roles,
    tree,
    git: (...args: string[]) => repo.git(tree, ...args),
    /** The team, with some roles' work replaced. */
    agents: (
      instead: Partial<
        Record<Session["role"], (session: Session) => unknown>
      > = {},
    ) =>
      fakeQuery((session) => {
        roles.push(session.role);
        return (instead[session.role] ?? team)(session);
      }),
  };
}

/** An agent that works until it is stopped. */
export const hang = async ({ options }: Session): Promise<never> => {
  await sleep(60_000, options.abortController?.signal);
  throw new Error("not stopped");
};
