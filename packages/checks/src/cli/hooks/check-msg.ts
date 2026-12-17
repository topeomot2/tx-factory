// Git commit-msg: after the red proof, each implementation commit names
// the requirements it turns green. Run: pnpm hooks:check-msg <message-file>
import { readFileSync } from "node:fs";
import { matchesGlob } from "node:path";
import { messageProblems } from "../../hooks.ts";
import { git, report } from "../shared.ts";
import { branch, hasProof } from "./context.ts";

const messageFile = process.argv[2] ?? ".git/COMMIT_EDITMSG";
const message = readFileSync(messageFile, "utf8")
  .split("\n")
  .filter((line) => !line.startsWith("#"))
  .join("\n")
  .trim();
const staged = git("diff", "--cached", "--name-only")
  .split("\n")
  .filter((file) => file !== "");

report(
  "The commit message breaks the rules",
  messageProblems({
    branch,
    hasProof: hasProof(),
    proofOnly:
      staged.length > 0 && staged.every((file) => matchesGlob(file, "red/**")),
    message,
  }),
  "The commit message keeps the rules",
);
