// Git pre-commit: the staged files keep the rules for this branch (locked
// paths, fill-only tests, proved tests), the red proof is committed on its
// own, and no code comes before it. Run: pnpm hooks:check-commit
import { commitProblems } from "../../hooks.ts";
import { git, report } from "../shared.ts";
import {
  atRef,
  branch,
  checkEdit,
  hasProof,
  manifestPaths,
} from "./context.ts";

const staged = git("diff", "--cached", "--name-status", "--no-renames")
  .split("\n")
  .filter((line) => line !== "")
  .map((line) => {
    const [status = "", file = ""] = line.split("\t");
    return { file, deleted: status.startsWith("D") };
  });

const problems = [
  ...commitProblems({
    branch,
    staged: staged.map(({ file }) => file),
    fill: manifestPaths().fill,
    hasProof: hasProof(),
  }),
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
