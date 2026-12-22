// Git pre-commit: nobody commits on main, and the staged files keep the
// locks for this branch. Run: pnpm hooks:check-commit
import { commitProblems } from "../../hooks.ts";
import { git, report } from "../shared.ts";
import { atRef, branch, checkEdit } from "./context.ts";

const staged = git("diff", "--cached", "--name-status", "--no-renames")
  .split("\n")
  .filter((line) => line !== "")
  .map((line) => {
    const [status = "", file = ""] = line.split("\t");
    return { file, deleted: status.startsWith("D") };
  });

const problems = [
  ...commitProblems({ branch }),
  ...staged.flatMap(({ file, deleted }) =>
    checkEdit(file, deleted ? undefined : (atRef("", file) ?? ""), {
      checkApproval: false,
    }),
  ),
];

report(
  `This commit breaks the rules for branch "${branch}"`,
  problems,
  `The commit keeps the rules for branch "${branch}"`,
);
