// A worker to be killed: run as its own process by recovery.test.ts. Its
// implementer commits some work, leaves more uncommitted, says so on
// stdout, and then hangs.
import { join } from "node:path";
import { sleep } from "../errors.ts";
import { lockProcess } from "../db.ts";
import { work } from "../worker.ts";
import { fakeQuery } from "./agents.ts";
import { createDeps } from "./factory.ts";
import { write } from "./repo.ts";
import { commit, team } from "./team.ts";

const root = process.argv[2] ?? "";
const deps = createDeps(
  root,
  fakeQuery(async (session) => {
    if (session.role !== "implementer") return team(session);
    commit(session, "src/half.ts", "export const half = 1;\n");
    write(session.options.cwd ?? "", "src/rest.ts", "not committed\n");
    // A heavy run is going on too: its slot must not stay taken.
    deps.db.acquire("heavy:0", "dead-run", 60_000);
    deps.db.joinQueue("dead-run", "e2e");
    console.log("implementing");
    await sleep(60_000);
    return null;
  }),
);
const lock = lockProcess(join(root, "state/worker.lock"));
if (lock === undefined) throw new Error("locked");
await work(deps, new AbortController().signal);
lock.release();
