#!/usr/bin/env node
// tx-checks <check> [args...]: runs one of the checks in this folder, e.g.
//   tx-checks locks
//   tx-checks hooks/check-edit src/a.ts
// Each check reads its own arguments from process.argv and reads the
// project (factory.json, git) from the current directory, so run it from
// the project's root.
import { extname } from "node:path";
import { fileURLToPath } from "node:url";

const checks = [
  "digest",
  "hooks/check-commit",
  "hooks/check-edit",
  "hooks/check-pr",
  "hooks/check-push",
  "hooks/claude",
  "hooks/done",
  "locks",
  "mutation-floor",
  "mutation-targets",
  "owner-review",
  "spec-approved",
  "spec-ids",
  "spec-lint",
  "todos",
];

const [name, ...args] = process.argv.slice(2);
if (name === undefined || !checks.includes(name)) {
  console.error(
    name === undefined
      ? "Usage: tx-checks <check> [args...]"
      : `Unknown check "${name}".`,
  );
  console.error(`Checks: ${checks.join(", ")}`);
  process.exit(2);
}

// .ts inside this repo, .js once built and published.
const ext = extname(fileURLToPath(import.meta.url));
const script = fileURLToPath(new URL(`${name}${ext}`, import.meta.url));
// The check reads its arguments as if it had been run directly.
process.argv = [process.argv[0] ?? "node", script, ...args];
await import(`./${name}${ext}`);
