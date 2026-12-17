// Would changing these files break the rules on this branch? For any agent
// or tool to call before (or after) it edits: pnpm hooks:check-edit <file>...
// With --stdin and one file, the proposed new content is read from stdin;
// otherwise the file as it is on disk is checked.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { report, root } from "../shared.ts";
import { branch, checkEdit, repoPath } from "./context.ts";

const args = process.argv.slice(2);
const fromStdin = args.includes("--stdin");
const files = args.filter((arg) => arg !== "--stdin");

function onDisk(file: string): string | undefined {
  try {
    return readFileSync(join(root, file), "utf8");
  } catch {
    return undefined;
  }
}

const problems = files.flatMap((path) => {
  const file = repoPath(path, process.cwd());
  if (file === undefined) {
    return [];
  }
  const after =
    fromStdin && files.length === 1 ? readFileSync(0, "utf8") : onDisk(file);
  return checkEdit(file, after, { checkApproval: true });
});

report(
  `These changes break the rules for branch "${branch}"`,
  problems,
  `The changes keep the rules for branch "${branch}"`,
);
