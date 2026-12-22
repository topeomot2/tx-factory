// A pull request has the shape AGENTS.md asks for ("Branches"). For any
// agent to call before it opens one:
// pnpm hooks:check-pr --base <branch>
import { prProblems } from "../../hooks.ts";
import { report } from "../shared.ts";
import { branch } from "./context.ts";

const args = process.argv.slice(2);
function option(name: string): string | undefined {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
}
const base = option("--base") ?? "main";

report(
  "This pull request breaks the branch rules",
  prProblems({ base }),
  `A PR from ${branch} into ${base} keeps the branch rules`,
);
