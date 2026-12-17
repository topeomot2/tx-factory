// No todo is left where it may not be: planning leaves one todo per
// requirement (it.todo, test.todo, test.fixme), and implementation turns
// each into a real test. Todos may stay only on a draft spec PR.
// Run: pnpm check:todos (CI sets PR_DRAFT on pull requests).
import { globSync } from "node:fs";
import { workKind } from "../locks.ts";
import { todosAllowed, todoTitles } from "../todos.ts";
import { headBranch, readText, report, root } from "./shared.ts";

const testFiles = globSync(
  [
    "apps/*/src/**/*.test.{ts,js}",
    "packages/*/src/**/*.test.{ts,js}",
    "tests/e2e/src/**/*.spec.{ts,js}",
  ],
  { cwd: root },
).sort();

const todos = testFiles.flatMap((file) =>
  todoTitles(readText(file)).map((title) => `${file}: ${title}`),
);
const branch = headBranch();
const draft = process.env["PR_DRAFT"] === "true";

if (todos.length > 0 && todosAllowed({ kind: workKind(branch), draft })) {
  console.log(
    `✓ ${String(todos.length)} todos left, allowed while this spec PR is a ` +
      "draft. They block it once it is marked ready, and block every " +
      "implementation PR.",
  );
} else {
  report(
    `${String(todos.length)} requirements are still todos. Implementation ` +
      "turns each into a real test (and records a red proof) before it merges.",
    todos,
    "No todos left: every requirement has a real test",
  );
}
