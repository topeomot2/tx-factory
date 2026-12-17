// Shared by pnpm red:record and pnpm check:red: which tests need a red
// proof, and running them.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import {
  classifyFailure,
  type ProofEntry,
  redTestFiles,
  type TestResult,
} from "../red.ts";
import { idFromTitle } from "../spec-ids.ts";
import { idsToProve, testIds } from "../todos.ts";
import { baseRef, changedFiles, git, readText, root } from "./shared.ts";

interface VitestJson {
  testResults: {
    name: string;
    message: string;
    assertionResults: TestResult[];
  }[];
}

/** A test result and the repo-relative file it ran in. */
export interface FileResult extends TestResult {
  file: string;
}

function atBase(file: string): string | undefined {
  try {
    return git("show", `${baseRef()}:${file}`);
  } catch {
    return undefined; // New file.
  }
}

/**
 * The unit and property test files this branch changed, and the
 * requirement IDs in them that became real tests (were a todo, or absent,
 * on the base branch). Contract and checks tests are skipped (CHK-13).
 */
export function testsToProve(): {
  files: string[];
  ids: Set<string>;
  skipped: number;
} {
  const { judged, skipped } = redTestFiles(changedFiles("AM"));
  const ids = new Set(
    judged.flatMap((file) => idsToProve(atBase(file), readText(file))),
  );
  const skippedIds = new Set(
    skipped.flatMap((file) => idsToProve(atBase(file), readText(file))),
  );
  const files = judged.filter((file) =>
    testIds(readText(file)).real.some((id) => ids.has(id)),
  );
  return { files, ids, skipped: skippedIds.size };
}

/** The workspace package folder that holds a file. */
function packageOf(file: string): string {
  let dir = dirname(join(root, file));
  while (!existsSync(join(dir, "package.json"))) {
    dir = dirname(dir);
  }
  return dir;
}

/**
 * Runs the given test files with Vitest, package by package. Failing tests
 * are expected; the JSON report says how each failed. Also returns test
 * files that could not run at all (a missing module, a syntax error).
 */
export function runTests(files: readonly string[]): {
  results: FileResult[];
  suiteErrors: string[];
} {
  const results: FileResult[] = [];
  const suiteErrors: string[] = [];
  const outDir = mkdtempSync(join(tmpdir(), "red-"));
  let n = 0;
  for (const [packageDir, group] of Map.groupBy(files, packageOf)) {
    const outputFile = join(outDir, `${String(n++)}.json`);
    try {
      execFileSync(
        "pnpm",
        [
          "exec",
          "vitest",
          "run",
          "--reporter=json",
          `--outputFile=${outputFile}`,
          ...group.map((f) => relative(packageDir, join(root, f))),
        ],
        { cwd: packageDir, stdio: "ignore" },
      );
    } catch {
      // Failing tests are expected here.
    }
    const json = JSON.parse(readFileSync(outputFile, "utf8")) as VitestJson;
    for (const suite of json.testResults) {
      const file = relative(root, suite.name);
      results.push(
        ...suite.assertionResults.map((result) => ({ ...result, file })),
      );
      if (suite.assertionResults.length === 0 && suite.message !== "") {
        suiteErrors.push(`${file}: ${suite.message.split("\n")[0] ?? ""}`);
      }
    }
  }
  return { results, suiteErrors };
}

/** The proof entries for the tests of the given requirement IDs. */
export function proofEntries(
  ids: ReadonlySet<string>,
  results: readonly FileResult[],
): ProofEntry[] {
  return results.flatMap((result) => {
    const id = idFromTitle(result.title);
    if (id === undefined || !ids.has(id)) {
      return [];
    }
    return [
      {
        id,
        title: result.title,
        file: result.file,
        reason: classifyFailure(result.failureMessages),
        message: result.failureMessages[0]?.split("\n")[0] ?? "",
      },
    ];
  });
}

/** A Markdown table of proof entries, for the CI job summary. */
export function proofTable(entries: readonly ProofEntry[]): string {
  const rows = entries.map(
    (e) =>
      `| ${e.title.replaceAll("|", "\\|")} | ${e.reason} | ` +
      `${e.message.replaceAll("|", "\\|").slice(0, 120)} |`,
  );
  return ["| Test | Failed with | Message |", "| --- | --- | --- |", ...rows]
    .join("\n")
    .concat("\n");
}
